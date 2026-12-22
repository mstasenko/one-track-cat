import { elem, bell, num, smooth, max, min } from './mesh'
import type { GameControlPose } from './types'
import type { TurnEvent } from './direction'

export interface SpeechFrame {
  time: number
  energy: number
  f0: number
  bands: [number, number, number, number, number, number]
  level: number
  onset: number
  accent: number
  seal: boolean
  round: number
  spread: number
  open: number
  speech: number
  tone: number
  jaw: number
  bright: number
  focus: number
  power: number
  rate: number
  lift: number
}

export interface SpeechAnalysis {
  frames: SpeechFrame[]
  median: number
  high: number
  floor: number
  ref: number
}

export const emptyFrame: SpeechFrame = {
  time: 0, energy: 0, f0: 0, bands: [0, 0, 0, 0, 0, 0],
  level: 0, onset: 0, accent: 0, seal: true, round: 0, spread: 0, open: 0,
  speech: 0, tone: 0, jaw: 0, bright: 0, focus: 0, power: 0, rate: 0, lift: 0
}

export interface DetectedEvents {
  beats: number[]
  rests: { start: number; end: number }[]
  cheers: number[]
  blinks: number[]
  spikes: number[]
  accents: number[]
  anchors: { start: number; end: number }[]
}

function scoreVoiceFrames(
  f: SpeechFrame[],
  at: (i: number) => SpeechFrame,
  median: number,
  high: number
): { beats: number[]; rests: { start: number; end: number }[] } {
  let lastBeat = -30
  let quiet = 0
  const beats: number[] = []
  const rests: { start: number; end: number }[] = []
  for (let i = 0; i < f.length; i += 1) {
    const v = at(i)
    const [low, bass, mid, , front, hiss] = v.bands
    const voice = v.level * (1 - 0.94 * smooth(0.4, 0.85, low) - 0.68 * hiss)
    v.speech = smooth(0.066, 0.245, voice)
    v.tone = v.f0 > median * 0.71 && v.level > 0.10 ? v.accent : 0
    if (voice < 0.065) quiet += 1
    else if (v.speech > 0.36) {
      if (quiet >= 9) rests.push({ start: i - quiet, end: i })
      quiet = 0
    }
    v.jaw = v.open * (0.18 + 0.82 * smooth(0.038, 0.22, voice)) * (1 - 0.52 * smooth(0.46, 0.72, low))
    v.round = max(v.round, v.speech * smooth(0.46, 0.75, low + bass - 1.8 * front - 0.38 * mid - 2 * hiss) * 0.72)
    if (v.seal || voice < 0.048) v.jaw = 0
    const strong = v.level > 0.24 && v.speech > 0.4
    if (strong && v.onset > 0.22 && i - lastBeat >= 10) {
      beats.push(i)
      lastBeat = i
    }
    v.bright = strong ? smooth(median, high, v.f0) * min(1, v.level * 1.32) : 0
    v.focus = strong && v.f0 > 0 && v.f0 < median * 0.99 ? 1 : 0
    v.power = min(1, voice)
  }
  return { beats, rests }
}

function hasNearby(mask: Uint8Array, pos: number, radius: number): boolean {
  const lo = max(0, pos - radius)
  const hi = min(mask.length - 1, pos + radius)
  for (let j = lo; j <= hi; j += 1) {
    if (mask[j]) return true
  }
  return false
}

function markMask(mask: Uint8Array, pos: number): void {
  if (pos >= 0 && pos < mask.length) mask[pos] = 1
}

export function maxBell(centers: readonly number[], target: number, widthNeg: number, widthPos = widthNeg): number {
  const len = centers.length
  if (len === 0) return 0
  let lo = 0
  let hi = len
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if ((centers[mid] ?? 0) < target) lo = mid + 1
    else hi = mid
  }
  let best = 0
  if (lo > 0) best = max(best, bell((target - (centers[lo - 1] ?? 0)) / widthPos))
  if (lo < len) best = max(best, bell((target - (centers[lo] ?? 0)) / widthNeg))
  return best
}

function selectBlinks(
  length: number,
  rests: readonly { start: number; end: number }[],
  beats: readonly number[],
  cheerMask: Uint8Array
): number[] {
  const blinkMask = new Uint8Array(cheerMask.length)
  const blinks = rests.filter((r) => r.end - r.start > 24).map((r) => r.start + 9)
  for (const b of blinks) markMask(blinkMask, b)
  for (const b of beats) {
    if (!hasNearby(blinkMask, b, 210) && !hasNearby(cheerMask, b, 50)) {
      blinks.push(b + 4)
      markMask(blinkMask, b + 4)
    }
  }
  for (let t = 180; t < length; t += 340) {
    if (!hasNearby(blinkMask, t, 150)) {
      blinks.push(t)
      markMask(blinkMask, t)
    }
  }
  return blinks
}

export function detectEvents(f: SpeechFrame[], median: number, high: number): DetectedEvents {
  const at = (i: number): SpeechFrame => elem(f, max(0, min(f.length - 1, i)), emptyFrame)
  const mean = (i: number, r: number, k: 'bright' | 'power'): number => {
    let x = 0
    for (let j = i - r; j <= i + r; j += 1) x += at(j)[k]
    return x / (2 * r + 1)
  }
  const { beats, rests } = scoreVoiceFrames(f, at, median, high)
  const peaks: number[] = []
  let beatLo = 0
  let beatHi = 0
  let restIdx = 0
  for (let i = 8; i < f.length - 8; i += 1) {
    while (beatLo < beats.length && (beats[beatLo] ?? 0) <= i - 45) beatLo += 1
    while (beatHi < beats.length && (beats[beatHi] ?? 0) < i + 45) beatHi += 1
    while (restIdx < rests.length && (rests[restIdx]?.end ?? 0) + 37 <= i) restIdx += 1
    const v = at(i)
    v.rate = (beatHi - beatLo) / 9
    v.lift = mean(i, 12, 'bright') * (0.68 + 0.44 * mean(i, 12, 'power')) * (1 - 0.22 * v.rate)
    let afterRest = false
    for (let r = restIdx; r < rests.length; r += 1) {
      const end = rests[r]?.end ?? 0
      if (end >= i) break
      if (i < end + 37) { afterRest = true; break }
    }
    v.lift *= 1 + 0.32 * Number(afterRest)
    if (v.lift > 0.19) peaks.push(i)
  }
  const cheerMask = new Uint8Array(f.length + 16)
  const cheers: number[] = []
  const sortedPeaks = peaks.sort((a, b) => at(b).lift - at(a).lift)
  const topLift = sortedPeaks.length > 0 ? at(num(sortedPeaks, 0)).lift : 0
  for (const i of sortedPeaks) {
    if (!hasNearby(cheerMask, i, 86) && at(i).lift > 0.66 * topLift) {
      cheers.push(i)
      markMask(cheerMask, i)
    }
  }
  const blinks = selectBlinks(f.length, rests, beats, cheerMask)
  const anchors = rests.filter((r) => r.end - r.start >= 13)
  const spikeMask = new Uint8Array(cheerMask)
  const spikes = [...cheers]
  for (const i of beats) {
    if (at(i).onset > 0.77 && at(i).level > 0.87 && at(i).tone > 0.35 && !hasNearby(spikeMask, i, 55)) {
      spikes.push(i)
      markMask(spikeMask, i)
    }
  }
  const accents = beats.filter((b, j) => j === 0 || b - num(beats, j - 1) > 18 || at(b).onset > 0.7)
  return { beats, rests, cheers, blinks, spikes, accents, anchors }
}

export function collectExclamationTurns(
  f: SpeechFrame[],
  cheers: readonly number[],
  rests: readonly { start: number; end: number }[],
  controls: (t: number) => Partial<GameControlPose>
): TurnEvent[] {
  const events: TurnEvent[] = []
  for (const i of cheers) {
    const frame = elem(f, i, emptyFrame)
    if (frame.lift < 0.82 || !rests.some((r) => r.end - r.start >= 20 && i >= r.end && i - r.end <= 32)) continue
    const burst = f.slice(max(0, i - 12), i + 13)
    if (!burst.some((v) => v.level > 1.3 && v.energy > 18 && v.onset > 0.82 && v.tone > 0.65)) continue
    if (burst.filter((v) => v.tone > 0.65 && v.power > 0.45).length < 15) continue
    const time = i / 100
    const mouseX = controls(time).mouseX ?? 0
    events.push({ time, kind: 'exclamation', yaw: 58 * Math.sign(mouseX !== 0 ? mouseX : 1) })
  }
  return events
}
