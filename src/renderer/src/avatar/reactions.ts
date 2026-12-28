import type { AvatarAiSpeechTrack } from '@shared/types'
import { max, min } from './mesh'
import type { ReactionCue, ReactionKind, ScheduledReaction, TurnEvent } from './direction'
import type { GameController } from './gaming'
import type { GameControlPose } from './types'

export interface ReactionSpeechFrame {
  time: number
  energy: number
  f0: number
  level: number
  onset: number
  speech: number
  jaw: number
  round: number
  spread: number
}

export interface TimeSpan {
  start: number
  end: number
}

const quantile = (a: readonly number[], q: number): number =>
  a.slice().sort((x, y) => x - y)[Math.floor(q * a.length)] ?? 0

export function mergeSpans(rawSpans: readonly TimeSpan[] | undefined = [], gap = 0.6): TimeSpan[] {
  const spans: TimeSpan[] = []
  const valid = rawSpans.filter(
    (s) => Number.isFinite(s.start) && Number.isFinite(s.end) && s.start >= 0 && s.end > s.start
  )
  for (const { start, end } of [...valid].sort((a, b) => a.start - b.start)) {
    const last = spans[spans.length - 1]
    if (last && start <= last.end + gap) last.end = max(last.end, end)
    else spans.push({ start, end })
  }
  return spans
}

// Median F0 in three voiced windows rejects single-frame and octave jumps.
function rising(f: readonly ReactionSpeechFrame[], start: number, end: number): boolean {
  const n = min(46, end - start)
  const width = Math.floor(n / 4)
  if (n < 30 || width <= 0) return false
  const starts = [end - n, end - Math.floor(0.62 * n), end - width]
  const pitches = starts.map((i) => {
    const voiced = f.slice(i, i + width).filter((v) => v.f0 > 0 && v.energy > 1.3 && v.level > 0.09)
    return voiced.length >= 0.6 * width ? quantile(voiced.map((v) => v.f0), 0.5) : 0
  })
  const [a = 0, b = 0, c = 0] = pitches
  return a > 0 && b > a * 1.035 && c > b * 1.045 && c > a * 1.15 && c < a * 1.84
}

export interface ReactionEvidence {
  lulls: TimeSpan[]
  cues: ReactionCue[]
}

function isQuietFrame(v: ReactionSpeechFrame, g: Partial<GameControlPose>): boolean {
  const quietAudio = v.energy < (v.f0 ? 0.2 : 0.85) && !v.speech && !v.jaw && !v.round && !v.spread
  const quietGame = (g.action ?? 0) <= 0.24 && (g.focus ?? 0) <= 0.25 && (g.click ?? 0) <= 0.18 && !g.cut
  return quietAudio && quietGame
}

function collectLulls(
  f: readonly ReactionSpeechFrame[],
  controls: (t: number) => Partial<GameControlPose>,
  duration: number
): TimeSpan[] {
  const lulls: TimeSpan[] = []
  let quiet = 0
  for (let i = 0; i < f.length; i += 1) {
    const v = f[i]
    if (!v) continue
    if (!isQuietFrame(v, controls(v.time))) {
      if (i - quiet >= 20) lulls.push({ start: quiet / 100, end: i / 100 })
      quiet = i + 1
    }
  }
  if (f.length - quiet >= 20) lulls.push({ start: quiet / 100, end: duration })
  return lulls
}

function collectAudioCues(
  f: readonly ReactionSpeechFrame[],
  controls: (t: number) => Partial<GameControlPose>,
  calm: (a: number, b: number) => boolean
): ReactionCue[] {
  const cues: ReactionCue[] = []
  for (let i = 0; i < f.length;) {
    const frame = f[i]
    if (!frame || !(frame.energy >= 0.85)) { i += 1; continue }
    const start = i
    const time = i / 100
    const mx = controls(time).mouseX ?? 0
    const side = Math.sign(mx !== 0 ? mx : 1)
    while (i < f.length && (f[i]?.energy ?? 0) >= 0.85) i += 1
    if (calm(time - 0.42, time - 0.05)) {
      const burst = f.slice(start, min(start + 7, i))
      if (burst.some((v) => v.energy >= 28 && v.onset > 0.68)) {
        cues.push({ time, kind: 'startle', source: 'audio' })
      } else if (
        i - start <= 14 &&
        burst.some((v) => v.energy >= 1.4) &&
        f.slice(start, i).every((v) => v.energy <= 15) &&
        calm(i / 100 + 0.03, i / 100 + 0.26)
      ) {
        cues.push({ time, kind: 'radar', side, source: 'blip' })
      }
    }
    if (rising(f, start, i) && i + 18 <= f.length && f.slice(i, i + 18).every((v) => v.energy < 0.85)) {
      cues.push({ time: i / 100, kind: 'question', side, source: 'pitch' })
    }
  }
  return cues
}

// Scan once, including initial and trailing silence. Require low energy and neutral lips for yawns.
export function collectReactionEvidence(
  f: readonly ReactionSpeechFrame[],
  controls: GameController | ((t: number) => Partial<GameControlPose>),
  duration: number
): ReactionEvidence {
  const lulls = collectLulls(f, controls, duration)
  const calm = (a: number, b: number): boolean => lulls.some((r) => r.start <= a && r.end >= b)
  const screenCues = ('reactions' in controls ? controls.reactions : []).filter((event) => {
    if (event.source === 'focus') return calm(event.time + 0.3, event.time + 0.7)
    if (event.kind === 'startle') return calm(event.time - 0.42, event.time - 0.05)
    return true
  })
  const cues = [...screenCues, ...collectAudioCues(f, controls, calm)].sort((a, b) => a.time - b.time)
  return { lulls, cues }
}

/** Extract speech activity spans from an AI VAD track so yawns/blips never collide with quiet AI-detected words. */
export function aiVoiceSpans(aiTrack: AvatarAiSpeechTrack | undefined): TimeSpan[] {
  if (!aiTrack || aiTrack.vad.length === 0 || aiTrack.frameRate <= 0) return []
  const spans: TimeSpan[] = []
  let activeStart = -1
  for (let i = 0; i < aiTrack.vad.length; i += 1) {
    // Suppressed dialogue must not become an apparent silence that opens the jaw in a yawn.
    const voiced = (aiTrack.vad[i] ?? 0) >= 0.3 || (aiTrack.mainVoice?.[i] ?? 1) < 1
    if (voiced && activeStart < 0) activeStart = i
    else if (!voiced && activeStart >= 0) {
      spans.push({ start: activeStart / aiTrack.frameRate, end: i / aiTrack.frameRate })
      activeStart = -1
    }
  }
  if (activeStart >= 0) spans.push({ start: activeStart / aiTrack.frameRate, end: aiTrack.vad.length / aiTrack.frameRate })
  return mergeSpans(spans, 0)
}

// Seconds to peak, total duration, minimum interval between onsets.
const timing: Record<ReactionKind, readonly [number, number, number]> = {
  rage: [0.14, 1.1, 18],
  sweat: [0.3, 1.8, 22],
  startle: [0.1, 0.79, 8],
  question: [0.39, 1.14, 4],
  cheer: [0.18, 1.28, 14],
  laugh: [0.18, 1.28, 14],
  defeat: [0.75, 2.2, 25],
  sneak: [0.4, 1.65, 20],
  smug: [0.25, 1.55, 18],
  panic: [0.16, 1.45, 16],
  cry: [0.35, 2, 22],
  deadpan: [0.22, 1.75, 18],
  love: [0.28, 1.65, 20],
  scheme: [0.35, 1.75, 22],
  dizzy: [0.25, 1.65, 20],
  sleepy: [0.65, 2.6, 32],
  sixSeven: [0.2, 1.85, 16],
  cinema: [0.24, 1.9, 18],
  sus: [0.24, 1.75, 16],
  cook: [0.22, 1.7, 16],
  aura: [0.26, 1.8, 18],
  skull: [0.18, 1.65, 16],
  sarcasm: [0.26, 1.75, 18],
  thinking: [0.3, 1.8, 18],
  salty: [0.25, 1.7, 18],
  nervous: [0.22, 1.55, 16],
  disgust: [0.2, 1.55, 18],
  mindblown: [0.16, 1.65, 18],
  vibing: [0.35, 2.2, 22],
  radar: [0.08, 0.42, 2],
  slowBlink: [0.33, 0.78, 10],
  yawn: [1.5, 3, 50]
}

export const FEATURED_PRIORITY: readonly ReactionKind[] = [
  'sixSeven', 'cinema', 'skull', 'sus', 'cook', 'aura',
  'rage', 'panic', 'mindblown', 'startle', 'dizzy', 'cheer', 'laugh',
  'cry', 'smug', 'love', 'sarcasm', 'deadpan', 'disgust', 'salty',
  'scheme', 'nervous', 'thinking', 'defeat', 'sweat', 'question',
  'vibing', 'sneak', 'sleepy'
]

export interface ReactionScheduleOptions {
  comedyCues?: readonly ReactionCue[]
  excludedSpans?: readonly TimeSpan[]
}

const cooldownOf = (cue: ReactionCue): number =>
  cue.featured && cue.kind === 'question' ? 10 : timing[cue.kind][2]

function effectiveFeaturedRank(cue: ReactionCue, hasHappyCelebration: boolean): number {
  if (hasHappyCelebration && cue.kind === 'rage' && cue.source === 'dsp') {
    return FEATURED_PRIORITY.indexOf('laugh') + 0.5
  }
  const idx = FEATURED_PRIORITY.indexOf(cue.kind)
  return idx >= 0 ? idx : 99
}

function pickBestInWindow(candidates: readonly ReactionCue[]): ReactionCue | undefined {
  const hasHappy = candidates.some(
    (c) => (c.kind === 'cheer' || c.kind === 'laugh') && c.source.includes('happy')
  )
  let best: ReactionCue | undefined
  let bestRank = Infinity
  for (const c of candidates) {
    const rank = effectiveFeaturedRank(c, hasHappy)
    const better =
      rank < bestRank ||
      (rank === bestRank && best !== undefined && (
        (c.strength ?? 0) > (best.strength ?? 0) ||
        ((c.strength ?? 0) === (best.strength ?? 0) && c.time < best.time)
      ))
    if (!best || better) {
      best = c
      bestRank = rank
    }
  }
  return best
}

function scheduleFeaturedReactions(
  rawCandidates: readonly ReactionCue[],
  featuredBlocked: readonly TimeSpan[],
  cameraTurns: readonly TurnEvent[],
  events: ScheduledReaction[],
  last: Partial<Record<ReactionKind, number>>,
  overlaps: (a: number, b: number, spans: readonly TimeSpan[]) => boolean
): void {
  if (rawCandidates.length === 0) return
  const pool = rawCandidates.map((c) => ({ ...c, featured: true })).sort((a, b) => a.time - b.time)
  const accepted: ScheduledReaction[] = []
  let lastFeatured = -Infinity

  const eligible = (cue: ReactionCue): boolean => {
    const [, duration] = timing[cue.kind]
    const end = cue.time + duration
    if (cue.time < 0 || cue.time < lastFeatured + 4.5) return false
    if (cue.time < (last[cue.kind] ?? -Infinity) + cooldownOf(cue)) return false
    if (accepted.filter((e) => cue.time - e.time < 60).length >= 6) return false
    if (overlaps(cue.time, end, featuredBlocked)) return false
    if (events.some((e) => cue.time < e.end + 0.12 && end + 0.12 > e.time)) return false
    return !(cue.kind !== 'startle' && cameraTurns.some((e) => cue.time < e.time + 1.6 && end > e.time))
  }

  let cursor = 0
  while (cursor < pool.length) {
    while (cursor < pool.length) {
      const candidate = pool[cursor]
      if (!candidate || eligible(candidate)) break
      cursor += 1
    }
    const first = pool[cursor]
    if (!first) break
    const windowCands = pool.slice(cursor).filter((c) => c.time <= first.time + 0.65 && eligible(c))
    let winner = pickBestInWindow(windowCands)
    for (let hop = 0; hop < 7 && winner; hop += 1) {
      const wTime = winner.time
      const around = pool.slice(cursor).filter((c) => Math.abs(c.time - wTime) <= 0.65 && eligible(c))
      const next = pickBestInWindow(around)
      if (!next || next === winner || next.time <= wTime) break
      winner = next
    }
    if (!winner) break
    const [rise, duration] = timing[winner.kind]
    const scheduled: ScheduledReaction = {
      ...winner, featured: true, peak: winner.time + rise, end: winner.time + duration
    }
    events.push(scheduled)
    accepted.push(scheduled)
    last[winner.kind] = winner.time
    lastFeatured = winner.time
    while (cursor < pool.length && (pool[cursor]?.time ?? Infinity) <= winner.time) cursor += 1
  }
}

export function scheduleReactions(
  { lulls, cues }: ReactionEvidence,
  swears: readonly TimeSpan[],
  words: readonly TimeSpan[],
  turns: readonly TurnEvent[],
  options: ReactionScheduleOptions = {}
): ScheduledReaction[] {
  const holds = swears.map(({ start, end }) => ({ start, end: end + 0.97 }))
  const blocked = mergeSpans([...words, ...holds], 0)
  const featuredBlocked = mergeSpans([...holds, ...(options.excludedSpans ?? [])], 0)
  const cameraTurns = turns.filter((e) => e.kind !== 'exclamation')
  const events: ScheduledReaction[] = []
  const last: Partial<Record<ReactionKind, number>> = {}
  const overlaps = (a: number, b: number, spans: readonly TimeSpan[]): boolean =>
    spans.some((s) => a < s.end && s.start < b)

  const featuredCues = [...(options.comedyCues ?? []), ...cues.filter((c) => Boolean(c.featured))]
  scheduleFeaturedReactions(featuredCues, featuredBlocked, cameraTurns, events, last, overlaps)

  const add = (cue: ReactionCue, pad = 0.12): boolean => {
    const { time, kind } = cue
    const [rise, duration, cooldown] = timing[kind]
    const end = time + duration
    if (time < (last[kind] ?? -Infinity) + cooldown || overlaps(time, end, holds)) return false
    if (events.some((e) => time < e.end + pad && end + pad > e.time)) return false
    if (kind !== 'startle' && turns.some((e) => time < e.time + 1.6 && end > e.time)) return false
    events.push({ ...cue, end, peak: time + rise })
    last[kind] = time
    return true
  }

  for (const kind of ['startle', 'question', 'radar'] as const) {
    for (const cue of cues) {
      if (cue.featured || cue.kind !== kind) continue
      if (cue.source === 'blip' && overlaps(cue.time, cue.time + 0.15, words)) continue
      add(cue)
    }
  }

  let nextYawn = 0
  const vary = (t: number): number => (t * 0.618 + 0.37) % 1
  const lull = (start: number, end: number): void => {
    if (end - start >= 6) {
      // Keep 1.5 seconds clear even after the full three-second settle.
      const first = min(end - 4.5, start + 2.9 + vary(start))
      for (let time = max(first, nextYawn); time <= end - 4.5; time = nextYawn) {
        if (!add({ time, kind: 'yawn', source: 'silence' })) break
        nextYawn = time + 52 + 12 * vary(time)
      }
    }
    for (let time = start + 1.55; time <= end - 1.3; time += 11 + 6 * vary(time)) {
      add({ time, kind: 'slowBlink', source: 'silence' }, 0.85)
    }
  }

  let j = 0
  for (const span of lulls) {
    let { start } = span
    const { end } = span
    while (j < blocked.length && (blocked[j]?.end ?? 0) <= start) j += 1
    for (let k = j; k < blocked.length && (blocked[k]?.start ?? Infinity) < end; k += 1) {
      const b = blocked[k]
      if (!b) continue
      lull(start, b.start)
      start = max(start, b.end)
    }
    lull(start, end)
  }
  return events.sort((a, b) => a.time - b.time)
}
