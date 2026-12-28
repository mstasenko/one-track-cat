import type { AvatarSettings } from '@shared/avatar-types'
import type { ReactionKind, ScheduledReaction } from './direction'
import { MEME_APPLIERS, MEME_KINDS } from './meme-pose'
import { cos, max, min, mix, PI, sat, sin, smooth } from './mesh'
import { motionEnvelope } from './motions'
import type { AvatarGag, AvatarPose } from './types'

const COMEDY_KINDS = new Set<ReactionKind>([
  'rage', 'sweat', 'cheer', 'laugh', 'defeat', 'sneak',
  'smug', 'panic', 'cry', 'deadpan', 'love', 'scheme', 'dizzy', 'sleepy',
  ...MEME_KINDS
])

export function isComedyKind(kind: ReactionKind): boolean {
  return COMEDY_KINDS.has(kind)
}

export function impactStretch(d: number): number {
  if (d <= 0 || d >= 0.38) return 0
  if (d < 0.065) return mix(0, -0.075, smooth(0, 0.065, d))
  if (d < 0.145) return mix(-0.075, 0.105, smooth(0.065, 0.145, d))
  if (d < 0.245) return mix(0.105, -0.032, smooth(0.145, 0.245, d))
  return mix(-0.032, 0, smooth(0.245, 0.38, d))
}

export function cameraShake(d: number, scale = 1): [number, number] {
  if (d <= 0 || d >= 0.3 || scale === 0) return [0, 0]
  const k = (1 - smooth(0.02, 0.3, d)) * smooth(0, 0.035, d) * scale
  return [5 * k * sin(2 * PI * 5 * d), 3.5 * k * sin(2 * PI * 4 * d + 0.7)]
}

export function rimPulse(d: number, secondary = false): number {
  if (d <= 0 || d >= 0.65) return 0
  const primary = smooth(0, 0.07, d) * (1 - smooth(0.18, 0.65, d))
  if (!secondary) return sat(primary)
  const echo = 0.45 * smooth(0.32, 0.42, d) * (1 - smooth(0.48, 0.65, d))
  return sat(max(primary, echo))
}

export const mixCh = (cur: number | undefined, target: number, w: number): number => mix(cur ?? 0, target, w)
export const liftLid = (cur: number | undefined, target: number): number => max(cur ?? 0, target)
export const dampLid = (cur: number | undefined, openW: number): number => (cur ?? 0) * (1 - openW)

export function setGag(q: Partial<AvatarPose>, gag: Exclude<AvatarGag, 0>, u: number, pop: number, side: number): void {
  if (pop < 0.04) return
  q.gag = gag
  q.gagU = u
  q.gagSize = pop
  q.gagSide = side
}

export interface ComedyPoseCtx {
  q: Partial<AvatarPose>
  d: number
  u: number
  w: number
  hold: number
  pop: number
  side: number
}

function applyRage({ q, d, u, hold, pop, side }: ComedyPoseCtx): void {
  q.brow = mixCh(q.brow, -0.58, hold)
  q.sass = mixCh(q.sass, 0.72, hold)
  q.earL = mixCh(q.earL, -0.9, hold)
  q.earR = mixCh(q.earR, -0.9, hold)
  q.pupil = mixCh(q.pupil, -0.27, hold)
  q.pitch = mixCh(q.pitch, 7, hold)
  q.crane = mixCh(q.crane, 0.85, hold)
  q.stretch = 0.85 * impactStretch(d)
  const [sx, sy] = cameraShake(d, 1)
  q.shakeX = sx
  q.shakeY = sy
  q.rageRim = rimPulse(d, true)
  setGag(q, 'vein', u, pop, side)
}

function applySweat({ q, u, hold, pop, side }: ComedyPoseCtx): void {
  q.brow = mixCh(q.brow, -0.3, hold)
  q.sass = mixCh(q.sass, 0.58, hold)
  q.blinkL = liftLid(q.blinkL, 0.15 * hold)
  q.blinkR = liftLid(q.blinkR, 0.15 * hold)
  q.crane = mixCh(q.crane, 1.1, hold)
  q.pitch = mixCh(q.pitch, 5, hold)
  q.earL = mixCh(q.earL, -0.48, hold)
  q.earR = mixCh(q.earR, -0.48, hold)
  setGag(q, 'drop', u, pop, side)
}

function applyFeaturedStartle({ q, d, u, w, pop, side }: ComedyPoseCtx): void {
  const jump = w - smooth(0.13, 0.44, d)
  const alert = w - smooth(0.23, 0.79, d)
  q.bounce = mixCh(q.bounce, 1.35, jump)
  q.crane = mixCh(q.crane, -0.68, w - smooth(0.15, 0.68, d))
  q.pupil = mixCh(q.pupil, 0.5, alert)
  q.wow = mixCh(q.wow, 0.7, alert)
  q.exclaim = mixCh(q.exclaim, 0.95, alert)
  q.blinkL = dampLid(q.blinkL, alert)
  q.blinkR = dampLid(q.blinkR, alert)
  q.earL = mixCh(q.earL, -0.84, jump)
  q.earR = mixCh(q.earR, -0.78, jump)
  q.stretch = impactStretch(d)
  const [sx, sy] = cameraShake(d, 0.55)
  q.shakeX = sx
  q.shakeY = sy
  setGag(q, 'bang', u, pop, side)
}

function applyFeaturedQuestion({ q, d, u, w, pop, side }: ComedyPoseCtx): void {
  const look = w - smooth(0.62, 1.14, d)
  q.curious = look
  q.roll = mixCh(q.roll, side * 14, look)
  q.crane = mixCh(q.crane, 0.55, look)
  q.earL = mixCh(q.earL, 0.1 - 0.49 * side, look)
  q.earR = mixCh(q.earR, 0.1 + 0.49 * side, look)
  q.brow = mixCh(q.brow, 0.6, look)
  setGag(q, 'question', u, pop, side)
}

function applyCheer({ q, d, u, hold, pop, side }: ComedyPoseCtx): void {
  const hop = motionEnvelope('double', u)
  q.hype = mixCh(q.hype, 0.95, hold)
  q.brow = mixCh(q.brow, 0.38, hold)
  q.earL = mixCh(q.earL, 0.55, hold)
  q.earR = mixCh(q.earR, 0.55, hold)
  q.pupil = mixCh(q.pupil, 0.25, hold)
  q.bounce = mixCh(q.bounce, 1.35 * hop, hold)
  q.stretch = 0.6 * impactStretch(d)
  q.hypeRim = rimPulse(d, false)
  setGag(q, 'stars', u, pop, side)
}

function applyLaugh({ q, d, u, hold, pop, side }: ComedyPoseCtx): void {
  const chuckle = sin(PI * u) * (0.35 + 0.65 * sin(3.5 * PI * u) ** 2)
  q.hype = mixCh(q.hype, 0.88, hold)
  q.brow = mixCh(q.brow, 0.28, hold)
  q.earL = mixCh(q.earL, 0.42, hold)
  q.earR = mixCh(q.earR, 0.42, hold)
  q.pitch = mixCh(q.pitch, -4, hold)
  q.roll = mixCh(q.roll, side * 8 * sin(2 * PI * 1.5 * u), hold)
  q.blinkL = liftLid(q.blinkL, 0.48 * hold)
  q.blinkR = liftLid(q.blinkR, 0.48 * hold)
  q.bounce = mixCh(q.bounce, 1.25 * chuckle, hold)
  q.hypeRim = 0.85 * rimPulse(d, false)
  setGag(q, 'stars', u, pop, side)
}

function applyDefeat({ q, d, hold, side }: ComedyPoseCtx): void {
  const slowShut = smooth(1.26, 1.45, d) * (1 - smooth(1.45, 1.64, d))
  const lid = max(0.48 * hold, 0.96 * slowShut)
  q.pitch = mixCh(q.pitch, 10, hold)
  q.roll = mixCh(q.roll, -7, hold)
  q.bounce = mixCh(q.bounce, -1.25, hold)
  q.crane = mixCh(q.crane, -0.45, hold)
  q.earL = mixCh(q.earL, -0.65, hold)
  q.earR = mixCh(q.earR, -0.65, hold)
  q.gazeX = mixCh(q.gazeX, 0.3 * side, hold)
  q.blinkL = liftLid(q.blinkL, lid)
  q.blinkR = liftLid(q.blinkR, lid)
}

function applySneak({ q, hold }: ComedyPoseCtx): void {
  q.crane = mixCh(q.crane, 0.95, hold)
  q.pitch = mixCh(q.pitch, 4, hold)
  q.sass = mixCh(q.sass, 0.42, hold)
  q.blinkL = liftLid(q.blinkL, 0.18 * hold)
  q.blinkR = liftLid(q.blinkR, 0.18 * hold)
  q.pupil = mixCh(q.pupil, 0.19, hold)
}

function applySmug({ q, u, hold, pop, side }: ComedyPoseCtx): void {
  q.blinkL = liftLid(q.blinkL, 0.16 * hold)
  q.blinkR = liftLid(q.blinkR, 0.52 * hold)
  q.gazeX = mixCh(q.gazeX, 0.28 * side, hold)
  q.pitch = mixCh(q.pitch, -5, hold)
  q.yaw = mixCh(q.yaw, -16 * side, hold)
  q.roll = mixCh(q.roll, 9 * side, hold)
  q.sass = mixCh(q.sass, 0.85, hold)
  q.brow = mixCh(q.brow, 0.28, hold)
  q.earL = mixCh(q.earL, 0.52, hold)
  q.earR = mixCh(q.earR, -0.22, hold)
  setGag(q, 'smugSparkle', u, pop, side)
}

function applyPanic({ q, d, u, hold, pop, side }: ComedyPoseCtx): void {
  q.pupil = mixCh(q.pupil, 0.55, hold)
  q.brow = mixCh(q.brow, 0.42, hold)
  q.blinkL = dampLid(q.blinkL, 0.85 * hold)
  q.blinkR = dampLid(q.blinkR, 0.85 * hold)
  q.earL = mixCh(q.earL, -0.82, hold)
  q.earR = mixCh(q.earR, -0.82, hold)
  q.gazeX = mixCh(q.gazeX, 0.34 * sin(2 * PI * 5 * d), hold)
  q.yaw = mixCh(q.yaw, 5 * sin(26 * d), hold)
  q.crane = mixCh(q.crane, 0.65, hold)
  const [sx, sy] = cameraShake(d, 0.75)
  q.shakeX = sx
  q.shakeY = sy
  setGag(q, 'doubleDrop', u, pop, side)
}

function applyCry({ q, d, u, hold, pop, side }: ComedyPoseCtx): void {
  const lid = (0.25 + 0.12 * sin(14 * d)) * hold
  q.pitch = mixCh(q.pitch, 9, hold)
  q.roll = mixCh(q.roll, -8 * side, hold)
  q.earL = mixCh(q.earL, -0.78, hold)
  q.earR = mixCh(q.earR, -0.78, hold)
  q.brow = mixCh(q.brow, 0.55, hold)
  q.pupil = mixCh(q.pupil, 0.28, hold)
  q.blinkL = liftLid(q.blinkL, lid)
  q.blinkR = liftLid(q.blinkR, lid)
  q.bounce = mixCh(q.bounce, -0.8, hold)
  setGag(q, 'tears', u, pop, side)
}

function applyDeadpan({ q, u, hold, pop, side }: ComedyPoseCtx): void {
  q.yaw = mixCh(q.yaw, 0, hold)
  q.pitch = mixCh(q.pitch, 0, hold)
  q.roll = mixCh(q.roll, 0, hold)
  q.gazeX = mixCh(q.gazeX, 0, hold)
  q.gazeY = mixCh(q.gazeY, 0, hold)
  q.blinkL = mixCh(q.blinkL, 0.44, hold)
  q.blinkR = mixCh(q.blinkR, 0.44, hold)
  q.brow = mixCh(q.brow, -0.18, hold)
  q.earL = mixCh(q.earL, -0.22, hold)
  q.earR = mixCh(q.earR, -0.22, hold)
  q.bounce = mixCh(q.bounce, 0, hold)
  setGag(q, 'dots', u, pop, side)
}

function applyLove({ q, u, hold, pop, side }: ComedyPoseCtx): void {
  q.pupil = mixCh(q.pupil, 0.58, hold)
  q.brow = mixCh(q.brow, 0.32, hold)
  q.hype = mixCh(q.hype, 0.55, hold)
  q.earL = mixCh(q.earL, 0.55, hold)
  q.earR = mixCh(q.earR, 0.55, hold)
  q.roll = mixCh(q.roll, 8 * sin(PI * u), hold)
  q.bounce = mixCh(q.bounce, 0.65 * sin(PI * u), hold)
  q.hypeRim = 0.55 * sin(PI * u)
  setGag(q, 'hearts', u, pop, side)
}

function applyScheme({ q, u, hold, pop, side }: ComedyPoseCtx): void {
  q.brow = mixCh(q.brow, -0.52, hold)
  q.blinkL = liftLid(q.blinkL, 0.34 * hold)
  q.blinkR = liftLid(q.blinkR, 0.34 * hold)
  q.crane = mixCh(q.crane, 0.85, hold)
  q.pitch = mixCh(q.pitch, 5, hold)
  q.sass = mixCh(q.sass, 0.78, hold)
  q.gazeX = mixCh(q.gazeX, 0.24 * side, hold)
  q.earL = mixCh(q.earL, -0.28, hold)
  q.earR = mixCh(q.earR, 0.32, hold)
  q.rageRim = 0.25 * hold
  q.hypeRim = 0.2 * hold
  setGag(q, 'smugSparkle', u, pop, side)
}

function applyDizzy({ q, u, hold, pop, side }: ComedyPoseCtx): void {
  q.roll = mixCh(q.roll, 12 * sin(2 * PI * 2.2 * u), hold)
  q.yaw = mixCh(q.yaw, 11 * cos(2 * PI * 2.2 * u), hold)
  q.pitch = mixCh(q.pitch, 4 * sin(2 * PI * 4.4 * u), hold)
  q.gazeX = mixCh(q.gazeX, 0.32 * sin(2 * PI * 2.5 * u), hold)
  q.gazeY = mixCh(q.gazeY, 0.2 * cos(2 * PI * 2.5 * u), hold)
  q.blinkL = liftLid(q.blinkL, 0.28 * hold)
  q.blinkR = liftLid(q.blinkR, 0.12 * hold)
  q.earL = mixCh(q.earL, -0.36, hold)
  q.earR = mixCh(q.earR, -0.2, hold)
  setGag(q, 'orbitStars', u, pop, side)
}

function applySleepy({ q, u, pop, side }: ComedyPoseCtx): void {
  const heavy = (0.62 * smooth(0, 0.3, u) + 0.38 * smooth(0.35, 0.72, u)) * (1 - smooth(0.74, 0.81, u))
  const jolt = smooth(0.74, 0.8, u) * (1 - smooth(0.84, 0.98, u))
  const droop = sat(heavy + 0.08 * sin(2 * PI * 1.4 * u) * heavy)
  const settle = smooth(0, 0.22, u) * (1 - smooth(0.82, 1, u))
  q.blinkL = liftLid(q.blinkL, 0.85 * droop)
  q.blinkR = liftLid(q.blinkR, 0.85 * droop)
  q.pitch = mixCh(q.pitch, 12 * droop - 3 * jolt, settle)
  q.earL = mixCh(q.earL, -0.45, settle)
  q.earR = mixCh(q.earR, -0.45, settle)
  q.breath = mixCh(q.breath, 0.9, settle)
  setGag(q, 'zzz', u, pop * (1 - 0.55 * jolt), side)
}

const COMEDY_APPLIERS: Partial<Record<ReactionKind, (c: ComedyPoseCtx) => void>> = {
  rage: applyRage,
  sweat: applySweat,
  startle: applyFeaturedStartle,
  question: applyFeaturedQuestion,
  cheer: applyCheer,
  laugh: applyLaugh,
  defeat: applyDefeat,
  sneak: applySneak,
  smug: applySmug,
  panic: applyPanic,
  cry: applyCry,
  deadpan: applyDeadpan,
  love: applyLove,
  scheme: applyScheme,
  dizzy: applyDizzy,
  sleepy: applySleepy,
  ...MEME_APPLIERS
}

export function applyComedyReaction(q: Partial<AvatarPose>, t: number, cue: ScheduledReaction): Partial<AvatarPose> {
  const d = t - cue.time
  const duration = max(0.001, cue.end - cue.time)
  const u = sat(d / duration)
  const peak = max(0.01, cue.peak - cue.time)
  const w = smooth(0, peak, d)
  const hold = w * (1 - smooth(0.62 * duration, duration, d))
  const pop = max(0, motionEnvelope('pop', u))
  const side = (cue.side ?? 1) < 0 ? -1 : 1
  COMEDY_APPLIERS[cue.kind]?.({ q, d, u, w, hold, pop, side })
  return q
}

const FRANTIC_TYPING_BOOST: Partial<Record<ReactionKind, number>> = { sweat: 0.105, panic: 0.135 }

function franticBoost(cue: ScheduledReaction | undefined, t: number): number {
  if (!cue || t < cue.time) return 0
  return t < cue.end ? (FRANTIC_TYPING_BOOST[cue.kind] ?? 0) : 0
}

export function franticTypingTime(
  t: number, cue: ScheduledReaction | undefined, hasDesk: boolean, pawReactivity: number
): number {
  const boost = hasDesk && pawReactivity > 0 ? franticBoost(cue, t) : 0
  if (!boost || !cue) return t
  const u = sat((t - cue.time) / max(0.001, cue.end - cue.time))
  return t + boost * sat(pawReactivity) * sin(PI * u) ** 2
}

export function roamMotionGuard(t: number, roam: { start: number; duration: number } | null): number {
  if (!roam) return 1
  const end = roam.start + roam.duration
  const enter = smooth(roam.start - 0.85, roam.start - 0.25, t)
  const leave = smooth(end + 0.25, end + 0.85, t)
  return 1 - enter * (1 - leave)
}

function applyActiveGag(out: Partial<AvatarPose>, base: Partial<AvatarPose>, scaled: number): void {
  out.gag = base.gag
  out.gagU = base.gagU ?? 0
  out.gagSize = scaled
  out.gagSide = base.gagSide ?? 1
}

function hasGagInput(base: Partial<AvatarPose>): boolean {
  return base.gag !== undefined || base.gagSize !== undefined
}

function scaleGagFields(out: Partial<AvatarPose>, base: Partial<AvatarPose>, expr: number): void {
  if (!hasGagInput(base)) return
  const scaled = min(1.15, max(0, (base.gagSize ?? 0) * expr))
  if (base.gag && scaled >= 0.04) applyActiveGag(out, base, scaled)
  else { out.gag = 0; out.gagSize = 0 }
}

function scaleRimAndShake(out: Partial<AvatarPose>, base: Partial<AvatarPose>, expr: number, head: number, guard: number): void {
  if (base.rageRim !== undefined) out.rageRim = sat(base.rageRim * expr)
  if (base.hypeRim !== undefined) out.hypeRim = sat(base.hypeRim * expr)
  if (base.stretch !== undefined) out.stretch = max(-0.09, min(0.12, base.stretch * head))
  if (base.shakeX !== undefined) out.shakeX = guard * base.shakeX * head
}

function computeStageZoom(raw: number, steady: boolean, head: number, guard: number): number {
  if (steady) return 0
  return guard * (raw > 0 ? raw * head : raw)
}

function scaleStageFields(out: Partial<AvatarPose>, base: Partial<AvatarPose>, steady: boolean, head: number, guard: number): void {
  if (base.shakeY !== undefined) out.shakeY = guard * base.shakeY * head
  if (base.stageFade !== undefined) out.stageFade = steady ? 0 : guard * sat(base.stageFade)
  if (base.stageZoom !== undefined) out.stageZoom = computeStageZoom(base.stageZoom, steady, head, guard)
}

export function scaleComedyChannels(
  base: Partial<AvatarPose>, settings: AvatarSettings, roamGuard = 1
): Partial<AvatarPose> {
  const expr = settings.expressionStrength
  const head = settings.headMotion
  const steady = (settings.presence ?? 'steady') === 'steady'
  const out: Partial<AvatarPose> = {}
  scaleGagFields(out, base, expr)
  scaleRimAndShake(out, base, expr, head, roamGuard)
  scaleStageFields(out, base, steady, head, roamGuard)
  return out
}
