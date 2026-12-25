import type { VideoRangeTransition } from './types'
import { frameAt } from './frame-grid'

/** Timeline edits can shorten a range without updating its nested edge durations. */
export function fitVideoRangeTransition(effect: VideoRangeTransition): VideoRangeTransition {
  const maximum = effect.duration / (effect.into && effect.out ? 2 : 1)
  const into = effect.into && effect.into.duration > maximum ? { ...effect.into, duration: maximum } : effect.into
  const out = effect.out && effect.out.duration > maximum ? { ...effect.out, duration: maximum } : effect.out
  return into === effect.into && out === effect.out ? effect : {
    ...effect,
    ...(into ? { into } : {}),
    ...(out ? { out } : {})
  }
}

/** Timeline frames [first, end) of one Intro or Outro edge: the export draws exactly these, the preview times them alike. */
export function rangeEdgeFrames(start: number, duration: number, fps: number): { first: number; end: number } {
  return { first: frameAt(start, fps), end: frameAt(start + duration, fps) }
}

/**
 * Effect progress at output frame `frame` (fractional between frames in the preview). The export keeps an Outro's last
 * frame pure black, so an Outro reaches 1 one frame early: frame k of n is k / (n - 1), of an Intro k / n.
 */
export function rangeEdgeProgress(frame: number, edge: { first: number; end: number }, direction: 'in' | 'out'): number {
  const mixFrames = edge.end - edge.first - (direction === 'out' ? 1 : 0)
  return mixFrames > 0 ? Math.min(1, Math.max(0, (frame - edge.first) / mixFrames)) : 1
}
