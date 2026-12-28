import type { ReactionKind } from './direction'
import { abs, cos, PI, sat, sin } from './mesh'
import { cameraShake, dampLid, liftLid, mixCh, setGag, type ComedyPoseCtx } from './comedy-pose'

export const MEME_KINDS: readonly ReactionKind[] = [
  'sixSeven', 'cinema', 'sus', 'cook', 'aura', 'skull',
  'sarcasm', 'thinking', 'salty', 'nervous', 'disgust', 'mindblown', 'vibing'
]

function applySixSeven({ q, d, u, hold, pop, side }: ComedyPoseCtx): void {
  const osc = sin(2 * PI * 2.6 * d)
  q.pawL = (0.58 + 0.44 * osc) * hold
  q.pawR = (0.58 - 0.44 * osc) * hold
  q.pawWave = 0
  q.roll = mixCh(q.roll, 9 * osc, hold)
  q.yaw = mixCh(q.yaw, 7 * osc, hold)
  q.pitch = mixCh(q.pitch, -4, hold)
  q.brow = mixCh(q.brow, 0.44, hold)
  q.sass = mixCh(q.sass, 0.68, hold)
  q.hype = mixCh(q.hype, 0.56, hold)
  q.spread = liftLid(q.spread, 0.48 * hold)
  q.earL = mixCh(q.earL, 0.42 + 0.15 * osc, hold)
  q.earR = mixCh(q.earR, 0.42 - 0.15 * osc, hold)
  setGag(q, 'sixSeven', u, pop, side)
}

function applyCinema({ q, u, hold, pop, side }: ComedyPoseCtx): void {
  q.pawL = 1.15 * hold
  q.pawR = 1.15 * hold
  q.pawWave = 0
  q.pitch = mixCh(q.pitch, -6, hold)
  q.yaw = mixCh(q.yaw, 0, hold)
  q.roll = mixCh(q.roll, 0, hold)
  q.pupil = mixCh(q.pupil, 0.35, hold)
  q.wow = mixCh(q.wow, 0.38, hold)
  q.hype = mixCh(q.hype, 0.45, hold)
  q.brow = mixCh(q.brow, 0.34, hold)
  q.earL = mixCh(q.earL, 0.46, hold)
  q.earR = mixCh(q.earR, 0.46, hold)
  q.hypeRim = 0.9 * hold
  setGag(q, 'cinemaStars', u, pop, side)
}

function applySus({ q, hold, side }: ComedyPoseCtx): void {
  const leadL = side > 0 ? 0.54 : 0.38
  const leadR = side > 0 ? 0.38 : 0.54
  q.blinkL = liftLid(q.blinkL, leadL * hold)
  q.blinkR = liftLid(q.blinkR, leadR * hold)
  q.gazeX = mixCh(q.gazeX, side * 0.85, hold)
  q.gazeY = mixCh(q.gazeY, -0.06, hold)
  q.brow = mixCh(q.brow, -0.26, hold)
  q.sass = mixCh(q.sass, 0.92, hold)
  q.yaw = mixCh(q.yaw, -18 * side, hold)
  q.roll = mixCh(q.roll, 7 * side, hold)
  q.earL = mixCh(q.earL, -0.35, hold)
  q.earR = mixCh(q.earR, 0.42, hold)
  q.glint = 0.7 * hold
  q.gag = 0
  q.gagSize = 0
}

function applyCook({ q, u, hold, pop, side }: ComedyPoseCtx): void {
  q.crane = mixCh(q.crane, 0.9, hold)
  q.pitch = mixCh(q.pitch, 6, hold)
  q.brow = mixCh(q.brow, -0.44, hold)
  q.sass = mixCh(q.sass, 0.72, hold)
  q.hype = mixCh(q.hype, 0.46, hold)
  q.blinkL = liftLid(q.blinkL, 0.18 * hold)
  q.blinkR = liftLid(q.blinkR, 0.28 * hold)
  q.gazeX = mixCh(q.gazeX, 0, hold)
  q.gazeY = mixCh(q.gazeY, -0.08, hold)
  q.earL = mixCh(q.earL, 0.35, hold)
  q.earR = mixCh(q.earR, 0.35, hold)
  q.hypeRim = 0.75 * hold
  setGag(q, 'flames', u, pop, side)
}

function applyAura({ q, u, hold, pop, side }: ComedyPoseCtx): void {
  q.yaw = mixCh(q.yaw, 0, hold)
  q.roll = mixCh(q.roll, 0, hold)
  q.pitch = mixCh(q.pitch, -3 + 4 * sin(PI * u), hold)
  q.gazeX = mixCh(q.gazeX, 0, hold)
  q.gazeY = mixCh(q.gazeY, 0, hold)
  q.blinkL = liftLid(q.blinkL, 0.2 * hold)
  q.blinkR = liftLid(q.blinkR, 0.26 * hold)
  q.sass = mixCh(q.sass, 0.64, hold)
  q.brow = mixCh(q.brow, -0.16, hold)
  q.earL = mixCh(q.earL, 0.62, hold)
  q.earR = mixCh(q.earR, 0.62, hold)
  q.glint = 0.85 * hold
  q.hypeRim = 0.85 * hold
  setGag(q, 'smugSparkle', u, pop, side)
}

function applySkull({ q, d, u, hold, pop, side }: ComedyPoseCtx): void {
  q.pitch = mixCh(q.pitch, -13, hold)
  q.roll = mixCh(q.roll, side * 9, hold)
  q.open = liftLid(q.open, 0.82 * hold)
  q.spread = liftLid(q.spread, 0.72 * hold)
  q.hype = mixCh(q.hype, 0.82, hold)
  q.wow = mixCh(q.wow, 0.45, hold)
  q.blinkL = liftLid(q.blinkL, 0.56 * hold)
  q.blinkR = liftLid(q.blinkR, 0.56 * hold)
  q.brow = mixCh(q.brow, 0.48, hold)
  q.earL = mixCh(q.earL, -0.45, hold)
  q.earR = mixCh(q.earR, -0.45, hold)
  q.bounce = mixCh(q.bounce, 0.85 * sin(PI * u), hold)
  const [sx, sy] = cameraShake(d, 0.5)
  q.shakeX = sx
  q.shakeY = sy
  setGag(q, 'skull', u, pop, side)
}

function applySarcasm({ q, u, hold, pop, side }: ComedyPoseCtx): void {
  q.gazeY = mixCh(q.gazeY, -0.65, hold)
  q.gazeX = mixCh(q.gazeX, 0.25 * side * cos(PI * u), hold)
  q.blinkL = liftLid(q.blinkL, 0.34 * hold)
  q.blinkR = liftLid(q.blinkR, 0.48 * hold)
  q.brow = mixCh(q.brow, 0.32, hold)
  q.sass = mixCh(q.sass, 0.82, hold)
  q.yaw = mixCh(q.yaw, 10 * side, hold)
  q.roll = mixCh(q.roll, -7 * side * (0.6 + 0.4 * sin(PI * u)), hold)
  q.earL = mixCh(q.earL, 0.35, hold)
  q.earR = mixCh(q.earR, -0.32, hold)
  setGag(q, 'quotes', u, pop, side)
}

function applyThinking({ q, u, hold, pop, side }: ComedyPoseCtx): void {
  q.gazeY = mixCh(q.gazeY, -0.7, hold)
  q.gazeX = mixCh(q.gazeX, side * 0.45, hold)
  q.roll = mixCh(q.roll, side * 11, hold)
  q.pitch = mixCh(q.pitch, -6, hold)
  q.round = liftLid(q.round, 0.32 * hold)
  q.brow = mixCh(q.brow, 0.36, hold)
  q.curious = 0.65 * hold
  q.earL = mixCh(q.earL, 0.55, hold)
  q.earR = mixCh(q.earR, -0.18, hold)
  setGag(q, 'thought', u, pop, side)
}

function applySalty({ q, u, hold, pop, side }: ComedyPoseCtx): void {
  q.yaw = mixCh(q.yaw, side * 16, hold)
  q.pitch = mixCh(q.pitch, 4, hold)
  q.roll = mixCh(q.roll, -5 * side, hold)
  q.brow = mixCh(q.brow, -0.65, hold)
  q.sass = mixCh(q.sass, 0.58, hold)
  q.blinkL = liftLid(q.blinkL, 0.28 * hold)
  q.blinkR = liftLid(q.blinkR, 0.28 * hold)
  q.gazeX = mixCh(q.gazeX, -0.26 * side, hold)
  q.earL = mixCh(q.earL, -0.72, hold)
  q.earR = mixCh(q.earR, -0.72, hold)
  q.hype = mixCh(q.hype, 0, hold)
  q.rageRim = 0.35 * hold
  setGag(q, 'cloud', u, pop, side)
}

function applyNervous({ q, d, u, hold, pop, side }: ComedyPoseCtx): void {
  q.earL = mixCh(q.earL, -0.74, hold)
  q.earR = mixCh(q.earR, -0.74, hold)
  q.gazeX = mixCh(q.gazeX, 0.32 * sin(2 * PI * 3.4 * d), hold)
  q.gazeY = mixCh(q.gazeY, 0.1, hold)
  q.crane = mixCh(q.crane, -0.42, hold)
  q.pitch = mixCh(q.pitch, 5, hold)
  q.bounce = mixCh(q.bounce, -0.45, hold)
  q.brow = mixCh(q.brow, 0.44, hold)
  q.pupil = mixCh(q.pupil, 0.32, hold)
  q.shakeX = 1.8 * sin(2 * PI * 14 * d) * hold
  setGag(q, 'drop', u, pop, side)
}

function applyDisgust({ q, hold, side }: ComedyPoseCtx): void {
  q.crane = mixCh(q.crane, -0.65, hold)
  q.pitch = mixCh(q.pitch, -8, hold)
  q.yaw = mixCh(q.yaw, -side * 12, hold)
  q.roll = mixCh(q.roll, -6 * side, hold)
  q.blinkL = liftLid(q.blinkL, 0.56 * hold)
  q.blinkR = liftLid(q.blinkR, 0.62 * hold)
  q.brow = mixCh(q.brow, -0.62, hold)
  q.sass = mixCh(q.sass, 0.65, hold)
  q.spread = liftLid(q.spread, 0.42 * hold)
  q.earL = mixCh(q.earL, -0.68, hold)
  q.earR = mixCh(q.earR, -0.68, hold)
  q.gag = 0
  q.gagSize = 0
}

function applyMindblown({ q, d, u, hold, pop, side }: ComedyPoseCtx): void {
  q.pupil = mixCh(q.pupil, 0.7, hold)
  q.wow = mixCh(q.wow, 1, hold)
  q.exclaim = mixCh(q.exclaim, 1, hold)
  q.open = liftLid(q.open, 0.88 * hold)
  q.round = liftLid(q.round, 0.62 * hold)
  q.blinkL = dampLid(q.blinkL, 0.9 * hold)
  q.blinkR = dampLid(q.blinkR, 0.9 * hold)
  q.crane = mixCh(q.crane, -0.62, hold)
  q.pitch = mixCh(q.pitch, -7, hold)
  q.bounce = mixCh(q.bounce, 1.15 * sin(PI * u), hold)
  q.earL = mixCh(q.earL, -0.62, hold)
  q.earR = mixCh(q.earR, -0.62, hold)
  q.stretch = 0.07 * sin(PI * sat(d / 0.45))
  const [sx, sy] = cameraShake(d, 0.6)
  q.shakeX = sx
  q.shakeY = sy
  setGag(q, 'shockRing', u, pop, side)
}

function applyVibing({ q, u, hold, pop, side }: ComedyPoseCtx): void {
  const beat = sin(2 * PI * 2 * u)
  q.roll = mixCh(q.roll, 10 * beat, hold)
  q.yaw = mixCh(q.yaw, 8 * beat, hold)
  q.pitch = mixCh(q.pitch, 3 * sin(2 * PI * 4 * u), hold)
  q.bounce = mixCh(q.bounce, 0.55 * abs(beat), hold)
  q.blinkL = liftLid(q.blinkL, 0.52 * hold)
  q.blinkR = liftLid(q.blinkR, 0.52 * hold)
  q.hype = mixCh(q.hype, 0.52, hold)
  q.spread = liftLid(q.spread, 0.36 * hold)
  q.brow = mixCh(q.brow, 0.24, hold)
  q.earL = mixCh(q.earL, 0.38 + 0.18 * beat, hold)
  q.earR = mixCh(q.earR, 0.38 - 0.18 * beat, hold)
  setGag(q, 'musicNote', u, pop, side)
}

export const MEME_APPLIERS: Partial<Record<ReactionKind, (c: ComedyPoseCtx) => void>> = {
  sixSeven: applySixSeven,
  cinema: applyCinema,
  sus: applySus,
  cook: applyCook,
  aura: applyAura,
  skull: applySkull,
  sarcasm: applySarcasm,
  thinking: applyThinking,
  salty: applySalty,
  nervous: applyNervous,
  disgust: applyDisgust,
  mindblown: applyMindblown,
  vibing: applyVibing
}
