import type { AvatarAiSpeechTrack } from '@shared/types'
import type { ScheduledReaction, TurnEvent } from './direction'
import type { MotionContext, MotionEvent, MotionSignal } from './motions'
import type { ReactionEvidence, TimeSpan } from './reactions'
import type { DetectedEvents } from './speech-events'
import type { GameControlPose } from './types'

const EMOTION_THRESHOLD = 0.55
const EMOTION_SPACING = 3

const frames = (a: readonly number[]): MotionEvent[] => a.map((i) => ({ time: i / 100 }))

// Rising edges above the threshold while the main voice speaks, at least EMOTION_SPACING apart.
export function emotionEdges(track: AvatarAiSpeechTrack | undefined, key: 'hap' | 'ang' | 'sad'): MotionEvent[] {
  const out: MotionEvent[] = []
  if (!track || track.frameRate <= 0) return out
  const values = track[key]
  let last = -Infinity
  for (let i = 1; i < values.length; i += 1) {
    const voiced = (track.vad[i] ?? 0) >= 0.3
    const rose = (values[i] ?? 0) >= EMOTION_THRESHOLD && (values[i - 1] ?? 0) < EMOTION_THRESHOLD
    const time = i / track.frameRate
    if (voiced && rose && time - last >= EMOTION_SPACING) {
      out.push({ time })
      last = time
    }
  }
  return out
}

/** Desk clicks: rising edges of the controller's click above 0.6, sampled at 30 Hz, at least 0.5 s apart. */
export function clickPeaks(controls: ((t: number) => Partial<GameControlPose>) | undefined, duration: number): MotionEvent[] {
  const out: MotionEvent[] = []
  if (!controls) return out
  let prev = 0
  let last = -Infinity
  for (let i = 0; i / 30 < duration; i += 1) {
    const time = i / 30
    const click = controls(time).click ?? 0
    if (click >= 0.6 && prev < 0.6 && time - last >= 0.5) {
      out.push({ time })
      last = time
    }
    prev = click
  }
  return out
}

export interface MotionSources {
  duration: number
  detected: DetectedEvents
  evidence: ReactionEvidence
  reactions: readonly ScheduledReaction[]
  turns: readonly TurnEvent[]
  swears: readonly TimeSpan[]
  aiTrack?: AvatarAiSpeechTrack
  /** The paw controller as drawn (after the mouth cover); undefined without a desk. */
  controls?: (t: number) => Partial<GameControlPose>
}

/** Name the signals the performance already computed; nothing here analyses audio or video again. */
export function motionContext(s: MotionSources): MotionContext {
  const { detected: d, evidence } = s
  const cue = (source: string): MotionEvent[] =>
    evidence.cues.filter((c) => c.source === source).map((c) => ({ time: c.time, side: c.side }))
  const turn = (kind: TurnEvent['kind']): MotionEvent[] =>
    s.turns.filter((e) => e.kind === kind).map((e) => ({ time: e.time + 1.6, side: Math.sign(e.yaw) || 1 }))
  const events: Partial<Record<MotionSignal, MotionEvent[]>> = {
    accent: frames(d.accents),
    // Anchors are pauses: a phrase ends where one starts (restEnd answers where it ends); a leading silence ends none.
    phraseEnd: frames(d.anchors.filter((a) => a.start > 0).map((a) => a.start)),
    cheer: frames(d.cheers),
    spike: frames(d.spikes),
    restEnd: frames(d.rests.filter((r) => r.end - r.start > 21).map((r) => r.end)),
    lullStart: evidence.lulls.filter((l) => l.end - l.start >= 1.5).map((l) => ({ time: l.start + 0.6 })),
    question: evidence.cues.filter((c) => c.kind === 'question').map((c) => ({ time: c.time, side: c.side })),
    // A camera turn already moves the head for 1.6 s: these rows answer it afterwards.
    cut: turn('cut'),
    pan: turn('pan'),
    flash: cue('flash'),
    motion: cue('motion'),
    happy: emotionEdges(s.aiTrack, 'hap'),
    angry: emotionEdges(s.aiTrack, 'ang'),
    sad: emotionEdges(s.aiTrack, 'sad'),
    swear: s.swears.map((w) => ({ time: w.end + 1 })),
    intro: [{ time: 0.4 }],
    // Without events the click pools add no candidates, and every other pool's picks are keyed by its own name.
    click: clickPeaks(s.controls, s.duration),
    // 3 s before the end, so a row of up to 2 s still ends before the last second; longer ones are dropped.
    outro: s.duration >= 6 ? [{ time: s.duration - 3 }] : []
  }
  return {
    duration: s.duration,
    lulls: evidence.lulls,
    busy: s.reactions.map((r) => ({ start: r.time, end: r.end })),
    headBusy: s.turns.map((e) => ({ start: e.time, end: e.time + 1.6 })),
    events
  }
}
