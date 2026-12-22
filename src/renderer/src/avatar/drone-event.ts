import { max, min, smooth } from './mesh'
import type { AvatarHat, AvatarSettings } from '@shared/avatar-types'
import type { AvatarPose, Vec3 } from './types'

export const DRONE_MIN_FLYBY_SPAN_SECONDS = 20
export const DRONE_MIN_SPAN_SECONDS = 600
export const DRONE_MAX_TRACK_YAW_DEG = 27
export const DRONE_MAX_TRACK_PITCH_DEG = 12
const DRONE_ANCHOR: Vec3 = [910, 175, 64]
const CAT_FACE_CENTER: Vec3 = [512, 392, 53]
const ROAM_GUARD_SECONDS = 6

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

export function isDroneCompanion(hat: AvatarHat): boolean {
  return hat === 'stray-b12' || hat === 'stray-sentinel' || hat === 'wizard-snitch'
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

/** Once-per-video full-screen roam schedule for videos >= 600 s. */
export function scheduleScreenRoam(
  spanDuration: number,
  droneSeed: number | undefined,
  box: DroneBox = DEFAULT_DRONE_BOX
): ScreenRoamSchedule | null {
  if (droneSeed === undefined || !Number.isFinite(droneSeed)) return null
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

/** Frequent random head flybys across any avatar span >= 20 s, skipping ±6 s around screen roam. */
export function scheduleHeadFlybys(
  spanDuration: number,
  droneSeed: number | undefined
): HeadFlybySchedule[] {
  if (droneSeed === undefined || !Number.isFinite(droneSeed)) return []
  if (!Number.isFinite(spanDuration) || spanDuration < DRONE_MIN_FLYBY_SPAN_SECONDS) return []
  const rng = mulberry32(droneSeed >>> 0)
  const roam = scheduleScreenRoam(spanDuration, droneSeed)
  const list: HeadFlybySchedule[] = []
  let t = 10 + rng() * 15
  while (t < spanDuration - 10) {
    const duration = 3.2 + rng() * 1.8
    if (t + duration > spanDuration - 6) break
    const arc: HeadFlybyArc = rng() < 0.55 ? 'left-sweep' : 'loop'
    const tracksCat = rng() < 0.70
    const sweepX = -(420 + rng() * 200)
    const arcLift = 65 + rng() * 65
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
  return list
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

/** Evaluate active full-screen roam position, scale, banking, and screen-space cat tracking. */
export function evaluateScreenRoam(
  time: number,
  spanDuration: number,
  droneSeed: number | undefined,
  hat: AvatarHat,
  box: DroneBox = DEFAULT_DRONE_BOX,
  coverMouth = 0,
  exclaim = 0
): ScreenRoamSample | null {
  if (!isDroneCompanion(hat) || !Number.isFinite(time)) return null
  const roam = scheduleScreenRoam(spanDuration, droneSeed, box)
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
    vx = dx / Math.max(0.05, outEnd)
  } else if (p <= retStart) {
    const hp = (p - outEnd) / Math.max(0.01, retStart - outEnd)
    u = 1
    hoverBobX = 0.012 * Math.sin(Math.PI * 2 * hp)
    hoverBobY = 0.016 * Math.sin(Math.PI * 4 * hp)
  } else {
    const rp = smooth(retStart, 1, p)
    u = 1 - rp
    arcOffset = -roam.arcLift * 0.65 * Math.sin(Math.PI * rp)
    vx = -dx / Math.max(0.05, 1 - retStart)
  }

  const x = roam.homeX + dx * u + px * arcOffset + hoverBobX
  const y = roam.homeY + dy * u + py * arcOffset + hoverBobY
  const scale = 1 + 0.14 * Math.sin(Math.PI * p)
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
  hat: AvatarHat,
  coverMouth = 0,
  exclaim = 0,
  box?: DroneBox
): DroneEventSample | null {
  if (!isDroneCompanion(hat) || !Number.isFinite(time)) return null
  const roamSample = evaluateScreenRoam(time, spanDuration, droneSeed, hat, box, coverMouth, exclaim)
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
  const flybys = scheduleHeadFlybys(spanDuration, droneSeed)
  const plan = flybys.find((item) => time > item.start && time < item.start + item.duration)
  if (!plan) return null
  const p = (time - plan.start) / plan.duration
  const env = smooth(0, 0.18, p) * (1 - smooth(0.82, 1, p))
  const sweep = Math.sin(Math.PI * p)
  const ox = plan.arc === 'left-sweep'
    ? plan.sweepX * (0.5 - 0.5 * Math.cos(Math.PI * 2 * p)) * env
    : plan.sweepX * 0.72 * Math.sin(Math.PI * 2 * p) * env
  const oy = plan.arc === 'left-sweep'
    ? (-plan.arcLift * Math.sin(Math.PI * Math.min(1, p * 1.15)) - 18 * Math.sin(Math.PI * 2 * p)) * env
    : (-plan.arcLift * (0.65 - 0.35 * Math.cos(Math.PI * 2 * p))) * env
  const oz = plan.arcDepth * sweep * env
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
  const event = evaluateDroneEvent(time, spanDuration, settings.droneSeed, settings.hat, pose.coverMouth ?? 0, pose.exclaim ?? 0, box)
  if (!event) return pose
  const next: Partial<AvatarPose> = event.detached
    ? { ...pose, droneDetached: true }
    : { ...pose, droneOffset: event.offset, droneBank: event.bank }
  if (!event.tracksCat || (event.gazeX === 0 && event.gazeY === 0 && event.yaw === 0)) return next
  next.gazeX = clamp((pose.gazeX ?? 0) + event.gazeX, -0.85, 0.85)
  next.gazeY = clamp((pose.gazeY ?? 0) + event.gazeY, -0.65, 0.65)
  const baseYaw = pose.yaw ?? 0
  if (Math.abs(baseYaw) <= DRONE_MAX_TRACK_YAW_DEG) {
    next.yaw = clamp(baseYaw + event.yaw, -DRONE_MAX_TRACK_YAW_DEG, DRONE_MAX_TRACK_YAW_DEG)
  }
  next.pitch = clamp((pose.pitch ?? 0) + event.pitch, -25, 25)
  next.roll = clamp((pose.roll ?? 0) + event.roll, -25, 25)
  next.earL = (pose.earL ?? 0) + event.earL
  next.earR = (pose.earR ?? 0) + event.earR
  return next
}
