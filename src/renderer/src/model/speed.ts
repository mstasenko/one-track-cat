import type { EditSession, SourceSegment, VideoSegment, VideoSpeed } from '@shared/types'
import {
  clamp,
  isFreezeSegment,
  segmentOutputDuration,
  segmentPlaybackRate,
  timelineDuration,
  withTransition
} from './timeline'
import { splitSegmentForOutputRange } from './segment-ranges'
import { remapShortFramePoints } from './short-frame'

const EPSILON = 0.0001

function withRate(segment: VideoSegment, rate: VideoSpeed): VideoSegment {
  const result = { ...segment }
  delete result.playbackRate
  return rate === 1 ? result : { ...result, playbackRate: rate }
}

function splitSegments(segments: SourceSegment[], start: number, end: number, rate: VideoSpeed): SourceSegment[] {
  const result: SourceSegment[] = []
  let cursor = 0
  // Track the outgoing segment's previous rate so speeding up a predecessor shrinks any
  // transition handle into the next clip rather than reading past its reserved source span.
  let previousRateScale = 1
  for (const segment of segments) {
    const duration = segmentOutputDuration(segment)
    const parts = splitSegmentForOutputRange(segment, cursor, start, end)
    const inside = parts.inside
    const adjustedHead = (head: SourceSegment): SourceSegment => {
      if (isFreezeSegment(head) || !head.transition || previousRateScale >= 1) return head
      const scaled = head.transition.duration * previousRateScale
      return withTransition(head, scaled >= 0.05 ? { ...head.transition, duration: scaled } : undefined)
    }
    if (!inside || isFreezeSegment(inside) || segmentPlaybackRate(segment) === rate) {
      result.push(adjustedHead(segment))
      previousRateScale = 1
      cursor += duration
      continue
    }
    const oldRate = segmentPlaybackRate(segment)
    if (parts.before) {
      result.push(adjustedHead(parts.before))
      result.push(withTransition(withRate(inside, rate), inside.transition))
    } else {
      const scaledInside = adjustedHead(inside)
      result.push(withTransition(withRate(scaledInside as VideoSegment, rate), !isFreezeSegment(scaledInside) ? scaledInside.transition : undefined))
    }
    if (parts.after) {
      result.push(parts.after)
      previousRateScale = 1
    } else {
      previousRateScale = oldRate / rate
    }
    cursor += duration
  }
  return result
}

export function applySpeedToOutputRange(session: EditSession, rawStart: number, rawEnd: number, rate: VideoSpeed): EditSession {
  const oldDuration = timelineDuration(session.segments)
  const start = clamp(Math.min(rawStart, rawEnd), 0, oldDuration)
  const end = clamp(Math.max(rawStart, rawEnd), 0, oldDuration)
  if (end - start <= EPSILON) return session
  const segments = splitSegments(session.segments, start, end, rate)
  if (segments.length === session.segments.length && segments.every((segment, index) => segment === session.segments[index])) return session
  const finalDuration = timelineDuration(segments)
  const map = (time: number): number => {
    let mapped = time
    let cursor = 0
    // Apply each original occurrence's local rate delta so replay copies and freezes stay distinct.
    for (const segment of session.segments) {
      const segmentDuration = segmentOutputDuration(segment)
      const overlapStart = Math.max(cursor, start)
      const overlapEnd = Math.min(cursor + segmentDuration, end, time)
      if (!isFreezeSegment(segment) && overlapEnd > overlapStart) {
        mapped += (overlapEnd - overlapStart) * (segmentPlaybackRate(segment) / rate - 1)
      }
      cursor += segmentDuration
    }
    return mapped
  }
  // Regenerated speech is timestamp-anchored. A new speed must expose the
  // original audio again, not keep muting it with an out-of-sync replacement.
  const overlays = session.overlays.map((overlay) => {
    const mappedStart = Math.min(map(overlay.start), Math.max(0, finalDuration - EPSILON))
    if (overlay.type === 'avatar') {
      return {
        ...overlay,
        start: mappedStart,
        duration: Math.max(EPSILON, map(overlay.start + overlay.duration) - mappedStart)
      }
    }
    const maxRoom = Math.max(EPSILON, finalDuration - mappedStart)
    return {
      ...overlay,
      start: mappedStart,
      duration: Math.min(overlay.duration, maxRoom),
      ...(overlay.type === 'audio' && overlay.narration && overlay.start < end && overlay.start + overlay.duration > start
        ? {
          duration: Math.max(EPSILON, map(overlay.start + overlay.duration) - mappedStart),
          narration: { ...overlay.narration, enabled: false, invalidated: true }
        }
        : {})
    }
  })
  const marks = [...new Set(session.marks.map(map))].filter((mark) => mark > EPSILON && mark < finalDuration - EPSILON)
  const focusZooms = session.focusZooms.map((effect) => {
    const mappedStart = map(effect.start)
    return { ...effect, start: mappedStart, duration: Math.max(EPSILON, map(effect.start + effect.duration) - mappedStart) }
  })
  const shortFramePoints = session.shortFramePoints === undefined
    ? undefined
    : remapShortFramePoints(session.shortFramePoints, map)
  const faceBlurs = session.faceBlurs?.map((effect) => {
    const mappedStart = map(effect.start)
    return { ...effect, start: mappedStart, duration: Math.max(EPSILON, map(effect.start + effect.duration) - mappedStart) }
  })
  const videoTransitions = session.videoTransitions?.map((effect) => {
    const mappedStart = map(effect.start)
    return { ...effect, start: mappedStart, duration: Math.max(EPSILON, map(effect.start + effect.duration) - mappedStart) }
  })
  const playhead = clamp(map(session.playhead), 0, finalDuration)
  return {
    ...session,
    segments,
    overlays,
    marks,
    playhead,
    focusZooms,
    ...(shortFramePoints === undefined ? {} : { shortFramePoints }),
    ...(faceBlurs === undefined ? {} : { faceBlurs }),
    ...(videoTransitions === undefined ? {} : { videoTransitions })
  }
}
