import { avatarItem } from '@shared/avatar-items'
import { COMPANION_REST, SOLO_DRONE_FRACTION, softLimit } from './fit'
import { max, min, smooth } from './mesh'
import { reactionMotions } from './motion-reactions'
import { sampleMotions } from './motions'
import type { AvatarPet, AvatarSettings } from '@shared/avatar-types'
import type { AvatarPose, Vec3 } from './types'

export const DRONE_MIN_FLYBY_SPAN_SECONDS = 20
export const DRONE_MIN_SPAN_SECONDS = 600
/** A search drone's catch (companions.ts searchlight): it locks on, flashes red twice and lets go. */
export const DRONE_CATCH_SECONDS = 2.86
export const DRONE_MAX_TRACK_YAW_DEG = 27
export const DRONE_MAX_TRACK_PITCH_DEG = 12
// Where floatingFrame (fit.ts) rests the attached companion: a roam must leave from and return to this point.
const DRONE_ANCHOR: Vec3 = COMPANION_REST
const CAT_FACE_CENTER: Vec3 = [512, 392, 53]
const ROAM_GUARD_SECONDS = 6
// How far a loop carries the companion right of its rest. floatingFrame (fit.ts) holds the frame bound; this keeps the
// loop's second lobe from pressing against it.
const FLYBY_RIGHT_ROOM = 16

export interface DroneBox {
  x: number
  y: number
  width: number
  height: number
}

const DEFAULT_DRONE_BOX: DroneBox = { x: 0.72, y: 0.58, width: 0.25, height: 0.38 }

export type DroneFlightKind = 'flyby' | 'roam'
export type HeadFlybyArc = 'left-sweep' | 'loop'

export interface HeadFlybySchedule {
  start: number
  duration: number
  arc: HeadFlybyArc
  tracksCat: boolean
  sweepX: number
  arcLift: number
  arcDepth: number
  bankDir: number
}

export interface ScreenRoamSchedule {
  start: number
  duration: number
  homeX: number
  homeY: number
  targetX: number
  targetY: number
  arcLift: number
  hoverDuration: number
}

export interface ScreenRoamSample {
  progress: number
  x: number
  y: number
  scale: number
  bank: Vec3
  tracksCat: boolean
  gazeX: number
  gazeY: number
  yaw: number
  pitch: number
  roll: number
  earL: number
  earR: number
}

export interface DroneEventSample {
  kind: DroneFlightKind
  progress: number
  detached: boolean
  offset: Vec3
  bank: Vec3
  tracksCat: boolean
  gazeX: number
  gazeY: number
  yaw: number
  pitch: number
  roll: number
  earL: number
  earR: number
}

function clamp(value: number, lo: number, hi: number): number {
  return max(lo, min(hi, value))
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** A pet that flies or floats takes the long screen roam; a grounded one keeps only the head flybys. */
export function roamsScreen(pet: AvatarPet): boolean {
  return pet !== 'none' && avatarItem(pet)?.grounded !== true
}

export function droneHomeScreenPoint(box: DroneBox = DEFAULT_DRONE_BOX): { x: number; y: number } {
  return {
    x: box.x + box.width * (DRONE_ANCHOR[0] / 1024),
    y: box.y + box.height * (DRONE_ANCHOR[1] / 1024)
  }
}

function pickRoamTarget(rng: () => number, homeX: number, homeY: number): [number, number] {
  let bestX = homeX > 0.5 ? 0.16 : 0.84
  let bestY = homeY > 0.5 ? 0.18 : 0.78
  let bestDist = Math.hypot(bestX - homeX, bestY - homeY)
  for (let i = 0; i < 16; i += 1) {
    const tx = 0.08 + rng() * 0.84
    const ty = 0.10 + rng() * 0.76
    const dist = Math.hypot(tx - homeX, ty - homeY)
    if (dist >= 0.35) return [tx, ty]
    if (dist > bestDist) {
      bestX = tx
      bestY = ty
      bestDist = dist
    }
  }
  return [bestX, bestY]
}

/** Once-per-video full-screen roam schedule of a roaming companion (roamsScreen) on spans >= 600 s. */
export function scheduleScreenRoam(
  spanDuration: number,
  droneSeed: number | undefined,
  pet: AvatarPet,
  box: DroneBox = DEFAULT_DRONE_BOX
): ScreenRoamSchedule | null {
  if (!roamsScreen(pet) || droneSeed === undefined || !Number.isFinite(droneSeed)) return null
  if (!Number.isFinite(spanDuration) || spanDuration < DRONE_MIN_SPAN_SECONDS) return null
  const rng = mulberry32((droneSeed ^ 0x9e3779b9) >>> 0)
  const duration = 9.0 + rng() * 2.5
  const earliest = Math.max(120, 0.2 * spanDuration)
  const latest = Math.min(spanDuration - 120, 0.8 * spanDuration)
  const start = earliest + rng() * Math.max(0, latest - earliest - duration)
  const home = droneHomeScreenPoint(box)
  const [targetX, targetY] = pickRoamTarget(rng, home.x, home.y)
  const arcLift = (rng() < 0.5 ? -1 : 1) * (0.06 + rng() * 0.12)
  return { start, duration, homeX: home.x, homeY: home.y, targetX, targetY, arcLift, hoverDuration: 2.5 }
}

const SCHEDULE_CACHE_LIMIT = 16
const flybyCache = new Map<string, readonly HeadFlybySchedule[]>()
const catchCache = new Map<string, readonly number[]>()

function rememberCached<T>(cache: Map<string, T>, key: string, value: T): T {
  cache.set(key, value)
  if (cache.size > SCHEDULE_CACHE_LIMIT) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  return value
}

/** Frequent random head flybys across any avatar span >= 20 s, skipping ±6 s around screen roam. */
export function scheduleHeadFlybys(
  spanDuration: number,
  droneSeed: number | undefined,
  pet: AvatarPet
): HeadFlybySchedule[] {
  if (droneSeed === undefined || !Number.isFinite(droneSeed)) return []
  if (!Number.isFinite(spanDuration) || spanDuration < DRONE_MIN_FLYBY_SPAN_SECONDS) return []
  const cacheKey = `${spanDuration}|${droneSeed}|${pet}`
  const cached = flybyCache.get(cacheKey)
  if (cached) return cached as HeadFlybySchedule[]
  const rng = mulberry32(droneSeed >>> 0)
  const roam = scheduleScreenRoam(spanDuration, droneSeed, pet)
  const list: HeadFlybySchedule[] = []
  let t = 10 + rng() * 15
  while (t < spanDuration - 10) {
    const duration = 3.2 + rng() * 1.8
    if (t + duration > spanDuration - 6) break
    const arc: HeadFlybyArc = rng() < 0.55 ? 'left-sweep' : 'loop'
    const tracksCat = rng() < 0.70
    const sweepX = -(420 + rng() * 200)
    // At most 110 units up: from the untilted rest (COMPANION_REST y 220) a lift past 68 meets floatingFrame's soft top
    // bound, which rounds the peak off short of y 136.
    const arcLift = 65 + rng() * 45
    const arcDepth = 120 + rng() * 130
    const bankDir = rng() < 0.5 ? -1 : 1
    const overlapsRoam = roam !== null &&
      t + duration + ROAM_GUARD_SECONDS > roam.start &&
      t < roam.start + roam.duration + ROAM_GUARD_SECONDS
    if (!overlapsRoam) {
      list.push({ start: t, duration, arc, tracksCat, sweepX, arcLift, arcDepth, bankDir })
    }
    t += duration + 25 + rng() * 30
  }
  return rememberCached(flybyCache, cacheKey, Object.freeze(list)) as HeadFlybySchedule[]
}

const searchDrones = new Set<string>(['neon-patrol-drone', 'neon-helper-drone'])
// The cat answers the red light as it answers a camera flash: its pupils narrow and it squints, 0.73 s in, once the
// light has turned red. Lids merge by the larger closure (motions.ts), so a blink the performance draws still wins.
const glare = reactionMotions.find((row) => row.id === 'flash-pupils')

/** The window's starts left by every flight's span grown by its guard and, before it, a whole catch. */
function catchInWindow(i: number, flights: readonly (readonly [number, number, number])[], seed: number, span: number): number | undefined {
  let free: [number, number][] = [[90 + 180 * i, 150 + 180 * i]]
  for (const [start, end, guard] of flights) {
    const [a, b] = [start - guard - DRONE_CATCH_SECONDS, end + guard]
    free = free.flatMap(([lo, hi]): [number, number][] => [[lo, min(hi, a)], [max(lo, b), hi]]).filter(([lo, hi]) => hi > lo)
  }
  let x = mulberry32((seed ^ 0x51ca7e21 ^ Math.imul(i, 0x9e3779b1)) >>> 0)() * free.reduce((sum, [lo, hi]) => sum + hi - lo, 0)
  for (const [lo, hi] of free) {
    if (x < hi - lo) return lo + x + DRONE_CATCH_SECONDS <= span ? lo + x : undefined
    x -= hi - lo
  }
  return undefined
}

/**
 * Starts of a search drone's rare catches: one in each window [90 + 180 i, 150 + 180 i), so 120 to 240 s apart and never
 * in a video's first 90 s, clear of every flyby (1 s guard) and the roam (6 s). Each window draws from a stream of its
 * own, so the flights keep their times.
 */
export function scheduleDroneCatches(spanDuration: number, droneSeed: number | undefined, pet: AvatarPet): number[] {
  if (!searchDrones.has(pet) || droneSeed === undefined || !Number.isFinite(droneSeed)) return []
  if (!Number.isFinite(spanDuration) || spanDuration <= 0) return []
  const cacheKey = `${spanDuration}|${droneSeed}|${pet}`
  const cached = catchCache.get(cacheKey)
  if (cached) return cached as number[]
  const roam = scheduleScreenRoam(spanDuration, droneSeed, pet)
  const flights = scheduleHeadFlybys(spanDuration, droneSeed, pet).map((f): [number, number, number] => [f.start, f.start + f.duration, 1])
  if (roam) flights.push([roam.start, roam.start + roam.duration, ROAM_GUARD_SECONDS])
  const out: number[] = []
  for (let i = 0; 90 + 180 * i < spanDuration; i += 1) {
    const start = catchInWindow(i, flights, droneSeed, spanDuration)
    if (start !== undefined) out.push(start)
  }
  return rememberCached(catchCache, cacheKey, Object.freeze(out)) as number[]
}

/** The catch running at `time` on the pose (droneCatch), with the cat's squint against the red light. */
function applyDroneCatch(pose: Partial<AvatarPose>, settings: AvatarSettings, time: number, spanDuration: number): Partial<AvatarPose> {
  const start = scheduleDroneCatches(spanDuration, settings.droneSeed, settings.pet)
    .find((s) => time > s && time < s + DRONE_CATCH_SECONDS)
  if (start === undefined) return pose
  const next = { ...pose, droneCatch: time - start }
  return glare ? sampleMotions(next, time, [{ row: glare, time: start + 0.73, end: start + 0.73 + glare.duration, side: 1 }]) : next
}

function trackingTerms(
  nxRaw: number,
  nyRaw: number,
  p: number,
  tracksCat: boolean,
  coverMouth: number,
  exclaim: number
): Pick<DroneEventSample, 'gazeX' | 'gazeY' | 'yaw' | 'pitch' | 'roll' | 'earL' | 'earR'> {
  const yieldWeight = (1 - smooth(0.05, 0.25, coverMouth)) * (1 - smooth(0.35, 0.75, exclaim))
  if (!tracksCat || yieldWeight <= 0) {
    return { gazeX: 0, gazeY: 0, yaw: 0, pitch: 0, roll: 0, earL: 0, earR: 0 }
  }
  const eyeEnv = smooth(0, 0.14, p) * (1 - smooth(0.80, 1, p)) * yieldWeight
  const headEnv = smooth(0.10, 0.28, p) * (1 - smooth(0.76, 0.98, p)) * yieldWeight
  const nx = clamp(nxRaw, -1, 1)
  const ny = clamp(nyRaw, -1, 1)
  return {
    gazeX: clamp(nx * 0.65, -0.65, 0.65) * eyeEnv,
    gazeY: clamp(ny * 0.50, -0.50, 0.50) * eyeEnv,
    yaw: clamp(nx * DRONE_MAX_TRACK_YAW_DEG, -DRONE_MAX_TRACK_YAW_DEG, DRONE_MAX_TRACK_YAW_DEG) * headEnv,
    pitch: clamp(ny * DRONE_MAX_TRACK_PITCH_DEG, -DRONE_MAX_TRACK_PITCH_DEG, DRONE_MAX_TRACK_PITCH_DEG) * headEnv,
    roll: clamp(-nx * 5, -5, 5) * headEnv,
    earL: clamp(0.14 * ny + 0.08 * nx, -0.22, 0.22) * headEnv,
    earR: clamp(0.14 * ny - 0.08 * nx, -0.22, 0.22) * headEnv
  }
}

/**
 * A roam coordinate kept half a sprite (margin) inside both screen edges, so an arc that leaves near an edge eases in
 * over half a margin instead of flying off screen. A bound gives way to the home point, where the attached companion
 * hands over, so the roam still starts and ends exactly there.
 */
function onScreen(value: number, home: number, margin: number): number {
  const knee = margin / 2
  return softLimit(softLimit(value, min(margin, home - knee), knee), max(1 - margin, home + knee), -knee)
}

/** Pixels of the roaming companion's own square WebGL canvas (SoloDroneOverlay, drone-roam-export). */
export const SOLO_DRONE_CANVAS_SIZE = 160

/** The roaming sprite's [width, height] in fractions of the project canvas: SOLO_DRONE_FRACTION of the overlay high at
 * `scale`, and square in pixels. */
export function soloDroneSize(overlayHeight: number, scale: number, canvas: { width: number; height: number }): [number, number] {
  const height = overlayHeight * SOLO_DRONE_FRACTION * scale
  return [height * (canvas.height / Math.max(1, canvas.width)), height]
}

/** Evaluate active full-screen roam position, scale, banking, and screen-space cat tracking. */
export function evaluateScreenRoam(
  time: number,
  spanDuration: number,
  droneSeed: number | undefined,
  pet: AvatarPet,
  box: DroneBox = DEFAULT_DRONE_BOX,
  coverMouth = 0,
  exclaim = 0
): ScreenRoamSample | null {
  if (!Number.isFinite(time)) return null
  const roam = scheduleScreenRoam(spanDuration, droneSeed, pet, box)
  if (!roam) return null
  const p = (time - roam.start) / roam.duration
  if (p <= 0 || p >= 1) return null

  const hoverFrac = clamp(roam.hoverDuration / roam.duration, 0.16, 0.36)
  const outEnd = (1 - hoverFrac) * 0.5
  const retStart = 1 - outEnd
  const dx = roam.targetX - roam.homeX
  const dy = roam.targetY - roam.homeY
  const dist = Math.max(0.001, Math.hypot(dx, dy))
  const px = -dy / dist
  const py = dx / dist

  let u: number
  let arcOffset = 0
  let hoverBobX = 0
  let hoverBobY = 0
  let vx = 0
  if (p < outEnd) {
    u = smooth(0, outEnd, p)
    arcOffset = roam.arcLift * Math.sin(Math.PI * u)
    // The eased speed (derivative of smooth) falls to 0 at both leg ends, so the bank meets the hover level.
    const s = p / outEnd
    vx = dx / Math.max(0.05, outEnd) * 6 * s * (1 - s)
  } else if (p <= retStart) {
    const hp = (p - outEnd) / Math.max(0.01, retStart - outEnd)
    u = 1
    hoverBobX = 0.012 * Math.sin(Math.PI * 2 * hp)
    hoverBobY = 0.016 * Math.sin(Math.PI * 4 * hp)
  } else {
    const rp = smooth(retStart, 1, p)
    u = 1 - rp
    arcOffset = -roam.arcLift * 0.65 * Math.sin(Math.PI * rp)
    const s = (p - retStart) / (1 - retStart)
    vx = -dx / Math.max(0.05, 1 - retStart) * 6 * s * (1 - s)
  }

  const scale = 1 + 0.14 * Math.sin(Math.PI * p)
  // The sprite is SOLO_DRONE_FRACTION of the overlay high and square on screen, as the overlay is placed.
  const half = 0.5 * SOLO_DRONE_FRACTION * scale
  const x = onScreen(roam.homeX + dx * u + px * arcOffset + hoverBobX, roam.homeX, half * box.width)
  const y = onScreen(roam.homeY + dy * u + py * arcOffset + hoverBobY, roam.homeY, half * box.height)
  const bank: Vec3 = [
    clamp(vx * 0.14, -0.26, 0.26) * Math.sin(Math.PI * p),
    0.08 * Math.sin(Math.PI * 2 * p),
    clamp(-vx * 0.09, -0.18, 0.18) * Math.sin(Math.PI * p)
  ]
  const faceX = box.x + box.width * (CAT_FACE_CENTER[0] / 1024)
  const faceY = box.y + box.height * (CAT_FACE_CENTER[1] / 1024)
  const tracking = trackingTerms((x - faceX) / 0.45, (y - faceY) / 0.38, p, true, coverMouth, exclaim)
  return { progress: p, x, y, scale, bank, tracksCat: true, ...tracking }
}

/** Evaluate exact preview/export-synced drone motion (full-screen roam or frequent head flyby). */
export function evaluateDroneEvent(
  time: number,
  spanDuration: number,
  droneSeed: number | undefined,
  pet: AvatarPet,
  coverMouth = 0,
  exclaim = 0,
  box?: DroneBox
): DroneEventSample | null {
  if (pet === 'none' || !Number.isFinite(time)) return null
  const roamSample = evaluateScreenRoam(time, spanDuration, droneSeed, pet, box, coverMouth, exclaim)
  if (roamSample) {
    return {
      kind: 'roam',
      progress: roamSample.progress,
      detached: true,
      offset: [0, 0, 0],
      bank: roamSample.bank,
      tracksCat: roamSample.tracksCat,
      gazeX: roamSample.gazeX,
      gazeY: roamSample.gazeY,
      yaw: roamSample.yaw,
      pitch: roamSample.pitch,
      roll: roamSample.roll,
      earL: roamSample.earL,
      earR: roamSample.earR
    }
  }
  const flybys = scheduleHeadFlybys(spanDuration, droneSeed, pet)
  const plan = flybys.find((item) => time > item.start && time < item.start + item.duration)
  if (!plan) return null
  const p = (time - plan.start) / plan.duration
  const env = smooth(0, 0.18, p) * (1 - smooth(0.82, 1, p))
  const sweep = Math.sin(Math.PI * p)
  // The loop swings out towards the head and back past its rest, which sits near the right edge of the frame: that
  // second lobe is softly limited to FLYBY_RIGHT_ROOM (softLimit keeps the speed continuous) instead of meeting the bound.
  const loopX = plan.sweepX * 0.72 * Math.sin(Math.PI * 2 * p) * env
  const ox = plan.arc === 'left-sweep'
    ? plan.sweepX * (0.5 - 0.5 * Math.cos(Math.PI * 2 * p)) * env
    : softLimit(loopX, FLYBY_RIGHT_ROOM, -FLYBY_RIGHT_ROOM)
  const oy = plan.arc === 'left-sweep'
    ? (-plan.arcLift * Math.sin(Math.PI * Math.min(1, p * 1.15)) - 18 * Math.sin(Math.PI * 2 * p)) * env
    : (-plan.arcLift * (0.65 - 0.35 * Math.cos(Math.PI * 2 * p))) * env
  // Across the head the companion comes up to 120 units nearer, so it passes in front of the ears, not through them.
  const oz = plan.arcDepth * sweep * env + 120 * smooth(0, 60, -ox)
  const bank: Vec3 = [
    0.22 * plan.bankDir * Math.cos(Math.PI * 2 * p) * env,
    -0.09 * sweep * env,
    -0.14 * plan.bankDir * Math.sin(Math.PI * 2 * p) * env
  ]
  const dx = (DRONE_ANCHOR[0] + ox) - CAT_FACE_CENTER[0]
  const dy = (DRONE_ANCHOR[1] + oy) - CAT_FACE_CENTER[1]
  const tracking = trackingTerms(dx / 450, dy / 380, p, plan.tracksCat, coverMouth, exclaim)
  return { kind: 'flyby', progress: p, detached: false, offset: [ox, oy, oz], bank, tracksCat: plan.tracksCat, ...tracking }
}

/** Apply automatic drone flyby or full-screen roam onto an already-scaled pose. */
export function applyDroneEvent(
  pose: Partial<AvatarPose>,
  settings: AvatarSettings,
  time: number,
  spanDuration = 0,
  box?: DroneBox
): Partial<AvatarPose> {
  const event = evaluateDroneEvent(time, spanDuration, settings.droneSeed, settings.pet, pose.coverMouth ?? 0, pose.exclaim ?? 0, box)
  // Catches keep clear of every flight, so only a drone at rest can be on one.
  if (!event) return applyDroneCatch(pose, settings, time, spanDuration)
  // A roaming companion's light leaves the cat over the first and last tenth of the flight, with no step at either end.
  const next: Partial<AvatarPose> = event.detached
    ? { ...pose, droneDetached: true, droneLight: 1 - smooth(0, 0.1, event.progress) + smooth(0.9, 1, event.progress) }
    : { ...pose, droneOffset: event.offset, droneBank: event.bank }
  if (!event.tracksCat || (event.gazeX === 0 && event.gazeY === 0 && event.yaw === 0)) return next
  next.gazeX = clamp((pose.gazeX ?? 0) + event.gazeX, -0.85, 0.85)
  next.gazeY = clamp((pose.gazeY ?? 0) + event.gazeY, -0.65, 0.65)
  const baseYaw = pose.yaw ?? 0
  if (Math.abs(baseYaw) <= DRONE_MAX_TRACK_YAW_DEG) {
    // Fade the tracking turn out towards the limit, beyond which the head keeps its own yaw, so it never snaps there.
    const room = 1 - smooth(16, DRONE_MAX_TRACK_YAW_DEG, Math.abs(baseYaw))
    next.yaw = clamp(baseYaw + event.yaw * room, -DRONE_MAX_TRACK_YAW_DEG, DRONE_MAX_TRACK_YAW_DEG)
  }
  next.pitch = clamp((pose.pitch ?? 0) + event.pitch, -25, 25)
  next.roll = clamp((pose.roll ?? 0) + event.roll, -25, 25)
  next.earL = (pose.earL ?? 0) + event.earL
  next.earR = (pose.earR ?? 0) + event.earR
  return next
}
