import { AVATAR_FLASH_DIFF } from '@shared/avatar-types'
import type { AvatarAiSpeechTrack, AvatarWordCue, AvatarWordCueKind } from '@shared/types'
import {
  buildControlTables, buildSpeechTables, hasSuppressed, hasValidAiVad, rangeHasCut, rangeMean,
  sampleAiValue, sideAt, statsIn, type ComedySignalOptions, type ControlTables, type SpeechTables, type VoicedStats
} from './comedy-signals'
import type { ReactionCue, ReactionKind } from './direction'
import type { GameController, MotionTrackInput } from './gaming'
import { mergeWordCueSources } from './meme-signals'
import { max, min, num } from './mesh'
import { aiVoiceSpans, mergeSpans, type ReactionEvidence, type TimeSpan } from './reactions'
import type { DetectedEvents, SpeechAnalysis } from './speech-events'
import type { GameControlPose } from './types'

export interface EmotionSignalOptions extends ComedySignalOptions { wordCues?: readonly AvatarWordCue[] }

type ControlFn = (t: number) => Partial<GameControlPose>
interface WordWindow { lo: number; hi: number; suppressed: boolean; stats: VoicedStats; maxAllL: number; maxOnset: number }
interface WhipRun { start: number; end: number; ux: number; uy: number }
interface WhipAccum { start: number; end: number; sx: number; sy: number }
const REARM_FRAMES = 75

const cuesOfKind = (cues: readonly AvatarWordCue[], kind: AvatarWordCueKind): AvatarWordCue[] => cues.filter((c) => c.kind === kind)
const makeCue = (time: number, kind: ReactionKind, source: string, controls: ControlFn, strength = 0.8): ReactionCue =>
  ({ time, kind, side: sideAt(controls, time), source, featured: true, strength })

function scanPeakIn(st: SpeechTables, lo: number, hi: number): { maxAllL: number; maxOnset: number } {
  let maxAllL = 0, maxOnset = 0
  for (let i = lo; i < hi; i += 1) {
    const f = st.frames[i]
    if (!f) continue
    maxAllL = max(maxAllL, f.level)
    maxOnset = max(maxOnset, f.onset)
  }
  return { maxAllL, maxOnset }
}

function wordWindow(st: SpeechTables, cue: AvatarWordCue, padLo: number, padHi: number): WordWindow {
  const lo = max(0, Math.floor((cue.start - padLo) * 100)), hi = min(st.frames.length, Math.ceil((cue.end + padHi) * 100))
  const peaks = scanPeakIn(st, lo, hi)
  return { lo, hi, suppressed: hasSuppressed(st, lo, hi), stats: statsIn(st, lo, hi), maxAllL: peaks.maxAllL, maxOnset: peaks.maxOnset }
}

function scanArmedFrames(n: number, minStart: number, tailNeed: number, matchAt: (i: number) => ReactionCue | null): ReactionCue[] {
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

// 1. smug: word + confident voice OR post-clutch calm confident phrase.
const isSmugWordOk = (w: WordWindow): boolean => !w.suppressed && w.stats.count >= 10 && w.stats.meanAng < 0.45 && w.stats.meanSad < 0.45

function hasClutchBefore(ct: ControlTables, t: number): boolean {
  for (const gap of [0, 0.16, 0.32, 0.48]) {
    const cEnd = t - gap
    if (cEnd < 1.2 || rangeHasCut(ct, cEnd - 1.2, t + 0.6)) continue
    if (rangeMean(ct.sumA, ct.steps, cEnd - 1.2, cEnd) >= 0.6 - 1e-6) return true
  }
  return false
}

function isSmugPhraseCalm(s: VoicedStats): boolean {
  if (s.count < 50 || s.meanL < 0.45 || s.meanL > 0.95) return false
  return s.meanAng < 0.4 && s.meanSad < 0.4
}

function matchSmugClutch(st: SpeechTables, ct: ControlTables, controls: ControlFn, i: number): ReactionCue | null {
  const t = i / 100
  if (hasSuppressed(st, max(0, i - 120), i + 60)) return null
  if (rangeMean(ct.sumA, ct.steps, t, t + 0.6) > 0.25 + 1e-6) return null
  if (!isSmugPhraseCalm(statsIn(st, i, i + 60)) || !hasClutchBefore(ct, t)) return null
  return makeCue(t, 'smug', 'clutch', controls)
}

function detectSmugCues(st: SpeechTables, ct: ControlTables, wordCues: readonly AvatarWordCue[], controls: ControlFn): ReactionCue[] {
  const words = cuesOfKind(wordCues, 'smug').filter((c) => isSmugWordOk(wordWindow(st, c, 0.35, 0.35)))
    .map((c) => makeCue(c.start, 'smug', 'word', controls, 0.85))
  return [...words, ...scanArmedFrames(st.frames.length, 120, 60, (i) => matchSmugClutch(st, ct, controls, i))]
}

// 2. panic: word + action/urgency OR intense rapid flips + breathless loud speech.
function isPanicWordOk(ct: ControlTables, cue: AvatarWordCue, w: WordWindow): boolean {
  if (w.suppressed || w.stats.count < 6) return false
  const mid = 0.5 * (cue.start + cue.end)
  const act = rangeMean(ct.sumA, ct.steps, max(0, mid - 0.5), mid + 0.5)
  return act >= 0.42 - 1e-6 || w.maxAllL >= 0.72 || w.maxOnset >= 0.52
}

function mouseDir(controls: ControlFn, t: number): number {
  const mx = controls(t).mouseX ?? 0
  return Math.abs(mx) >= 18 ? Math.sign(mx) : 0
}
function countMouseFlips(controls: ControlFn, t0: number, t1: number): number {
  let flips = 0, prev = 0
  for (let t = t0; t <= t1 + 1e-6; t += 0.04) {
    const s = mouseDir(controls, t)
    if (!s) continue
    if (prev * s < 0) flips += 1
    prev = s
  }
  return flips
}
function countReversalsIn(ct: ControlTables, controls: ControlFn, hasTrack: boolean, t0: number, t1: number): number {
  if (!hasTrack) return countMouseFlips(controls, t0, t1)
  return ct.reversals.filter((r) => r.start >= t0 - 0.08 && r.confirmTime <= t1 + 0.08).length
}
const countBeatsBetween = (beats: readonly number[], lo: number, hi: number): number => beats.filter((b) => b >= lo && b < hi).length

function isPanicSpeechFast(st: SpeechTables, beats: readonly number[], lo: number, hi: number, dur: number): boolean {
  if (hasSuppressed(st, lo, hi) || countBeatsBetween(beats, lo, hi) / dur < 3.2 - 1e-6) return false
  const s = statsIn(st, lo, hi)
  return s.count >= 24 && s.meanL >= 0.65 && s.meanHap < 0.45
}

function matchPanicWindow(
  st: SpeechTables, ct: ControlTables, beats: readonly number[], controls: ControlFn, hasTrack: boolean, i: number, framesSpan: number
): boolean {
  const dur = framesSpan / 100, t0 = i / 100, t1 = t0 + dur
  if (i + framesSpan > st.frames.length || rangeHasCut(ct, t0, t1)) return false
  if (rangeMean(ct.sumA, ct.steps, t0, t1) < 0.68 - 1e-6) return false
  if (countReversalsIn(ct, controls, hasTrack, t0, t1) < 2) return false
  return isPanicSpeechFast(st, beats, i, i + framesSpan, dur)
}

function matchPanicAt(
  st: SpeechTables, ct: ControlTables, beats: readonly number[], controls: ControlFn, hasTrack: boolean, i: number
): ReactionCue | null {
  const hit = matchPanicWindow(st, ct, beats, controls, hasTrack, i, 100) || matchPanicWindow(st, ct, beats, controls, hasTrack, i, 125)
  return hit ? makeCue(i / 100, 'panic', 'action', controls, 0.88) : null
}

function detectPanicCues(
  st: SpeechTables, ct: ControlTables, detected: DetectedEvents, wordCues: readonly AvatarWordCue[], controls: ControlFn, hasTrack: boolean
): ReactionCue[] {
  const words = cuesOfKind(wordCues, 'panic').filter((c) => isPanicWordOk(ct, c, wordWindow(st, c, 0.25, 0.25)))
    .map((c) => makeCue(c.start, 'panic', 'word', controls, 0.9))
  return [...words, ...scanArmedFrames(st.frames.length, 0, 100, (i) => matchPanicAt(st, ct, detected.beats, controls, hasTrack, i))]
}

// 3. cry: word + sadness/crash/low-falling tone OR sustained AI sad speech.
function isCrashAt(ct: ControlTables, p: number): boolean {
  if (p < 1.2 || rangeHasCut(ct, p - 1.2, p + 1)) return false
  return rangeMean(ct.sumA, ct.steps, p - 1.2, p) >= 0.48 - 1e-6 && rangeMean(ct.sumA, ct.steps, p, p + 1) <= 0.25 + 1e-6
}
const hasCryCrash = (ct: ControlTables, cue: AvatarWordCue): boolean => isCrashAt(ct, cue.start) || isCrashAt(ct, cue.end)
function collectVoicedF0(st: SpeechTables, lo: number, hi: number): number[] {
  const f0s: number[] = []
  for (let i = lo; i < hi; i += 1) {
    const f0 = st.voiced[i] ? (st.frames[i]?.f0 ?? 0) : 0
    if (f0 > 0) f0s.push(f0)
  }
  return f0s
}
function meanSlice(arr: readonly number[], a: number, b: number): number {
  let sum = 0
  for (let i = a; i < b; i += 1) sum += arr[i] ?? 0
  return b > a ? sum / (b - a) : 0
}
const isSubduedToneStats = (s: VoicedStats): boolean => s.meanL <= 0.65 && s.meanHap < 0.35 && s.meanAng < 0.45

function isLowOrFallingTone(st: SpeechTables, lo: number, hi: number, s: VoicedStats): boolean {
  if (!isSubduedToneStats(s)) return false
  const f0s = collectVoicedF0(st, lo, hi)
  if (f0s.length < 4) return true
  const mid = f0s.length >> 1
  return meanSlice(f0s, mid, f0s.length) <= meanSlice(f0s, 0, mid) * 1.02 || meanSlice(f0s, 0, f0s.length) <= st.median * 0.98
}

function isCryWordOk(st: SpeechTables, ct: ControlTables, cue: AvatarWordCue, w: WordWindow): boolean {
  if (w.suppressed || w.stats.count < 6) return false
  if (w.stats.meanSad >= 0.35 || hasCryCrash(ct, cue)) return true
  return isLowOrFallingTone(st, w.lo, w.hi, w.stats)
}

const isSadSustained = (s: VoicedStats): boolean => s.count >= 60 && s.meanSad >= 0.72 && s.meanHap < 0.25 && s.meanAng < 0.55

function matchCryAiAt(st: SpeechTables, controls: ControlFn, i: number): ReactionCue | null {
  if (hasSuppressed(st, i, i + 90)) return null
  const s = statsIn(st, i, i + 90)
  return isSadSustained(s) ? makeCue(i / 100, 'cry', 'ai-sad', controls, s.meanSad) : null
}

function detectCryCues(
  st: SpeechTables, ct: ControlTables, hasAi: boolean, wordCues: readonly AvatarWordCue[], controls: ControlFn
): ReactionCue[] {
  const words = cuesOfKind(wordCues, 'cry').filter((c) => isCryWordOk(st, ct, c, wordWindow(st, c, 0.25, 0.35)))
    .map((c) => makeCue(c.start, 'cry', 'word', controls, 0.85))
  const aiCues = hasAi ? scanArmedFrames(st.frames.length, 0, 90, (i) => matchCryAiAt(st, controls, i)) : []
  return [...words, ...aiCues]
}

// 4. deadpan: word OR abrupt loud spike / hard cut followed by >= 1.0 s dead silence & still game.
const isDeadpanWordOk = (w: WordWindow): boolean => !w.suppressed && w.stats.count >= 6 && w.stats.meanHap < 0.45 && w.stats.meanAng < 0.55

function meanAiVadIn(aiTrack: AvatarAiSpeechTrack | undefined, lo: number, hi: number): number {
  if (!hasValidAiVad(aiTrack, lo / 100)) return 0
  let sum = 0
  for (let i = lo; i < hi; i += 1) sum += sampleAiValue(aiTrack, aiTrack?.vad, i / 100, 0)
  return sum / max(1, hi - lo)
}

function isQuietAudioSpan(st: SpeechTables, aiTrack: AvatarAiSpeechTrack | undefined, i0: number, len: number): boolean {
  const i1 = i0 + len
  if (i1 > st.frames.length || hasSuppressed(st, max(0, i0 - 15), i1)) return false
  const quietCount = num(st.quietPref, i1) - num(st.quietPref, i0), voicedCount = num(st.voicedPref, i1) - num(st.voicedPref, i0)
  return quietCount >= 0.95 * len && voicedCount <= 0.05 * len && meanAiVadIn(aiTrack, i0, i1) <= 0.05
}

function isDeadSilenceAfter(
  st: SpeechTables, ct: ControlTables, aiTrack: AvatarAiSpeechTrack | undefined, iEnd: number, skipCutPad: number
): boolean {
  if (!isQuietAudioSpan(st, aiTrack, iEnd, 100)) return false
  const t0 = iEnd / 100 + skipCutPad, t1 = iEnd / 100 + 1
  return !rangeHasCut(ct, t0, t1) && rangeMean(ct.sumA, ct.steps, t0, t1) <= 0.15 + 1e-6
}

function findSpikeSilenceStart(st: SpeechTables, ct: ControlTables, aiTrack: AvatarAiSpeechTrack | undefined, i: number): number {
  const lim = min(st.frames.length - 100, i + 35)
  for (let sEnd = i + 1; sEnd <= lim; sEnd += 1) if (isDeadSilenceAfter(st, ct, aiTrack, sEnd, 0)) return sEnd
  return -1
}

const isAbruptSpikeFrame = (f: SpeechTables['frames'][number] | undefined): boolean => Boolean(f && f.energy >= 10 && f.onset >= 0.6)
const isHardCutFrame = (f: MotionTrackInput['frames'][number] | undefined): boolean => Boolean(f && f.cut && f.diff >= 40)

function detectDeadpanSpikeCues(
  st: SpeechTables, ct: ControlTables, aiTrack: AvatarAiSpeechTrack | undefined, controls: ControlFn
): ReactionCue[] {
  const out: ReactionCue[] = []
  for (let i = 0; i + 101 <= st.frames.length; i += 1) {
    if (!isAbruptSpikeFrame(st.frames[i])) continue
    const sEnd = findSpikeSilenceStart(st, ct, aiTrack, i)
    if (sEnd < 0) continue
    out.push(makeCue(sEnd / 100 + 0.25, 'deadpan', 'spike-silence', controls))
    i = sEnd + 100
  }
  return out
}

function scanDeadpanCuts(
  st: SpeechTables, ct: ControlTables, aiTrack: AvatarAiSpeechTrack | undefined, track: MotionTrackInput, controls: ControlFn
): ReactionCue[] {
  const out: ReactionCue[] = []
  let rearmAt = -Infinity
  for (const [m, f] of track.frames.entries()) {
    const tEnd = (m + 1) / track.fps
    if (!isHardCutFrame(f) || tEnd < rearmAt) continue
    if (!isDeadSilenceAfter(st, ct, aiTrack, Math.ceil(tEnd * 100), 0.05)) continue
    out.push(makeCue(tEnd + 0.25, 'deadpan', 'cut-silence', controls))
    rearmAt = tEnd + 1
  }
  return out
}

function detectDeadpanCues(
  st: SpeechTables, ct: ControlTables, options: EmotionSignalOptions, wordCues: readonly AvatarWordCue[], controls: ControlFn
): ReactionCue[] {
  const words = cuesOfKind(wordCues, 'deadpan').filter((c) => isDeadpanWordOk(wordWindow(st, c, 0.25, 0.25)))
    .map((c) => makeCue(c.start, 'deadpan', 'word', controls, 0.82))
  const track = options.motionTrack
  const cuts = track && track.fps > 0 ? scanDeadpanCuts(st, ct, options.aiTrack, track, controls) : []
  return [...words, ...detectDeadpanSpikeCues(st, ct, options.aiTrack, controls), ...cuts]
}

// 5. love: word + warm tone OR sustained gentle AI happy voice in calm gameplay.
const isWarmVoiceStats = (s: VoicedStats): boolean => s.meanHap >= 0.3 || (s.meanAng < 0.2 && s.maxF >= 1.03 && s.maxL < 1.15)

function isLoveWordOk(w: WordWindow): boolean {
  if (w.suppressed || w.stats.count < 6) return false
  if (w.stats.meanAng >= 0.35 || w.stats.meanSad >= 0.35) return false
  return isWarmVoiceStats(w.stats)
}

const hasLoudCheerNear = (st: SpeechTables, cheers: readonly number[], i: number): boolean =>
  cheers.some((c) => c >= i - 15 && c <= i + 100 && (st.frames[c]?.lift ?? 0) >= 0.48)
const isLoveAiWarmStats = (s: VoicedStats): boolean => s.count >= 90 && s.meanHap >= 0.72 && s.meanAng < 0.3 && s.meanSad < 0.3

function isGentleOnset(st: SpeechTables, lo: number, hi: number): boolean {
  const peaks = scanPeakIn(st, lo, hi)
  return peaks.maxOnset < 0.55 && peaks.maxAllL < 1.15
}

function isLoveAiCalmSpan(st: SpeechTables, ct: ControlTables, cheers: readonly number[], i: number): boolean {
  const t = i / 100
  if (hasSuppressed(st, i, i + 100) || rangeHasCut(ct, t, t + 1)) return false
  if (rangeMean(ct.sumA, ct.steps, t, t + 1) > 0.3 + 1e-6) return false
  return isGentleOnset(st, i, i + 100) && !hasLoudCheerNear(st, cheers, i)
}

function matchLoveAiAt(st: SpeechTables, ct: ControlTables, cheers: readonly number[], controls: ControlFn, i: number): ReactionCue | null {
  const s = statsIn(st, i, i + 100)
  if (!isLoveAiWarmStats(s) || !isLoveAiCalmSpan(st, ct, cheers, i)) return null
  return makeCue(i / 100, 'love', 'ai-warm', controls, s.meanHap)
}

function detectLoveCues(
  st: SpeechTables, ct: ControlTables, detected: DetectedEvents, hasAi: boolean, wordCues: readonly AvatarWordCue[], controls: ControlFn
): ReactionCue[] {
  const words = cuesOfKind(wordCues, 'love').filter((c) => isLoveWordOk(wordWindow(st, c, 0.25, 0.25)))
    .map((c) => makeCue(c.start, 'love', 'word', controls, 0.85))
  const aiCues = hasAi ? scanArmedFrames(st.frames.length, 0, 100, (i) => matchLoveAiAt(st, ct, detected.cheers, controls, i)) : []
  return [...words, ...aiCues]
}

// 6. scheme: word + controlled mischievous tone (not angry, not screaming).
const isSchemeWordOk = (w: WordWindow): boolean => !w.suppressed && w.stats.count >= 6 && w.stats.meanAng < 0.5 && w.maxAllL < 1.05

function detectSchemeCues(st: SpeechTables, wordCues: readonly AvatarWordCue[], controls: ControlFn): ReactionCue[] {
  return cuesOfKind(wordCues, 'scheme').filter((c) => isSchemeWordOk(wordWindow(st, c, 0.25, 0.25)))
    .map((c) => makeCue(c.start, 'scheme', 'word', controls, 0.82))
}

// 7. dizzy: blinding bright flash (diff >= 85) OR violent multi-spin camera whip (>= 3 reversals in 0.95 s).
const isCalmMotionFrame = (f: MotionTrackInput['frames'][number], scale: number): boolean =>
  !f.cut && f.diff < AVATAR_FLASH_DIFF && f.action < 0.25 && Math.abs(f.dx * scale) < 0.25
const isBlindingFlash = (f: MotionTrackInput['frames'][number], calm: number, needCalm: number): boolean =>
  f.diff >= 85 && (!f.cut || calm >= needCalm)

function scanDizzyFlashes(track: MotionTrackInput, controls: ControlFn): ReactionCue[] {
  const { fps, frames } = track
  const scale = fps / 25, needCalm = Math.ceil(0.4 * fps), out: ReactionCue[] = []
  let calm = 0, rearmAt = -Infinity
  for (const [i, f] of frames.entries()) {
    const t = i / fps
    if (t >= rearmAt && isBlindingFlash(f, calm, needCalm)) {
      out.push(makeCue(t, 'dizzy', 'flash', controls, 0.9))
      rearmAt = t + 1.2
    }
    calm = isCalmMotionFrame(f, scale) ? calm + 1 : 0
  }
  return out
}

function whipUnitDir(f: MotionTrackInput['frames'][number], fps: number, width: number): [number, number] | null {
  if (f.cut || f.diff >= AVATAR_FLASH_DIFF || f.confidence < 0.75) return null
  const mag = Math.hypot(f.dx, f.dy)
  return (mag * fps) / width >= 1.1 ? [f.dx / mag, f.dy / mag] : null
}

function sameWhipDir(cur: WhipAccum, ux: number, uy: number): boolean {
  const m = Math.hypot(cur.sx, cur.sy) || 1
  return (ux * cur.sx + uy * cur.sy) / m >= 0.4
}

function pushWhipRun(runs: WhipRun[], cur: WhipAccum | null, minDur: number): null {
  if (cur && cur.end - cur.start >= minDur) {
    const m = Math.hypot(cur.sx, cur.sy) || 1
    runs.push({ start: cur.start, end: cur.end, ux: cur.sx / m, uy: cur.sy / m })
  }
  return null
}

function stepWhipRun(runs: WhipRun[], cur: WhipAccum | null, dir: [number, number] | null, t0: number, t1: number, minDur: number): WhipAccum | null {
  if (!dir) return pushWhipRun(runs, cur, minDur)
  if (cur && sameWhipDir(cur, dir[0], dir[1])) {
    cur.end = t1; cur.sx += dir[0]; cur.sy += dir[1]
    return cur
  }
  pushWhipRun(runs, cur, minDur)
  return { start: t0, end: t1, sx: dir[0], sy: dir[1] }
}

function extractWhipRuns(track: MotionTrackInput): WhipRun[] {
  const { fps, frames } = track
  const width = max(1, track.width ?? 96), minDur = min(0.08, 1 / fps) - 1e-6, runs: WhipRun[] = []
  let cur: WhipAccum | null = null
  for (const [i, f] of frames.entries()) cur = stepWhipRun(runs, cur, whipUnitDir(f, fps, width), i / fps, (i + 1) / fps, minDur)
  pushWhipRun(runs, cur, minDur)
  return runs
}

function hasCutBetweenFrames(track: MotionTrackInput, t0: number, t1: number): boolean {
  const i0 = max(0, Math.floor(t0 * track.fps)), i1 = min(track.frames.length, Math.ceil(t1 * track.fps))
  return track.frames.slice(i0, i1).some((f) => f.cut || f.diff >= AVATAR_FLASH_DIFF)
}

function isValidWhipPair(track: MotionTrackInput, a: WhipRun | undefined, b: WhipRun | undefined): b is WhipRun {
  if (!a || !b || b.start - a.end > 0.14 + 1e-6) return false
  return a.ux * b.ux + a.uy * b.uy <= -0.4 && !hasCutBetweenFrames(track, a.end, b.start)
}

function collectWhipReversals(track: MotionTrackInput): { start: number; time: number }[] {
  const runs = extractWhipRuns(track), out: { start: number; time: number }[] = []
  for (let i = 1; i < runs.length; i += 1) {
    const a = runs[i - 1], b = runs[i]
    if (a && isValidWhipPair(track, a, b)) out.push({ start: a.start, time: b.start })
  }
  return out
}

function isValidWhipTriple(track: MotionTrackInput, first: { start: number; time: number }, third: { start: number; time: number }, rearmAt: number): boolean {
  if (first.start < rearmAt || third.time - first.time > 0.95 + 1e-6) return false
  return !hasCutBetweenFrames(track, first.start, third.time)
}

function scanDizzyWhips(track: MotionTrackInput, controls: ControlFn): ReactionCue[] {
  const revs = collectWhipReversals(track), out: ReactionCue[] = []
  let rearmAt = -Infinity
  for (let m = 0; m + 2 < revs.length; m += 1) {
    const first = revs[m], third = revs[m + 2]
    if (first && third && isValidWhipTriple(track, first, third, rearmAt)) {
      out.push(makeCue(first.start, 'dizzy', 'whip', controls, 0.88))
      rearmAt = third.time + 1
    }
  }
  return out
}

function detectDizzyCues(track: MotionTrackInput | undefined, controls: ControlFn): ReactionCue[] {
  if (!track || track.fps <= 0 || track.frames.length === 0) return []
  return [...scanDizzyFlashes(track, controls), ...scanDizzyWhips(track, controls)]
}

// 8. sleepy: prolonged >= 12.0 s calm silence & still gameplay lull (fires at lull.start + 9.5 s).
function splitOneSpan(s: TimeSpan, b: TimeSpan): TimeSpan[] {
  if (b.end <= s.start || b.start >= s.end) return [s]
  const parts: TimeSpan[] = []
  if (b.start > s.start) parts.push({ start: s.start, end: b.start })
  if (b.end < s.end) parts.push({ start: b.end, end: s.end })
  return parts
}

function trimLullsAgainstBlocked(lulls: readonly TimeSpan[], blocked: readonly TimeSpan[]): TimeSpan[] {
  let out = [...lulls]
  for (const b of blocked) out = out.flatMap((s) => splitOneSpan(s, b))
  return out
}

function isCleanSleepySpan(st: SpeechTables, ct: ControlTables, t0: number, t1: number): boolean {
  const lo = max(0, Math.floor(t0 * 100)), hi = min(st.frames.length, Math.ceil(t1 * 100))
  if (hasSuppressed(st, lo, hi) || rangeHasCut(ct, t0, t1)) return false
  return rangeMean(ct.sumA, ct.steps, t0, t1) <= 0.2 + 1e-6
}

function collectLullSleepy(st: SpeechTables, ct: ControlTables, lull: TimeSpan, controls: ControlFn, out: ReactionCue[]): void {
  if (lull.end - lull.start < 12 - 1e-6) return
  for (let t = lull.start + 9.5; t + 2.5 <= lull.end + 1e-6; t += 34) {
    if (isCleanSleepySpan(st, ct, lull.start, min(lull.end, t + 2.6))) out.push(makeCue(t, 'sleepy', 'lull', controls, 0.72))
  }
}

function detectSleepyCues(
  st: SpeechTables, ct: ControlTables, evidence: ReactionEvidence, options: EmotionSignalOptions, controls: ControlFn
): ReactionCue[] {
  const swearHolds = (options.swearSpans ?? []).map((s) => ({ start: s.start, end: s.end + 0.97 }))
  const cleanLulls = trimLullsAgainstBlocked(evidence.lulls, mergeSpans([...aiVoiceSpans(options.aiTrack), ...swearHolds], 0))
  const out: ReactionCue[] = []
  for (const lull of cleanLulls) collectLullSleepy(st, ct, lull, controls, out)
  return out
}

function isSupersededFlashStartle(cue: ReactionCue, dizzyFlashes: readonly ReactionCue[]): boolean {
  if (cue.kind !== 'startle' || cue.source !== 'flash') return false
  return dizzyFlashes.some((d) => Math.abs(d.time - cue.time) < 0.1)
}
export function mergeComedyAndEmotionCues(comedyCues: readonly ReactionCue[], emotionCues: readonly ReactionCue[]): ReactionCue[] {
  const dizzyFlashes = emotionCues.filter((c) => c.kind === 'dizzy' && c.source === 'flash')
  const keptComedy = dizzyFlashes.length === 0 ? comedyCues : comedyCues.filter((c) => !isSupersededFlashStartle(c, dizzyFlashes))
  return [...keptComedy, ...emotionCues].sort((a, b) => a.time - b.time)
}
export function collectExtendedEmotionCues(
  analysis: SpeechAnalysis, detected: DetectedEvents, evidence: ReactionEvidence,
  controls: GameController | ControlFn = () => ({}), options: EmotionSignalOptions = {}
): ReactionCue[] {
  const st = buildSpeechTables(analysis, options.aiTrack)
  const ct = buildControlTables(st.frames.length / 100, controls, options.motionTrack)
  const wordCues = mergeWordCueSources(options)
  const hasAi = Boolean(options.aiTrack)
  const hasTrack = Boolean(options.motionTrack && options.motionTrack.fps > 0)
  return [
    ...detectSmugCues(st, ct, wordCues, controls),
    ...detectPanicCues(st, ct, detected, wordCues, controls, hasTrack),
    ...detectCryCues(st, ct, hasAi, wordCues, controls),
    ...detectDeadpanCues(st, ct, options, wordCues, controls),
    ...detectLoveCues(st, ct, detected, hasAi, wordCues, controls),
    ...detectSchemeCues(st, wordCues, controls),
    ...detectDizzyCues(options.motionTrack, controls),
    ...detectSleepyCues(st, ct, evidence, options, controls)
  ].sort((a, b) => a.time - b.time)
}
