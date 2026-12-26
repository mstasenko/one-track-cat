import type { EditSession, FreezeDuration, Overlay, SourceSegment } from '@shared/types'
import { isFreezeSegment, makeId, overlaysAfterInsertion, positionAtOutputTime, sourceForSegment, timeAfterOutputRemoval, timelineDuration, withTransition } from './timeline'
import { timedRangesAfterInsertion, timedRangesAfterRemoval } from './timed-ranges'
import { shortFramePointsAfterInsertion, shortFramePointsAfterRemoval } from './short-frame'
import { transitionAtOutputTime } from './transitions'

const EPSILON = 0.0001

function shiftPoint(time: number, point: number, duration: number): number {
  return time >= point - EPSILON ? time + duration : time
}

function faceBlursAfterFreezeInsertion<T extends { start: number; duration: number }>(
  ranges: T[],
  point: number,
  duration: number
): T[] {
  // Prefer the range covering the frame at the boundary; use an ending range only as a
  // conservative fallback when the insertion is exactly at an existing effect's end.
  const coveringIndex = ranges.findIndex((range) => range.start <= point && point < range.start + range.duration)
  const selectedIndex = coveringIndex >= 0
    ? coveringIndex
    : ranges.findIndex((range) => Math.abs(range.start + range.duration - point) <= EPSILON)
  return ranges.map((range, index) => {
    if (index === selectedIndex) return { ...range, duration: range.duration + duration }
    if (range.start >= point) return { ...range, start: range.start + duration }
    return range
  })
}

/**
 * A freeze inside a join would split the incoming clip off its mix and drop the join: blocked on the mix's snapped frames
 * and for the transition time after the cut, where Remove parks the playhead.
 */
export function freezeBlockedAt(session: EditSession, outputTime: number): boolean {
  const position = positionAtOutputTime(session.segments, outputTime)
  const transition = position && !isFreezeSegment(position.segment) ? position.segment.transition : undefined
  return transitionAtOutputTime(session.segments, outputTime, session.canvas.fps) !== null ||
    Boolean(position && transition && outputTime - position.outputStart < transition.duration)
}

export function insertFreezeFrame(session: EditSession, outputTime: number, duration: FreezeDuration): EditSession {
  const position = positionAtOutputTime(session.segments, outputTime)
  if (!position || isFreezeSegment(position.segment)) return session
  const source = sourceForSegment(session, position.segment)
  const fps = source?.metadata.fps && source.metadata.fps > 0 ? source.metadata.fps : session.canvas.fps
  // EOF is a boundary, not a decodable frame; the clip split still uses the original position.
  const sourceTime = source
    ? Math.min(position.sourceTime, Math.max(0, source.metadata.duration - 1 / fps))
    : position.sourceTime
  const freeze: SourceSegment = { kind: 'freeze', id: makeId('freeze'), sourceId: position.segment.sourceId, sourceTime, duration }
  const before = position.sourceTime > position.segment.sourceStart + EPSILON
    ? withTransition({ ...position.segment, id: makeId('segment'), sourceEnd: position.sourceTime }, position.segment.transition)
    : null
  // On the first frame of a clip that a join leads into, the freeze would take the clip's place and drop the join.
  if (!before && position.segment.transition) return session
  const after = position.sourceTime < position.segment.sourceEnd - EPSILON
    ? { ...position.segment, id: makeId('segment'), sourceStart: position.sourceTime, transition: undefined }
    : null
  const segments = [...session.segments.slice(0, position.segmentIndex), ...(before ? [before] : []), freeze, ...(after ? [after] : []), ...session.segments.slice(position.segmentIndex + 1)]
  const focusZooms = timedRangesAfterInsertion(session.focusZooms, outputTime, duration)
  const faceBlurs = session.faceBlurs === undefined
    ? undefined
    : faceBlursAfterFreezeInsertion(session.faceBlurs, outputTime, duration)
  return {
    ...session,
    segments,
    // Split Re-voice narrations & captions cleanly around the freeze hold and keep Avatar continuous (H6/H2).
    overlays: session.overlays.flatMap((overlay) => {
      if (overlay.type === 'avatar' || (overlay.type === 'audio' && overlay.narration) || (overlay.type === 'text' && overlay.narrationId)) {
        return overlaysAfterInsertion([overlay], outputTime, duration)
      }
      return [{ ...overlay, start: shiftPoint(overlay.start, outputTime, duration) }]
    }),
    marks: session.marks.map((mark) => shiftPoint(mark, outputTime, duration)),
    focusZooms,
    ...(session.shortFramePoints === undefined ? {} : {
      shortFramePoints: shortFramePointsAfterInsertion(session.shortFramePoints, outputTime, duration)
    }),
    ...(faceBlurs === undefined ? {} : { faceBlurs }),
    ...(session.videoTransitions === undefined ? {} : {
      videoTransitions: timedRangesAfterInsertion(session.videoTransitions, outputTime, duration)
    }),
    playhead: outputTime
  }
}

export function removeFreezeFrame(session: EditSession, segmentId: string): EditSession {
  const index = session.segments.findIndex((segment) => segment.id === segmentId && isFreezeSegment(segment))
  const freeze = session.segments[index]
  if (index < 0 || !freeze || !isFreezeSegment(freeze) || session.segments.length <= 1) return session
  const start = timelineDuration(session.segments.slice(0, index))
  const duration = freeze.duration
  const end = start + duration
  const segments = session.segments.filter((segment) => segment.id !== segmentId)
  const total = timelineDuration(segments)
  const faceBlurs = session.faceBlurs === undefined
    ? undefined
    : timedRangesAfterRemoval(session.faceBlurs, start, end)
  return {
    ...session,
    segments,
    overlays: session.overlays.flatMap((overlay): Overlay[] => {
      if (overlay.type !== 'avatar') {
        const shifted = timeAfterOutputRemoval(overlay.start, start, end)
        const minDuration = Math.min(overlay.duration, 0.001, total)
        const clampedStart = Math.max(0, Math.min(shifted, total - minDuration))
        return [{ ...overlay, start: clampedStart, duration: Math.min(overlay.duration, Math.max(minDuration, total - clampedStart)) }]
      }
      return timedRangesAfterRemoval([overlay], start, end)
    }),
    marks: session.marks.map((mark) => timeAfterOutputRemoval(mark, start, end)),
    focusZooms: timedRangesAfterRemoval(session.focusZooms, start, end),
    ...(session.shortFramePoints === undefined ? {} : {
      shortFramePoints: shortFramePointsAfterRemoval(session.shortFramePoints, start, end)
    }),
    ...(faceBlurs === undefined ? {} : { faceBlurs }),
    ...(session.videoTransitions === undefined ? {} : {
      videoTransitions: timedRangesAfterRemoval(session.videoTransitions, start, end)
    }),
    playhead: Math.min(start, timelineDuration(segments))
  }
}
