import type { AvatarSettings } from '@shared/avatar-types'
import type { ReactionKind, ScheduledReaction } from './direction'
import { max, min, mix, PI, sat, sin, smooth } from './mesh'
import { motionEnvelope } from './motions'
import type { AvatarGag, AvatarPose } from './types'

const COMEDY_KINDS = new Set<ReactionKind>(['rage', 'sweat', 'cheer', 'laugh', 'defeat', 'sneak'])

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

function setGag(q: Partial<AvatarPose>, gag: Exclude<AvatarGag, 0>, u: number, pop: number, side: number): void {
  if (pop < 0.04) return
  q.gag = gag
  q.gagU = u
  q.gagSize = pop
  q.gagSide = side
}

function applyRage(q: Partial<AvatarPose>, d: number, u: number, hold: number, pop: number, side: number): void {
  q.brow = mix(q.brow ?? 0, -0.58, hold)
  q.sass = mix(q.sass ?? 0, 0.72, hold)
  q.earL = mix(q.earL ?? 0, -0.9, hold)
  q.earR = mix(q.earR ?? 0, -0.9, hold)
  q.pupil = mix(q.pupil ?? 0, -0.27, hold)
  q.pitch = mix(q.pitch ?? 0, 7, hold)
  q.crane = mix(q.crane ?? 0, 0.85, hold)
  q.stretch = 0.85 * impactStretch(d)
  const [sx, sy] = cameraShake(d, 1)
  q.shakeX = sx
  q.shakeY = sy
  q.rageRim = rimPulse(d, true)
  setGag(q, 'vein', u, pop, side)
}

function applySweat(q: Partial<AvatarPose>, u: number, hold: number, pop: number, side: number): void {
  q.brow = mix(q.brow ?? 0, -0.3, hold)
  q.sass = mix(q.sass ?? 0, 0.58, hold)
  q.blinkL = max(q.blinkL ?? 0, 0.15 * hold)
  q.blinkR = max(q.blinkR ?? 0, 0.15 * hold)
  q.crane = mix(q.crane ?? 0, 1.1, hold)
  q.pitch = mix(q.pitch ?? 0, 5, hold)
  q.earL = mix(q.earL ?? 0, -0.48, hold)
  q.earR = mix(q.earR ?? 0, -0.48, hold)
  setGag(q, 'drop', u, pop, side)
}

function applyFeaturedStartle(
  q: Partial<AvatarPose>, d: number, u: number, w: number, pop: number, side: number
): void {
  const jump = w - smooth(0.13, 0.44, d)
  const alert = w - smooth(0.23, 0.79, d)
  q.bounce = mix(q.bounce ?? 0, 1.35, jump)
  q.crane = mix(q.crane ?? 0, -0.68, w - smooth(0.15, 0.68, d))
  q.pupil = mix(q.pupil ?? 0, 0.5, alert)
  q.wow = mix(q.wow ?? 0, 0.7, alert)
  q.exclaim = mix(q.exclaim ?? 0, 0.95, alert)
  q.blinkL = (q.blinkL ?? 0) * (1 - alert)
  q.blinkR = (q.blinkR ?? 0) * (1 - alert)
  q.earL = mix(q.earL ?? 0, -0.84, jump)
  q.earR = mix(q.earR ?? 0, -0.78, jump)
  q.stretch = impactStretch(d)
  const [sx, sy] = cameraShake(d, 0.55)
  q.shakeX = sx
  q.shakeY = sy
  setGag(q, 'bang', u, pop, side)
}

function applyFeaturedQuestion(
  q: Partial<AvatarPose>, d: number, u: number, w: number, pop: number, side: number
): void {
  const look = w - smooth(0.62, 1.14, d)
  q.curious = look
  q.roll = mix(q.roll ?? 0, side * 14, look)
  q.crane = mix(q.crane ?? 0, 0.55, look)
  q.earL = mix(q.earL ?? 0, 0.1 - 0.49 * side, look)
  q.earR = mix(q.earR ?? 0, 0.1 + 0.49 * side, look)
  q.brow = mix(q.brow ?? 0, 0.6, look)
  setGag(q, 'question', u, pop, side)
}

function applyCheer(q: Partial<AvatarPose>, d: number, u: number, hold: number, pop: number, side: number): void {
  const hop = motionEnvelope('double', u)
  q.hype = mix(q.hype ?? 0, 0.95, hold)
  q.brow = mix(q.brow ?? 0, 0.38, hold)
  q.earL = mix(q.earL ?? 0, 0.55, hold)
  q.earR = mix(q.earR ?? 0, 0.55, hold)
  q.pupil = mix(q.pupil ?? 0, 0.25, hold)
  q.bounce = mix(q.bounce ?? 0, 1.35 * hop, hold)
  q.stretch = 0.6 * impactStretch(d)
  q.hypeRim = rimPulse(d, false)
  setGag(q, 'stars', u, pop, side)
}

function applyLaugh(q: Partial<AvatarPose>, d: number, u: number, hold: number, pop: number, side: number): void {
  const chuckle = sin(PI * u) * (0.35 + 0.65 * sin(3.5 * PI * u) ** 2)
  q.hype = mix(q.hype ?? 0, 0.88, hold)
  q.brow = mix(q.brow ?? 0, 0.28, hold)
  q.earL = mix(q.earL ?? 0, 0.42, hold)
  q.earR = mix(q.earR ?? 0, 0.42, hold)
  q.pitch = mix(q.pitch ?? 0, -4, hold)
  q.roll = mix(q.roll ?? 0, side * 8 * sin(2 * PI * 1.5 * u), hold)
  q.blinkL = max(q.blinkL ?? 0, 0.48 * hold)
  q.blinkR = max(q.blinkR ?? 0, 0.48 * hold)
  q.bounce = mix(q.bounce ?? 0, 1.25 * chuckle, hold)
  q.hypeRim = 0.85 * rimPulse(d, false)
  setGag(q, 'stars', u, pop, side)
}

function applyDefeat(q: Partial<AvatarPose>, d: number, hold: number, side: number): void {
  const slowShut = smooth(1.26, 1.45, d) * (1 - smooth(1.45, 1.64, d))
  const lid = max(0.48 * hold, 0.96 * slowShut)
  q.pitch = mix(q.pitch ?? 0, 10, hold)
  q.roll = mix(q.roll ?? 0, -7, hold)
  q.bounce = mix(q.bounce ?? 0, -1.25, hold)
  q.crane = mix(q.crane ?? 0, -0.45, hold)
  q.earL = mix(q.earL ?? 0, -0.65, hold)
  q.earR = mix(q.earR ?? 0, -0.65, hold)
  q.gazeX = mix(q.gazeX ?? 0, 0.3 * side, hold)
  q.blinkL = max(q.blinkL ?? 0, lid)
  q.blinkR = max(q.blinkR ?? 0, lid)
}

function applySneak(q: Partial<AvatarPose>, hold: number): void {
  q.crane = mix(q.crane ?? 0, 0.95, hold)
  q.pitch = mix(q.pitch ?? 0, 4, hold)
  q.sass = mix(q.sass ?? 0, 0.42, hold)
  q.blinkL = max(q.blinkL ?? 0, 0.18 * hold)
  q.blinkR = max(q.blinkR ?? 0, 0.18 * hold)
  q.pupil = mix(q.pupil ?? 0, 0.19, hold)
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
  if (cue.kind === 'rage') applyRage(q, d, u, hold, pop, side)
  else if (cue.kind === 'sweat') applySweat(q, u, hold, pop, side)
  else if (cue.kind === 'startle') applyFeaturedStartle(q, d, u, w, pop, side)
  else if (cue.kind === 'question') applyFeaturedQuestion(q, d, u, w, pop, side)
  else if (cue.kind === 'cheer') applyCheer(q, d, u, hold, pop, side)
  else if (cue.kind === 'laugh') applyLaugh(q, d, u, hold, pop, side)
  else if (cue.kind === 'defeat') applyDefeat(q, d, hold, side)
  else if (cue.kind === 'sneak') applySneak(q, hold)
  return q
}

export function franticTypingTime(
  t: number, cue: ScheduledReaction | undefined, hasDesk: boolean, pawReactivity: number
): number {
  if (!hasDesk || pawReactivity <= 0 || cue?.kind !== 'sweat') return t
  if (t < cue.time || t >= cue.end) return t
  const u = sat((t - cue.time) / max(0.001, cue.end - cue.time))
  return t + 0.105 * sat(pawReactivity) * sin(PI * u) ** 2
}

export function roamMotionGuard(t: number, roam: { start: number; duration: number } | null): number {
  if (!roam) return 1
  const end = roam.start + roam.duration
  const enter = smooth(roam.start - 0.85, roam.start - 0.25, t)
  const leave = smooth(end + 0.25, end + 0.85, t)
  return 1 - enter * (1 - leave)
}

function scaleGagFields(out: Partial<AvatarPose>, base: Partial<AvatarPose>, expr: number): void {
  if (base.gag === undefined && base.gagSize === undefined) return
  const scaled = min(1.15, max(0, (base.gagSize ?? 0) * expr))
  if (base.gag && scaled >= 0.04) {
    out.gag = base.gag
    out.gagU = base.gagU ?? 0
    out.gagSize = scaled
    out.gagSide = base.gagSide ?? 1
    return
  }
  out.gag = 0
  out.gagSize = 0
}

export function scaleComedyChannels(
  base: Partial<AvatarPose>, settings: AvatarSettings, roamGuard = 1
): Partial<AvatarPose> {
  const expr = settings.expressionStrength
  const head = settings.headMotion
  const steady = (settings.presence ?? 'steady') === 'steady'
  const out: Partial<AvatarPose> = {}
  scaleGagFields(out, base, expr)
  if (base.rageRim !== undefined) out.rageRim = sat(base.rageRim * expr)
  if (base.hypeRim !== undefined) out.hypeRim = sat(base.hypeRim * expr)
  if (base.stretch !== undefined) out.stretch = max(-0.09, min(0.12, base.stretch * head))
  if (base.shakeX !== undefined) out.shakeX = roamGuard * base.shakeX * head
  if (base.shakeY !== undefined) out.shakeY = roamGuard * base.shakeY * head
  if (base.stageZoom !== undefined) {
    const rawZoom = steady ? 0 : base.stageZoom
    out.stageZoom = roamGuard * (rawZoom > 0 ? rawZoom * head : rawZoom)
  }
  if (base.stageFade !== undefined) out.stageFade = steady ? 0 : roamGuard * sat(base.stageFade)
  return out
}
