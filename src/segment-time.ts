import type { SourceSegment, VideoSpeed } from './types'

export function isFreezeSegment(segment: SourceSegment): segment is Extract<SourceSegment, { kind: 'freeze' }> {
  return segment.kind === 'freeze'
}

export function segmentPlaybackRate(segment: SourceSegment): VideoSpeed {
  return isFreezeSegment(segment) ? 1 : segment.playbackRate ?? 1
}

export function segmentSourceDuration(segment: SourceSegment): number {
  return isFreezeSegment(segment) ? 0 : Math.max(0, segment.sourceEnd - segment.sourceStart)
}

export function segmentOutputDuration(segment: SourceSegment): number {
  return isFreezeSegment(segment)
    ? segment.duration
    : segmentSourceDuration(segment) / segmentPlaybackRate(segment)
}

export function timelineDuration(segments: readonly SourceSegment[]): number {
  return segments.reduce((total, segment) => total + segmentOutputDuration(segment), 0)
}

/**
 * Output seconds of outgoing footage the join into `segment` reads past the cut: 0 for a cut or a freeze, which never mixes.
 * Remove keeps exactly this much before the deleted range, so a handle that snaps longer clones its last picture instead.
 */
export function joinFootage(segment: SourceSegment | undefined): number {
  return segment && !isFreezeSegment(segment) && segment.transition ? segment.transition.duration : 0
}

/** Frames of the join into `segment`, snapped once. */
export function joinHandleFrames(segment: SourceSegment | undefined, fps: number): number {
  const footage = joinFootage(segment)
  return footage > 0 ? Math.max(1, Math.round(footage * fps)) : 0
}

/** Output frames of a segment `start` seconds in: cumulative times snap to frames once, so the bodies always add up. */
export function bodyFrames(start: number, duration: number, fps: number): number {
  return Math.round((start + duration) * fps) - Math.round(start * fps)
}

export interface JoinFrames {
  /** Output frame on which the mix starts. */
  first: number
  /** Frames of the mix, at most the incoming body; frame k of it is drawn at progress k / frames. */
  frames: number
  /** Frames of the incoming segment, with the handle of the join after it. */
  incoming: number
}

/**
 * The integer frame plan of the join into segments[index], which starts `start` seconds into the output. Preview, range
 * preview, CPU and VAAPI export all read it, so none of them computes cut, handle or window bounds in float seconds.
 */
export function joinFrames(segments: readonly SourceSegment[], index: number, start: number, fps: number): JoinFrames | undefined {
  const segment = segments[index]
  const handle = joinHandleFrames(segment, fps)
  if (index < 1 || !segment || handle === 0) return undefined
  const body = bodyFrames(start, segmentOutputDuration(segment), fps)
  const incoming = Math.max(1, body + joinHandleFrames(segments[index + 1], fps))
  // The mix ends inside its own body, so a short body never lends a frame to the next join's mix as well.
  return { first: Math.max(1, Math.round(start * fps)), frames: Math.max(1, Math.min(body, handle)), incoming }
}
