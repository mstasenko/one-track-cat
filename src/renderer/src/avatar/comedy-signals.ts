import { AVATAR_FLASH_DIFF } from '@shared/avatar-types'
import type { AvatarAiSpeechTrack } from '@shared/types'
import type { ReactionCue } from './direction'
import type { GameController, MotionTrackInput } from './gaming'
import { max, min, num, sqrt } from './mesh'
import type { ReactionEvidence, TimeSpan } from './reactions'
import type { DetectedEvents, SpeechAnalysis, SpeechFrame } from './speech-events'
import type { GameControlPose } from './types'

export interface ComedySignalOptions {
  aiTrack?: AvatarAiSpeechTrack
  motionTrack?: MotionTrackInput
  swearSpans?: readonly TimeSpan[]
}

const CONTROL_HZ = 25
const REARM_FRAMES = 75
const REARM_STEPS_25 = 19

function medianOf(values: number[]): number {
  if (values.length === 0) return 0
  values.sort((a, b) => a - b)
  return values[values.length >> 1] ?? 0
}

export function sampleAiValue(
  track: AvatarAiSpeechTrack | undefined, curve: readonly number[] | undefined, t: number, fallback: number
): number {
  if (!track || !curve || curve.length === 0 || track.frameRate <= 0) return fallback
  const idx = Math.round(t * track.frameRate)
  if (idx < 0 || idx >= curve.length) return fallback
  const v = curve[idx]
  return v !== undefined && Number.isFinite(v) ? v : fallback
}

export function hasValidAiVad(track: AvatarAiSpeechTrack | undefined, t: number): boolean {
  if (!track || track.vad.length === 0 || track.frameRate <= 0) return false
  const idx = Math.round(t * track.frameRate)
  return idx >= 0 && idx < track.vad.length && Number.isFinite(track.vad[idx])
}

export function isReliableVoiced(frame: SpeechFrame, aiTrack?: AvatarAiSpeechTrack): boolean {
  if (!Number.isFinite(frame.energy) || frame.energy < 0.85 || frame.speech < 0.42) return false
  if (frame.bands[5] >= 0.42 || frame.bands[0] >= 0.68) return false
  if (sampleAiValue(aiTrack, aiTrack?.mainVoice, frame.time, 1) < 0.8) return false
  return hasValidAiVad(aiTrack, frame.time)
    ? sampleAiValue(aiTrack, aiTrack?.vad, frame.time, 0) >= 0.5
    : frame.f0 > 0
}

export interface SpeechTables {
  frames: readonly SpeechFrame[]
  median: number
  voiced: Uint8Array
  voicedPref: Int32Array
  loudVoicedPref: Int32Array
  quietPref: Int32Array
  suppPref: Int32Array
  hap: Float64Array
  ang: Float64Array
  sad: Float64Array
}

export function buildSpeechTables(analysis: SpeechAnalysis, aiTrack?: AvatarAiSpeechTrack): SpeechTables {
  const { frames } = analysis
  const n = frames.length
  const voiced = new Uint8Array(n)
  const voicedPref = new Int32Array(n + 1)
  const loudVoicedPref = new Int32Array(n + 1)
  const quietPref = new Int32Array(n + 1)
  const suppPref = new Int32Array(n + 1)
  const hap = new Float64Array(n), ang = new Float64Array(n), sad = new Float64Array(n)
  for (let i = 0; i < n; i += 1) {
    const f = frames[i]
    if (!f) continue
    const supp = sampleAiValue(aiTrack, aiTrack?.mainVoice, f.time, 1) < 0.8 ? 1 : 0
    const v = !supp && isReliableVoiced(f, aiTrack) ? 1 : 0
    const vadQuiet = !hasValidAiVad(aiTrack, f.time) || sampleAiValue(aiTrack, aiTrack?.vad, f.time, 0) < 0.3
    const q = !supp && f.energy < 0.85 && f.speech < 0.36 && vadQuiet ? 1 : 0
    voiced[i] = v
    voicedPref[i + 1] = num(voicedPref, i) + v
    loudVoicedPref[i + 1] = num(loudVoicedPref, i) + (v && f.level >= 1.1 ? 1 : 0)
    quietPref[i + 1] = num(quietPref, i) + q
    suppPref[i + 1] = num(suppPref, i) + supp
    hap[i] = sampleAiValue(aiTrack, aiTrack?.hap, f.time, 0)
    ang[i] = sampleAiValue(aiTrack, aiTrack?.ang, f.time, 0)
    sad[i] = sampleAiValue(aiTrack, aiTrack?.sad, f.time, 0)
  }
  return { frames, median: max(1, analysis.median), voiced, voicedPref, loudVoicedPref, quietPref, suppPref, hap, ang, sad }
}

export interface VoicedStats {
  count: number; maxE: number; maxL: number; maxF: number
  meanL: number; meanHap: number; meanAng: number; meanSad: number
}

export function statsIn(st: SpeechTables, lo: number, hi: number): VoicedStats {
  let count = 0, maxE = 0, maxL = 0, maxF = 0, sumL = 0, sumHap = 0, sumAng = 0, sumSad = 0
  for (let i = lo; i < hi; i += 1) {
    const f = st.frames[i]
    if (!f) continue
    if (f.energy > maxE) maxE = f.energy
    if (!st.voiced[i]) continue
    count += 1
    sumL += f.level
    if (f.level > maxL) maxL = f.level
    const relF = f.f0 > 0 ? f.f0 / st.median : 0
    if (relF > maxF) maxF = relF
    sumHap += num(st.hap, i)
    sumAng += num(st.ang, i)
    sumSad += num(st.sad, i)
  }
  const inv = count > 0 ? 1 / count : 0
  return { count, maxE, maxL, maxF, meanL: sumL * inv, meanHap: sumHap * inv, meanAng: sumAng * inv, meanSad: sumSad * inv }
}

export const isQuietSpan = (st: SpeechTables, a: number, b: number): boolean =>
  b <= st.frames.length && b > a && num(st.quietPref, b) - num(st.quietPref, a) === b - a
export const hasSuppressed = (st: SpeechTables, a: number, b: number): boolean => num(st.suppPref, b) - num(st.suppPref, a) > 0
export const sideAt = (controls: (t: number) => Partial<GameControlPose>, t: number): number => ((controls(t).mouseX ?? 0) < 0 ? -1 : 1)

export interface ControlTables {
  steps: number
  sumA: Float64Array
  sumG: Float64Array
  sumCut: Int32Array
  highFocusRun: Int32Array
  clickTimes: number[]
  reversals: { start: number; confirmTime: number }[]
}

interface FlowRun { start: number; end: number; ux: number; uy: number }

function extractFlowRuns(track: MotionTrackInput): FlowRun[] {
  const { fps, frames } = track
  const scale = fps / CONTROL_HZ
  const runs: FlowRun[] = []
  let cur: { start: number; end: number; sx: number; sy: number } | null = null
  const flush = (): void => {
    if (cur && cur.end - cur.start >= 0.12 - 1e-6) {
      const m = Math.hypot(cur.sx, cur.sy) || 1
      runs.push({ start: cur.start, end: cur.end, ux: cur.sx / m, uy: cur.sy / m })
    }
    cur = null
  }
  for (const [i, f] of frames.entries()) {
    const vx = f.dx * scale, vy = f.dy * scale, mag = Math.hypot(vx, vy)
    if (f.cut || f.diff >= AVATAR_FLASH_DIFF || f.confidence < 0.8 || mag < 0.8) { flush(); continue }
    const ux = vx / mag, uy = vy / mag
    if (cur && (ux * cur.sx + uy * cur.sy) / (Math.hypot(cur.sx, cur.sy) || 1) >= 0.5) {
      cur.end = (i + 1) / fps
      cur.sx += ux
      cur.sy += uy
      continue
    }
    flush()
    cur = { start: i / fps, end: (i + 1) / fps, sx: ux, sy: uy }
  }
  flush()
  return runs
}

function collectDirectionReversals(track?: MotionTrackInput): { start: number; confirmTime: number }[] {
  if (!track || track.fps <= 0 || track.frames.length < 2) return []
  const runs = extractFlowRuns(track)
  const out: { start: number; confirmTime: number }[] = []
  let lastConfirm = -Infinity
  for (let i = 1; i < runs.length; i += 1) {
    const a = runs[i - 1], b = runs[i]
    if (!a || !b || b.start - a.end > 0.16 + 1e-6 || a.ux * b.ux + a.uy * b.uy >= -0.5) continue
    const cutBetween = track.frames.slice(Math.floor(a.end * track.fps), Math.ceil(b.start * track.fps))
      .some((f) => f.cut || f.diff >= AVATAR_FLASH_DIFF)
    if (cutBetween) continue
    const confirmTime = min(b.end, b.start + 0.12)
    if (confirmTime - lastConfirm >= 0.2 - 1e-6) {
      out.push({ start: a.start, confirmTime })
      lastConfirm = confirmTime
    }
  }
  return out
}

function markTrackCuts(track: MotionTrackInput | undefined, steps: number): Uint8Array {
  const trackCuts = new Uint8Array(steps)
  if (!track || track.fps <= 0) return trackCuts
  for (const [i, f] of track.frames.entries()) {
    if (!f.cut && f.diff < AVATAR_FLASH_DIFF) continue
    const k0 = max(0, Math.floor((i / track.fps) * CONTROL_HZ))
    const k1 = min(steps - 1, Math.ceil(((i + 1) / track.fps) * CONTROL_HZ))
    for (let k = k0; k <= k1; k += 1) trackCuts[k] = 1
  }
  return trackCuts
}

export function buildControlTables(
  duration: number, controls: (t: number) => Partial<GameControlPose>, motionTrack?: MotionTrackInput
): ControlTables {
  const trackDur = motionTrack && motionTrack.fps > 0 ? motionTrack.frames.length / motionTrack.fps : 0
  const steps = max(1, Math.ceil(max(duration, trackDur) * CONTROL_HZ) + 1)
  const sumA = new Float64Array(steps + 1), sumG = new Float64Array(steps + 1)
  const sumCut = new Int32Array(steps + 1), highFocusRun = new Int32Array(steps + 1)
  const trackCuts = markTrackCuts(motionTrack, steps)
  const clickTimes: number[] = []
  let prevClick = 0, lastClick = -Infinity, run = 0
  for (let k = 0; k < steps; k += 1) {
    const t = k / CONTROL_HZ
    const g = controls(t)
    const a = g.action ?? 0, focus = g.focus ?? 0, c = g.click ?? 0
    const cut = g.cut || trackCuts[k] ? 1 : 0
    if (c >= 0.6 && prevClick < 0.6 && t - lastClick >= 0.12 - 1e-6 && !cut) {
      clickTimes.push(t)
      lastClick = t
    }
    prevClick = c
    run = focus >= 0.9 - 1e-6 && !cut ? run + 1 : 0
    sumA[k + 1] = num(sumA, k) + a
    sumG[k + 1] = num(sumG, k) + focus
    sumCut[k + 1] = num(sumCut, k) + cut
    highFocusRun[k + 1] = run
  }
  return { steps, sumA, sumG, sumCut, highFocusRun, clickTimes, reversals: collectDirectionReversals(motionTrack) }
}

export function rangeMean(pref: Float64Array, steps: number, t0: number, t1: number): number {
  const a = max(0, min(steps, Math.round(t0 * CONTROL_HZ)))
  const b = max(a + 1, min(steps, Math.round(t1 * CONTROL_HZ)))
  return (num(pref, b) - num(pref, a)) / (b - a)
}

export function rangeHasCut(ct: ControlTables, t0: number, t1: number): boolean {
  const a = max(0, min(ct.steps, Math.floor(t0 * CONTROL_HZ)))
  const b = max(a + 1, min(ct.steps, Math.ceil(t1 * CONTROL_HZ)))
  return num(ct.sumCut, b) - num(ct.sumCut, a) > 0
}

function burstQualifies(st: SpeechTables, center: number): boolean {
  const lo = max(0, center - 3), hi = min(st.frames.length, center + 9)
  let hasV = false, maxL = 0
  for (let i = lo; i < hi; i += 1) {
    if (st.voiced[i]) hasV = true
    const lv = st.frames[i]?.level ?? 0
    if (lv > maxL) maxL = lv
  }
  return hasV && maxL >= 0.55
}

function valleyMinLevel(st: SpeechTables, a: number, b: number): number {
  let lo = Infinity
  for (let i = a + 1; i < b; i += 1) lo = min(lo, st.frames[i]?.level ?? Infinity)
  return lo
}

function detectLaughCues(
  st: SpeechTables, detected: DetectedEvents, controls: (t: number) => Partial<GameControlPose>
): { cues: ReactionCue[]; spans: [number, number][] } {
  const cues: ReactionCue[] = [], spans: [number, number][] = []
  const { beats, cheers } = detected
  let rearmFrame = 0
  for (let m = 0; m + 3 < beats.length; m += 1) {
    const b0 = num(beats, m), b1 = num(beats, m + 1), b2 = num(beats, m + 2), b3 = num(beats, m + 3)
    if (b0 < rearmFrame) continue
    const g1 = (b1 - b0) / 100, g2 = (b2 - b1) / 100, g3 = (b3 - b2) / 100
    if (min(g1, g2, g3) < 0.14 - 1e-6 || max(g1, g2, g3) > 0.31 + 1e-6) continue
    const meanG = (g1 + g2 + g3) / 3
    const cv = sqrt(((g1 - meanG) ** 2 + (g2 - meanG) ** 2 + (g3 - meanG) ** 2) / 3) / meanG
    if (cv > 0.22 || hasSuppressed(st, b0, min(st.frames.length, b3 + 10))) continue
    if (![b0, b1, b2, b3].every((b) => burstQualifies(st, b))) continue
    if (max(valleyMinLevel(st, b0, b1), valleyMinLevel(st, b1, b2), valleyMinLevel(st, b2, b3)) > 0.26) continue
    const s = statsIn(st, b0, min(st.frames.length, b3 + 10))
    if (s.meanAng >= 0.45 && s.meanAng >= s.meanHap) continue
    if (s.meanHap < 0.55 && !cheers.some((c) => c >= b0 - 45 && c <= b3 + 45)) continue
    const t = b0 / 100
    cues.push({
      time: t, kind: 'laugh', side: sideAt(controls, t),
      source: s.meanHap >= 0.55 ? 'laugh-happy' : 'laugh', featured: true, strength: max(0.65, s.meanHap)
    })
    spans.push([max(0, b0 - 20), b3 + 20])
    rearmFrame = b3 + REARM_FRAMES
  }
  return { cues, spans }
}

function detectCheerCues(
  st: SpeechTables, detected: DetectedEvents, laughSpans: readonly [number, number][],
  controls: (t: number) => Partial<GameControlPose>
): ReactionCue[] {
  const cues: ReactionCue[] = []
  for (const cIdx of [...detected.cheers].sort((a, b) => a - b)) {
    if (laughSpans.some(([a, b]) => cIdx >= a && cIdx <= b)) continue
    const frame = st.frames[cIdx]
    if (!frame || frame.lift < 0.48) continue
    const lo = max(0, cIdx - 15), hi = min(st.frames.length, cIdx + 16)
    if (hi - lo < 16 || hasSuppressed(st, lo, hi)) continue
    const s = statsIn(st, lo, hi)
    if (s.count / (hi - lo) < 0.6 || (s.meanAng >= 0.65 && s.meanAng > s.meanHap)) continue
    if (s.maxL < 0.9 && s.meanHap < 0.6) continue
    const t = cIdx / 100
    cues.push({
      time: t, kind: 'cheer', side: sideAt(controls, t),
      source: s.meanHap >= 0.6 && s.meanHap > s.meanAng ? 'cheer-happy' : 'cheer',
      featured: true, strength: max(frame.lift, s.meanHap)
    })
  }
  return cues
}

function detectRageCues(st: SpeechTables, controls: (t: number) => Partial<GameControlPose>): ReactionCue[] {
  const cues: ReactionCue[] = []
  const n = st.frames.length
  let armed = true, falseRun = 0
  for (let i = 0; i + 20 <= n; i += 1) {
    const hi = min(n, i + 32), len = hi - i
    const s = statsIn(st, i, hi)
    const sustained = s.count / len >= 0.65 && s.maxE >= 12 && !hasSuppressed(st, i, hi)
    if (!armed) {
      falseRun = sustained ? 0 : falseRun + 1
      if (falseRun >= REARM_FRAMES) armed = true
      continue
    }
    if (!sustained || (st.frames[i]?.onset ?? 0) < 0.68 || (s.meanHap >= 0.6 && s.meanHap > s.meanAng)) continue
    const dspOk = (num(st.loudVoicedPref, hi) - num(st.loudVoicedPref, i)) / len >= 0.6 && s.maxF >= 1.25
    const aiOk = s.meanAng >= 0.65 && s.meanL >= 0.8
    if (!dspOk && !aiOk) continue
    const t = i / 100
    cues.push({
      time: t, kind: 'rage', side: sideAt(controls, t),
      source: aiOk ? 'ai' : 'dsp', featured: true, strength: aiOk ? s.meanAng : 0.7
    })
    armed = false
    falseRun = 0
  }
  return cues
}

function detectSweatCues(ct: ControlTables, controls: (t: number) => Partial<GameControlPose>): ReactionCue[] {
  const cues: ReactionCue[] = []
  let armed = true, falseRun = 0
  for (let k = 0; k + 40 < ct.steps; k += 1) {
    const t0 = k / CONTROL_HZ, t1 = (k + 40) / CONTROL_HZ
    const noCut = num(ct.sumCut, k + 41) - num(ct.sumCut, k) === 0
    const meanA = (num(ct.sumA, k + 40) - num(ct.sumA, k)) / 40
    const meanG = (num(ct.sumG, k + 40) - num(ct.sumG, k)) / 40
    let qualifies = false, source = 'clicks'
    if (noCut && meanA >= 0.62 - 1e-6 && meanG >= 0.75 - 1e-6) {
      const clicks = ct.clickTimes.filter((t) => t >= t0 - 1e-6 && t <= t1 + 1e-6).length
      let maxFocus = 0
      for (let j = k + 1; j <= k + 40; j += 1) maxFocus = max(maxFocus, min(j - k, num(ct.highFocusRun, j)))
      const revs = ct.reversals.filter((r) => r.start >= t0 - 1e-6 && r.confirmTime <= t1 + 1e-6).length
      qualifies = clicks >= 3 || (maxFocus >= 25 && revs >= 2)
      source = clicks >= 3 ? 'clicks' : 'reversals'
    }
    if (!qualifies) {
      if (!armed && ++falseRun >= REARM_STEPS_25) armed = true
      continue
    }
    if (armed) {
      cues.push({ time: t0, kind: 'sweat', side: sideAt(controls, t0), source, featured: true, strength: meanG })
      armed = false
    }
    falseRun = 0
  }
  return cues
}

function isMotionFrameStill(f: MotionTrackInput['frames'][number], scale: number): boolean {
  return !f.cut && f.diff < AVATAR_FLASH_DIFF && f.action < 0.25 && Math.abs(f.dx * scale) < 0.25
}

function isStillScreenSpan(ct: ControlTables, motionTrack: MotionTrackInput | undefined, t0: number, t1: number): boolean {
  if (rangeHasCut(ct, t0, t1) || rangeMean(ct.sumA, ct.steps, t0, t1) > 0.24) return false
  if (!motionTrack || motionTrack.fps <= 0) return true
  const { fps, frames } = motionTrack
  const i0 = max(0, Math.floor(t0 * fps)), i1 = min(frames.length, Math.ceil(t1 * fps))
  if (i1 - i0 < max(1, Math.floor(0.5 * fps))) return false
  return frames.slice(i0, i1).every((f) => isMotionFrameStill(f, fps / CONTROL_HZ))
}

function promoteExistingCues(
  st: SpeechTables, ct: ControlTables, evidence: ReactionEvidence, motionTrack?: MotionTrackInput
): ReactionCue[] {
  const out: ReactionCue[] = []
  const n = st.frames.length
  for (const cue of evidence.cues) {
    const i = max(0, Math.round(cue.time * 100))
    if (cue.kind === 'startle') {
      const audioOk = cue.source === 'audio' && num(st.voicedPref, min(n, i + 12)) - num(st.voicedPref, i) >= 4
      if (cue.source === 'flash' || audioOk) out.push({ ...cue, featured: true })
    } else if (cue.kind === 'question') {
      const pitchOk = cue.source === 'pitch' && isQuietSpan(st, i, i + 32)
      const focusCalm = cue.source === 'focus' &&
        evidence.lulls.some((l) => l.start <= cue.time + 0.05 && l.end >= cue.time + 0.65) &&
        isStillScreenSpan(ct, motionTrack, cue.time, cue.time + 0.65)
      if (pitchOk || focusCalm) out.push({ ...cue, featured: true })
    }
  }
  return out
}

function detectDefeatCues(
  st: SpeechTables, ct: ControlTables, hasAi: boolean, controls: (t: number) => Partial<GameControlPose>
): ReactionCue[] {
  const cues: ReactionCue[] = []
  const n = st.frames.length
  let armed = true, falseRun = 0
  for (let i = 60; i + 70 <= n; i += 1) {
    const t = i / 100
    let crashOk = false
    if (i >= 120 && i + 180 <= n && isQuietSpan(st, i, i + 180) && !rangeHasCut(ct, t - 1.2, t + 1.8)) {
      let loudV = 0
      for (let j = i - 120; j < i; j += 1) if (st.voiced[j] && (st.frames[j]?.level ?? 0) >= 0.6) loudV += 1
      crashOk = loudV >= 30 && rangeMean(ct.sumA, ct.steps, t - 1.2, t) >= 0.58 - 1e-6 &&
        rangeMean(ct.sumA, ct.steps, t, t + 1.8) <= 0.18 + 1e-6
    }
    const sadOk = hasAi && isQuietSpan(st, i, i + 70) && !hasSuppressed(st, i - 60, i) &&
      !rangeHasCut(ct, t - 0.6, t + 0.7) && statsIn(st, i - 60, i).count / 60 >= 0.65 &&
      statsIn(st, i - 60, i).meanSad >= 0.68
    if (!crashOk && !sadOk) {
      if (!armed && ++falseRun >= REARM_FRAMES) armed = true
      continue
    }
    if (armed) {
      cues.push({ time: t, kind: 'defeat', side: sideAt(controls, t), source: sadOk ? 'sad' : 'crash', featured: true })
      armed = false
    }
    falseRun = 0
  }
  return cues
}

function voicedLevelsIn(st: SpeechTables, lo: number, hi: number): { levels: number[]; maxOnset: number } {
  const levels: number[] = []
  let maxOnset = 0
  for (let i = lo; i < hi; i += 1) {
    const f = st.frames[i]
    if (!f) continue
    if (f.onset > maxOnset) maxOnset = f.onset
    if (st.voiced[i]) levels.push(f.level)
  }
  return { levels, maxOnset }
}

function detectSneakCues(
  st: SpeechTables, ct: ControlTables, controls: (t: number) => Partial<GameControlPose>
): ReactionCue[] {
  const cues: ReactionCue[] = []
  const n = st.frames.length
  let armed = true, falseRun = 0
  for (let i = 60; i + 110 <= n; i += 1) {
    const t = i / 100
    let qualifies = false
    if (!hasSuppressed(st, i, i + 110) && (num(st.voicedPref, i + 110) - num(st.voicedPref, i)) / 110 >= 0.65 &&
        rangeMean(ct.sumA, ct.steps, t, t + 1.1) <= 0.2 + 1e-6) {
      const cur = voicedLevelsIn(st, i, i + 110)
      const curMed = medianOf(cur.levels)
      if (cur.maxOnset < 0.48 && curMed >= 0.16 && curMed <= 0.32) {
        const prev = voicedLevelsIn(st, max(0, i - 500), i).levels
        qualifies = prev.length >= 25 && medianOf(prev) >= 0.48
      }
    }
    if (!qualifies) {
      if (!armed && ++falseRun >= REARM_FRAMES) armed = true
      continue
    }
    if (armed) {
      cues.push({ time: t, kind: 'sneak', side: sideAt(controls, t), source: 'whisper', featured: true })
      armed = false
    }
    falseRun = 0
  }
  return cues
}

export function collectComedyCues(
  analysis: SpeechAnalysis,
  detected: DetectedEvents,
  evidence: ReactionEvidence,
  controls: GameController | ((t: number) => Partial<GameControlPose>) = () => ({}),
  options: ComedySignalOptions = {}
): ReactionCue[] {
  const st = buildSpeechTables(analysis, options.aiTrack)
  const ct = buildControlTables(st.frames.length / 100, controls, options.motionTrack)
  const { cues: laughs, spans: laughSpans } = detectLaughCues(st, detected, controls)
  const cheers = detectCheerCues(st, detected, laughSpans, controls)
  const rages = detectRageCues(st, controls)
  const sweats = detectSweatCues(ct, controls)
  const promoted = promoteExistingCues(st, ct, evidence, options.motionTrack)
  const defeats = detectDefeatCues(st, ct, Boolean(options.aiTrack), controls)
  const sneaks = detectSneakCues(st, ct, controls)
  return [...rages, ...promoted, ...cheers, ...laughs, ...defeats, ...sweats, ...sneaks]
    .sort((a, b) => a.time - b.time)
}
