import type { AvatarPresence } from '@shared/avatar-types'
import type { AvatarAiSpeechTrack } from '@shared/types'
import { roamMotionGuard } from './comedy-pose'
import type { ReactionKind, ScheduledReaction } from './direction'
import { max, min, mix, smooth } from './mesh'
import { mergeSpans, type TimeSpan } from './reactions'
import type { SpeechFrame } from './speech-events'
import type { GameControlPose } from './types'

export interface StageSilenceSpan extends TimeSpan {
  trailing: boolean
}

export interface StagePresencePlan {
  duration: number
  calmTalkingIntro: boolean
  featured: readonly ScheduledReaction[]
  silences: readonly StageSilenceSpan[]
  roam: { start: number; duration: number } | null
}

export interface StagePresenceOptions {
  aiTrack?: AvatarAiSpeechTrack
  swearSpans?: readonly TimeSpan[]
  roam?: { start: number; duration: number } | null
}

export interface StagePresenceSample {
  stageZoom: number
  stageFade: number
}

const PUNCH_CURVES: Partial<Record<ReactionKind, readonly [number, number, number]>> = {
  rage: [0.14, 0.105, 0.07],
  mindblown: [0.13, 0.095, 0.06],
  cinema: [0.12, 0.09, 0.055],
  startle: [0.12, 0.08, 0.04],
  skull: [0.11, 0.08, 0.05],
  sixSeven: [0.1, 0.075, 0.045],
  panic: [0.1, 0.075, 0.045],
  cheer: [0.1, 0.075, 0.05],
  aura: [0.095, 0.07, 0.045],
  cook: [0.09, 0.068, 0.042],
  laugh: [0.09, 0.07, 0.045],
  smug: [0.08, 0.06, 0.035]
}

export function reactionPunchZoom(kind: ReactionKind, d: number): number {
  const knots = PUNCH_CURVES[kind]
  if (!knots || d <= 0 || d >= 0.85) return 0
  const [p1, p2, p3] = knots
  if (d < 0.1) return mix(0, p1, smooth(0, 0.1, d))
  if (d < 0.2) return mix(p1, p2, smooth(0.1, 0.2, d))
  if (d < 0.38) return mix(p2, p3, smooth(0.2, 0.38, d))
  return mix(p3, 0, smooth(0.38, 0.85, d))
}

function isFrameActiveOrSuppressed(f: SpeechFrame, aiTrack?: AvatarAiSpeechTrack): { voiced: boolean; suppressed: boolean } {
  if (aiTrack && aiTrack.vad.length > 0 && aiTrack.frameRate > 0) {
    const idx = Math.round(f.time * aiTrack.frameRate)
    if (idx >= 0 && idx < aiTrack.vad.length && Number.isFinite(aiTrack.vad[idx])) {
      const main = aiTrack.mainVoice?.[idx]
      const suppressed = main !== undefined && Number.isFinite(main) && main < 0.8
      return { voiced: !suppressed && (aiTrack.vad[idx] ?? 0) >= 0.3, suppressed }
    }
  }
  return { voiced: f.speech >= 0.2 || f.energy >= 0.85, suppressed: false }
}

function detectCalmTalkingIntro(
  frames: readonly SpeechFrame[], controls: (t: number) => Partial<GameControlPose>, aiTrack?: AvatarAiSpeechTrack
): boolean {
  if (frames.length < 120) return false
  let voiced = 0
  let sumAction = 0
  for (let i = 0; i < 120; i += 1) {
    const f = frames[i]
    if (!f) continue
    if (isFrameActiveOrSuppressed(f, aiTrack).voiced) voiced += 1
    sumAction += controls(f.time).action ?? 0
  }
  return voiced / 120 >= 0.6 && sumAction / 120 <= 0.2
}

function buildSilenceSpans(
  frames: readonly SpeechFrame[], duration: number, aiTrack?: AvatarAiSpeechTrack, swearSpans?: readonly TimeSpan[]
): StageSilenceSpan[] {
  const speechRaw: TimeSpan[] = []
  const suppressedRaw: TimeSpan[] = []
  let sStart = -1
  let supStart = -1
  for (let i = 0; i < frames.length; i += 1) {
    const f = frames[i]
    if (!f) continue
    const { voiced, suppressed } = isFrameActiveOrSuppressed(f, aiTrack)
    if (voiced && sStart < 0) sStart = i
    else if (!voiced && sStart >= 0) {
      speechRaw.push({ start: sStart / 100, end: i / 100 })
      sStart = -1
    }
    if (suppressed && supStart < 0) supStart = i
    else if (!suppressed && supStart >= 0) {
      suppressedRaw.push({ start: supStart / 100, end: i / 100 })
      supStart = -1
    }
  }
  if (sStart >= 0) speechRaw.push({ start: sStart / 100, end: duration })
  if (supStart >= 0) suppressedRaw.push({ start: supStart / 100, end: duration })
  // Bridge brief inter-word speech gaps (< 180 ms), then union swear-cover and suppressed-speaker exclusions.
  const bridgedSpeech = mergeSpans(speechRaw, 0.18 - 1e-9)
  const swearHolds = (swearSpans ?? []).map((s) => ({ start: s.start, end: s.end + 0.97 }))
  const occupied = mergeSpans([...bridgedSpeech, ...suppressedRaw, ...swearHolds], 0)
  const silences: StageSilenceSpan[] = []
  let cursor = 0
  for (const span of occupied) {
    if (span.start > cursor + 1e-6) {
      silences.push({ start: cursor, end: span.start, trailing: false })
    }
    cursor = max(cursor, span.end)
  }
  if (duration > cursor + 1e-6) {
    silences.push({ start: cursor, end: duration, trailing: true })
  }
  return silences
}

export function buildStagePresence(
  frames: readonly SpeechFrame[],
  controls: (t: number) => Partial<GameControlPose>,
  reactions: readonly ScheduledReaction[],
  options: StagePresenceOptions = {}
): StagePresencePlan {
  const duration = frames.length / 100
  const featured = reactions
    .filter((r) => Boolean(r.featured) || r.kind in PUNCH_CURVES && r.kind !== 'startle')
    .sort((a, b) => a.time - b.time)
  return {
    duration,
    calmTalkingIntro: detectCalmTalkingIntro(frames, controls, options.aiTrack),
    featured,
    silences: buildSilenceSpans(frames, duration, options.aiTrack, options.swearSpans),
    roam: options.roam ?? null
  }
}

function findLastSpanBefore(
  list: readonly { start?: number; time?: number }[], t: number, key: 'start' | 'time'
): number {
  let lo = 0
  let hi = list.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    const v = (key === 'start' ? list[mid]?.start : list[mid]?.time) ?? 0
    if (v <= t) lo = mid + 1
    else hi = mid
  }
  return lo - 1
}

function maxPunchAt(featured: readonly ScheduledReaction[], t: number): number {
  const idx = findLastSpanBefore(featured, t, 'time')
  let best = 0
  for (let i = max(0, idx - 1); i <= idx; i += 1) {
    const r = featured[i]
    if (r) best = max(best, reactionPunchZoom(r.kind, t - r.time))
  }
  return best
}

function featuredDuckSuppression(featured: readonly ScheduledReaction[], t: number): number {
  const idx = findLastSpanBefore(featured, t + 0.12, 'time')
  let sup = 0
  for (let i = max(0, idx - 1); i <= min(featured.length - 1, idx + 1); i += 1) {
    const r = featured[i]
    if (!r) continue
    const w = smooth(r.time - 0.12, r.time + 0.06, t) * (1 - smooth(r.end - 0.15, r.end + 0.15, t))
    if (w > sup) sup = w
  }
  return sup
}

function sampleDuck(plan: StagePresencePlan, t: number): number {
  const idx = findLastSpanBefore(plan.silences, t, 'start')
  if (idx < 0) return 0
  const span = plan.silences[idx]
  if (!span || t > span.end + 0.04) return 0
  const rise = smooth(2.5, 3.15, t - span.start)
  if (rise <= 0) return 0
  const hold = span.trailing ? 1 : 1 - smooth(span.end - 0.1, span.end + 0.04, t)
  return rise * hold * (1 - featuredDuckSuppression(plan.featured, t))
}

export function sampleStagePresence(
  plan: StagePresencePlan, t: number, presence: AvatarPresence = 'steady'
): StagePresenceSample {
  if (presence === 'steady' || !Number.isFinite(t)) return { stageZoom: 0, stageFade: 0 }
  const guard = roamMotionGuard(t, plan.roam)
  if (guard <= 0) return { stageZoom: 0, stageFade: 0 }
  const intro = plan.calmTalkingIntro ? 0.055 * smooth(0, 0.55, t) * (1 - smooth(2.8, 4.5, t)) : 0
  const punch = maxPunchAt(plan.featured, t)
  const enlarge = max(intro, punch)
  if (presence === 'dynamic') return { stageZoom: guard * enlarge, stageFade: 0 }
  const duck = sampleDuck(plan, t)
  return {
    stageZoom: guard * (enlarge - 0.14 * duck),
    stageFade: guard * 0.28 * duck
  }
}
