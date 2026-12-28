import type { AvatarAiSpeechTrack, AvatarWordCue, AvatarWordCueKind } from '@shared/types'
import {
  buildControlTables, buildSpeechTables, hasSuppressed, hasValidAiVad, isQuietSpan, rangeHasCut,
  rangeMean, sampleAiValue, sideAt, statsIn, type ControlTables, type SpeechTables, type VoicedStats
} from './comedy-signals'
import type { ReactionCue, ReactionKind } from './direction'
import type { EmotionSignalOptions } from './emotion-signals'
import type { GameController } from './gaming'
import { elem, max, min, num, sqrt } from './mesh'
import type { ReactionEvidence } from './reactions'
import type { DetectedEvents, SpeechAnalysis } from './speech-events'
import type { GameControlPose } from './types'

type ControlFn = (t: number) => Partial<GameControlPose>

const REARM_FRAMES = 85

const WAVE2_WORD_KINDS = new Set<AvatarWordCueKind>([
  'sixSeven', 'cinema', 'sus', 'cook', 'aura', 'skull',
  'mindblown', 'sarcasm', 'thinking', 'salty', 'nervous', 'disgust'
])
const WAVE1_LLM_KINDS = new Set<AvatarWordCueKind>(['smug', 'panic', 'cry', 'deadpan', 'love', 'scheme'])

function rawCueList(options: EmotionSignalOptions): readonly AvatarWordCue[] {
  return [...(options.wordCues ?? []), ...(options.aiTrack?.wordCues ?? [])]
}

function isPositiveCue(c: AvatarWordCue): boolean {
  if (!Number.isFinite(c.start)) return false
  return Number.isFinite(c.end) && c.start >= 0 && c.end > c.start
}

function mergeCueInto(prev: AvatarWordCue, c: AvatarWordCue): void {
  prev.end = max(prev.end, c.end)
  if (c.llm) prev.llm = true
}

export function mergeWordCueSources(options: EmotionSignalOptions): AvatarWordCue[] {
  const sorted = rawCueList(options).filter(isPositiveCue).sort((a, b) => a.start - b.start)
  const out: AvatarWordCue[] = []
  const lastByKind = new Map<AvatarWordCueKind, AvatarWordCue>()
  for (const c of sorted) {
    const prev = lastByKind.get(c.kind)
    if (prev && c.start <= prev.end + 0.35) mergeCueInto(prev, c)
    else {
      const copy: AvatarWordCue = { ...c }
      out.push(copy)
      lastByKind.set(c.kind, copy)
    }
  }
  return out
}

const makeCue = (time: number, kind: ReactionKind, source: string, controls: ControlFn, strength = 0.85): ReactionCue =>
  ({ time, kind, side: sideAt(controls, time), source, featured: true, strength })

function scanArmed(n: number, minStart: number, tailNeed: number, matchAt: (i: number) => ReactionCue | null): ReactionCue[] {
  const out: ReactionCue[] = []
  let armed = true, falseRun = 0
  for (let i = minStart; i + tailNeed <= n; i += 1) {
    const cue = matchAt(i)
    if (cue) {
      if (armed) out.push(cue)
      armed = false
      falseRun = 0
    } else if (++falseRun >= REARM_FRAMES) armed = true
  }
  return out
}

function isFrameLightlyVoiced(st: SpeechTables, aiTrack: AvatarAiSpeechTrack | undefined, i: number): boolean {
  if (st.voiced[i]) return true
  const f = st.frames[i]
  if (!f || f.energy < 0.45) return false
  return f.speech >= 0.16 || sampleAiValue(aiTrack, aiTrack?.vad, f.time, 0) >= 0.3
}

function hasLightVoice(st: SpeechTables, aiTrack: AvatarAiSpeechTrack | undefined, cue: AvatarWordCue): boolean {
  const lo = max(0, Math.floor((cue.start - 0.25) * 100))
  const hi = min(st.frames.length, Math.ceil((cue.end + 0.25) * 100))
  if (hasSuppressed(st, lo, hi)) return false
  let active = 0
  for (let i = lo; i < hi; i += 1) if (isFrameLightlyVoiced(st, aiTrack, i)) active += 1
  return active >= 4
}

function isAcceptedWordOrLlmCue(c: AvatarWordCue): boolean {
  if (WAVE2_WORD_KINDS.has(c.kind)) return true
  return Boolean(c.llm) && WAVE1_LLM_KINDS.has(c.kind)
}

function detectDirectWordAndLlmCues(
  st: SpeechTables, aiTrack: AvatarAiSpeechTrack | undefined, wordCues: readonly AvatarWordCue[], controls: ControlFn
): ReactionCue[] {
  return wordCues
    .filter((c) => isAcceptedWordOrLlmCue(c) && hasLightVoice(st, aiTrack, c))
    .map((c) => makeCue(c.start, c.kind as ReactionKind, c.llm ? 'llm' : 'word', controls, c.llm ? 0.88 : 0.92))
}

// Prosodic sarcasm from 'praise' word cues (flat/falling F0, negative SER undertone, or post-crash).
function collectF0In(st: SpeechTables, lo: number, hi: number): number[] {
  const out: number[] = []
  for (let i = lo; i < hi; i += 1) {
    const f0 = st.voiced[i] ? (st.frames[i]?.f0 ?? 0) : 0
    if (f0 > 0) out.push(f0)
  }
  return out
}

function meanRange(arr: readonly number[], a: number, b: number): number {
  let sum = 0
  for (let i = a; i < b; i += 1) sum += arr[i] ?? 0
  return b > a ? sum / (b - a) : 0
}

function isFlatMonotoneF0(f0s: readonly number[], median: number): boolean {
  const sorted = [...f0s].sort((a, b) => a - b)
  const q25 = sorted[sorted.length >> 2] ?? 0
  const q50 = sorted[sorted.length >> 1] ?? 1
  const q75 = sorted[(sorted.length * 3) >> 2] ?? 0
  return (q75 - q25) / max(1, q50) <= 0.045 && q75 <= median * 1.06
}

function isFlatOrFallingF0(f0s: readonly number[], median: number): boolean {
  if (f0s.length < 6) return false
  const mid = f0s.length >> 1
  const falling = meanRange(f0s, mid, f0s.length) <= meanRange(f0s, 0, mid) * 0.94
  return falling || isFlatMonotoneF0(f0s, median)
}

function isActionCrashPoint(ct: ControlTables, p: number): boolean {
  if (p < 0.8 || rangeMean(ct.sumA, ct.steps, p - 0.8, p) < 0.48 - 1e-6) return false
  return rangeHasCut(ct, p - 0.08, p + 0.12) || rangeMean(ct.sumA, ct.steps, p, p + 0.8) <= 0.22 + 1e-6
}

function hasCrashWithin(ct: ControlTables, tEnd: number, lookback: number): boolean {
  const t0 = max(0.8, tEnd - lookback)
  for (let p = t0; p <= tEnd + 1e-6; p += 0.2) if (isActionCrashPoint(ct, p)) return true
  return false
}

const isNegativeUndertone = (s: VoicedStats): boolean => (s.meanAng >= 0.28 || s.meanSad >= 0.28) && s.meanHap < 0.45

function isSarcasticPraise(
  st: SpeechTables, ct: ControlTables, aiTrack: AvatarAiSpeechTrack | undefined, cue: AvatarWordCue
): boolean {
  if (!hasLightVoice(st, aiTrack, cue)) return false
  const lo = max(0, Math.floor((cue.start - 0.2) * 100)), hi = min(st.frames.length, Math.ceil((cue.end + 0.3) * 100))
  const s = statsIn(st, lo, hi)
  if (isNegativeUndertone(s) || hasCrashWithin(ct, cue.start, 3.5)) return true
  return s.meanHap < 0.48 && isFlatOrFallingF0(collectF0In(st, lo, hi), st.median)
}

function detectProsodicSarcasmCues(
  st: SpeechTables, ct: ControlTables, aiTrack: AvatarAiSpeechTrack | undefined,
  wordCues: readonly AvatarWordCue[], controls: ControlFn
): ReactionCue[] {
  return wordCues
    .filter((c) => c.kind === 'praise' && isSarcasticPraise(st, ct, aiTrack, c))
    .map((c) => makeCue(c.start, 'sarcasm', 'prosody', controls, 0.84))
}

// Signal-only 1: thinking (contemplative medium-low tail + pause in calm gameplay).
function meanMouthIn(st: SpeechTables, lo: number, hi: number): { meanOpen: number; meanRound: number } {
  let n = 0, open = 0, round = 0
  for (let i = lo; i < hi; i += 1) {
    const f = st.voiced[i] ? st.frames[i] : undefined
    if (!f) continue
    n += 1; open += f.open; round += f.round
  }
  return n > 0 ? { meanOpen: open / n, meanRound: round / n } : { meanOpen: 0, meanRound: 0 }
}

const isGentleQuestionDrift = (ratio: number): boolean => ratio >= 1.035 && ratio <= 1.135

function hasThinkingInflection(st: SpeechTables, lo: number, hi: number): boolean {
  if (meanMouthIn(st, lo, hi).meanRound >= 0.34) return true
  const f0s = collectF0In(st, lo, hi)
  if (f0s.length < 16) return false
  const mid = f0s.length >> 1
  return isGentleQuestionDrift(meanRange(f0s, mid, f0s.length) / max(1, meanRange(f0s, 0, mid)))
}

const isThinkingStatsCalm = (s: VoicedStats): boolean => s.count >= 38 && s.meanL >= 0.28 && s.meanL <= 0.68 && s.maxL < 0.85
const isThinkingMoodCalm = (s: VoicedStats): boolean => s.meanAng < 0.3 && s.meanSad < 0.45 && s.meanHap < 0.45

function isThinkingSpanClean(st: SpeechTables, ct: ControlTables, i: number): boolean {
  const t = i / 100
  if (hasSuppressed(st, i - 55, i + 45) || !isQuietSpan(st, i, i + 45)) return false
  return !rangeHasCut(ct, t - 0.55, t + 0.45) && rangeMean(ct.sumA, ct.steps, t - 0.55, t + 0.45) < 0.25
}

function matchThinkingAt(st: SpeechTables, ct: ControlTables, controls: ControlFn, i: number): ReactionCue | null {
  if (!isThinkingSpanClean(st, ct, i)) return null
  const s = statsIn(st, i - 55, i)
  if (!isThinkingStatsCalm(s) || !isThinkingMoodCalm(s)) return null
  return hasThinkingInflection(st, i - 55, i) ? makeCue(i / 100, 'thinking', 'contemplative', controls, 0.76) : null
}

// Signal-only 2: salty (muted angry grumbling below rage OR post-crash low mutter).
const isMutedAngryStats = (s: VoicedStats): boolean => s.count >= 42 && s.meanAng >= 0.34 && s.meanAng < 0.65 && s.maxE < 11.5
const isGrumbleEnergy = (s: VoicedStats): boolean => s.meanL >= 0.25 && s.meanL <= 0.85 && s.maxL < 1.05 && s.meanHap < 0.35
const isMutterStats = (s: VoicedStats): boolean => s.count >= 32 && s.meanL >= 0.22 && s.meanL <= 0.72 && s.meanHap < 0.3

function isLowPitchMutter(st: SpeechTables, lo: number, hi: number): boolean {
  const f0s = collectF0In(st, lo, hi)
  return f0s.length >= 12 && meanRange(f0s, 0, f0s.length) <= st.median * 0.93
}

const isMutedGrumble = (s: VoicedStats): boolean => isMutedAngryStats(s) && isGrumbleEnergy(s)

function isPostCrashMutter(st: SpeechTables, ct: ControlTables, i: number, s: VoicedStats): boolean {
  if (!isMutterStats(s) || !isLowPitchMutter(st, i, i + 55)) return false
  return hasCrashWithin(ct, i / 100, 2.2)
}

function matchSaltyAt(st: SpeechTables, ct: ControlTables, controls: ControlFn, i: number): ReactionCue | null {
  if (hasSuppressed(st, i, i + 65)) return null
  const s = statsIn(st, i, i + 65)
  if (isMutedGrumble(s)) return makeCue(i / 100, 'salty', 'grumble', controls, 0.78)
  return isPostCrashMutter(st, ct, i, s) ? makeCue(i / 100, 'salty', 'post-crash', controls, 0.76) : null
}

// Signal-only 3: nervous (tentative moderate speech right after sharp gameplay tension spike / cut).
function hasTensionSpikeBefore(ct: ControlTables, t: number): boolean {
  if (t < 0.5 || rangeHasCut(ct, t, t + 0.55)) return false
  if (rangeMean(ct.sumA, ct.steps, t, t + 0.55) > 0.4 + 1e-6) return false
  return rangeHasCut(ct, max(0, t - 1.1), t - 0.04) || rangeMean(ct.sumA, ct.steps, max(0, t - 1.1), t - 0.1) >= 0.52 - 1e-6
}

const isTentativeStats = (s: VoicedStats): boolean => s.count >= 18 && s.count <= 46 && s.meanL >= 0.24 && s.meanL <= 0.7
const isTentativeMood = (s: VoicedStats): boolean => s.maxL < 0.85 && s.meanAng < 0.35 && s.meanHap < 0.4

function isTenseHighPitch(st: SpeechTables, lo: number, hi: number): boolean {
  const f0s = collectF0In(st, lo, hi)
  return f0s.length >= 8 && meanRange(f0s, 0, f0s.length) >= st.median * 1.03
}

const isTentativeVoice = (st: SpeechTables, i: number, s: VoicedStats): boolean =>
  isTentativeStats(s) && isTentativeMood(s) && isTenseHighPitch(st, i, i + 55)

function matchNervousAt(st: SpeechTables, ct: ControlTables, controls: ControlFn, i: number): ReactionCue | null {
  const t = i / 100
  if (hasSuppressed(st, i, i + 55) || !hasTensionSpikeBefore(ct, t)) return null
  return isTentativeVoice(st, i, statsIn(st, i, i + 55)) ? makeCue(t, 'nervous', 'tension', controls, 0.77) : null
}

// Signal-only 4: mindblown (sudden high-energy wide-jaw awe jump + hap or post-spike/cut).
const isAweBurstStats = (s: VoicedStats): boolean => s.count >= 30 && s.maxE >= 8.5 && s.meanL >= 0.75 && s.maxF >= 1.22
const isAweMoodClean = (s: VoicedStats): boolean => s.meanAng < 0.35 && s.meanSad < 0.3

function hasBigSpikeOrCutBefore(ct: ControlTables, t: number): boolean {
  if (rangeHasCut(ct, max(0, t - 1.1), t + 0.08)) return true
  return t >= 0.8 && rangeMean(ct.sumA, ct.steps, t - 0.8, t) >= 0.62 - 1e-6
}

function hasAweContext(ct: ControlTables, s: VoicedStats, meanRound: number, t: number): boolean {
  if (s.meanHap >= 0.42 && meanRound >= 0.22) return true
  return hasBigSpikeOrCutBefore(ct, t)
}

const isAweVoice = (s: VoicedStats): boolean => isAweBurstStats(s) && isAweMoodClean(s)

function matchMindblownAt(st: SpeechTables, ct: ControlTables, controls: ControlFn, i: number): ReactionCue | null {
  const s = statsIn(st, i, i + 45)
  if (hasSuppressed(st, i, i + 45) || !isAweVoice(s)) return null
  const mouth = meanMouthIn(st, i, i + 45)
  const ok = mouth.meanOpen >= 0.4 && hasAweContext(ct, s, mouth.meanRound, i / 100)
  return ok ? makeCue(i / 100, 'mindblown', 'awe', controls, 0.88) : null
}

// Signal-only 5: vibing (4+ steady periodic energy peaks 0.35-0.85 s apart, low speech VAD, low clicks).
function smoothEnergyAt(st: SpeechTables, i: number): number {
  const e0 = st.frames[max(0, i - 1)]?.energy ?? 0
  const e1 = st.frames[i]?.energy ?? 0
  const e2 = st.frames[min(st.frames.length - 1, i + 1)]?.energy ?? 0
  return (e0 + e1 + e2) / 3
}

function isLocalEnergyPeak(vals: Float64Array, i: number, floor: number): boolean {
  const v = num(vals, i)
  if (v < floor) return false
  return v >= num(vals, i - 1) && v > num(vals, i + 1)
}

function pushOrReplacePeak(peaks: { idx: number; val: number }[], idx: number, val: number): void {
  const last = peaks[peaks.length - 1]
  if (!last || idx - last.idx >= 28) peaks.push({ idx, val })
  else if (val > last.val) peaks[peaks.length - 1] = { idx, val }
}

function extractRhythmPeaks(st: SpeechTables, refEnergy: number): { idx: number; val: number }[] {
  const n = st.frames.length, vals = new Float64Array(n)
  for (let i = 0; i < n; i += 1) vals[i] = smoothEnergyAt(st, i)
  const floor = max(0.35, 0.22 * refEnergy), peaks: { idx: number; val: number }[] = []
  for (let i = 2; i + 2 < n; i += 1) {
    if (isLocalEnergyPeak(vals, i, floor)) pushOrReplacePeak(peaks, i, num(vals, i))
  }
  return peaks
}

function minEnergyBetween(st: SpeechTables, a: number, b: number): number {
  let lo = Infinity
  for (let i = a + 2; i < b - 1; i += 1) lo = min(lo, st.frames[i]?.energy ?? Infinity)
  return lo
}

function hasRhythmValleys(st: SpeechTables, p0: number, p1: number, p2: number, p3: number, minPeak: number): boolean {
  const hiValley = max(minEnergyBetween(st, p0, p1), minEnergyBetween(st, p1, p2), minEnergyBetween(st, p2, p3))
  return hiValley <= 0.58 * minPeak
}

function isSteadyBeatQuad(p0: number, p1: number, p2: number, p3: number): boolean {
  const g1 = (p1 - p0) / 100, g2 = (p2 - p1) / 100, g3 = (p3 - p2) / 100
  if (min(g1, g2, g3) < 0.35 - 1e-6 || max(g1, g2, g3) > 0.85 + 1e-6) return false
  const meanG = (g1 + g2 + g3) / 3
  const cv = sqrt(((g1 - meanG) ** 2 + (g2 - meanG) ** 2 + (g3 - meanG) ** 2) / 3) / meanG
  return cv <= 0.14
}

function meanVadIn(aiTrack: AvatarAiSpeechTrack | undefined, lo: number, hi: number): number {
  if (!hasValidAiVad(aiTrack, lo / 100)) return 0
  let sum = 0
  for (let i = lo; i < hi; i += 1) sum += sampleAiValue(aiTrack, aiTrack?.vad, i / 100, 0)
  return sum / max(1, hi - lo)
}

function isLowSpeechSpan(st: SpeechTables, aiTrack: AvatarAiSpeechTrack | undefined, lo: number, hi: number): boolean {
  if (hasSuppressed(st, lo, hi)) return false
  const voicedRatio = (num(st.voicedPref, hi) - num(st.voicedPref, lo)) / max(1, hi - lo)
  return voicedRatio <= 0.18 && meanVadIn(aiTrack, lo, hi) <= 0.22
}

function isLowClickCalmGame(ct: ControlTables, t0: number, t1: number): boolean {
  if (rangeHasCut(ct, t0, t1) || rangeMean(ct.sumA, ct.steps, t0, t1) > 0.45) return false
  const clicks = ct.clickTimes.filter((t) => t >= t0 && t <= t1).length
  return clicks / max(0.5, t1 - t0) <= 1.2
}

function matchesVibingQuad(
  st: SpeechTables, ct: ControlTables, aiTrack: AvatarAiSpeechTrack | undefined,
  q: readonly [{ idx: number; val: number }, { idx: number; val: number }, { idx: number; val: number }, { idx: number; val: number }]
): boolean {
  const [a, b, c, d] = q
  if (!isSteadyBeatQuad(a.idx, b.idx, c.idx, d.idx)) return false
  if (!hasRhythmValleys(st, a.idx, b.idx, c.idx, d.idx, min(a.val, b.val, c.val, d.val))) return false
  const pEnd = min(st.frames.length, d.idx + 18)
  return isLowSpeechSpan(st, aiTrack, a.idx, pEnd) && isLowClickCalmGame(ct, a.idx / 100, pEnd / 100)
}

type PeakQuad = readonly [{ idx: number; val: number }, { idx: number; val: number }, { idx: number; val: number }, { idx: number; val: number }]

const ZERO_PEAK = { idx: 0, val: 0 }

function peakQuadAt(peaks: readonly { idx: number; val: number }[], m: number, rearmIdx: number): PeakQuad | null {
  const a = elem(peaks, m, ZERO_PEAK)
  if (a.idx < rearmIdx) return null
  return [a, elem(peaks, m + 1, ZERO_PEAK), elem(peaks, m + 2, ZERO_PEAK), elem(peaks, m + 3, ZERO_PEAK)]
}

function detectVibingCues(
  st: SpeechTables, ct: ControlTables, refEnergy: number, aiTrack: AvatarAiSpeechTrack | undefined, controls: ControlFn
): ReactionCue[] {
  const peaks = extractRhythmPeaks(st, refEnergy), out: ReactionCue[] = []
  let rearmIdx = 0
  for (let m = 0; m + 3 < peaks.length; m += 1) {
    const quad = peakQuadAt(peaks, m, rearmIdx)
    if (quad && matchesVibingQuad(st, ct, aiTrack, quad)) {
      out.push(makeCue(quad[0].idx / 100, 'vibing', 'rhythm', controls, 0.78))
      rearmIdx = quad[3].idx + 150
    }
  }
  return out
}

export function collectMemeEmotionCues(
  analysis: SpeechAnalysis,
  _detected: DetectedEvents,
  _evidence: ReactionEvidence,
  controls: GameController | ControlFn = () => ({}),
  options: EmotionSignalOptions = {}
): ReactionCue[] {
  const st = buildSpeechTables(analysis, options.aiTrack)
  const ct = buildControlTables(st.frames.length / 100, controls, options.motionTrack)
  const wordCues = mergeWordCueSources(options)
  const n = st.frames.length
  return [
    ...detectDirectWordAndLlmCues(st, options.aiTrack, wordCues, controls),
    ...detectProsodicSarcasmCues(st, ct, options.aiTrack, wordCues, controls),
    ...scanArmed(n, 55, 45, (i) => matchThinkingAt(st, ct, controls, i)),
    ...scanArmed(n, 0, 65, (i) => matchSaltyAt(st, ct, controls, i)),
    ...scanArmed(n, 50, 55, (i) => matchNervousAt(st, ct, controls, i)),
    ...scanArmed(n, 0, 45, (i) => matchMindblownAt(st, ct, controls, i)),
    ...detectVibingCues(st, ct, analysis.ref, options.aiTrack, controls)
  ].sort((a, b) => a.time - b.time)
}
