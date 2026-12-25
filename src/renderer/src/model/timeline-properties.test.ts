import { describe, expect, it } from 'vitest'
import { videoSpeeds, type Overlay, type SourceSegment } from '@shared/types'
import {
  createSession, marksAfterRemoval, normalizedMarks, outputTimeForSource, overlaysAfterInsertion, positionAtOutputTime,
  removeOutputRange, segmentOutputDuration, segmentPlaybackRate, timeAfterOutputRemoval, timelineDuration
} from './timeline'
import { insertSegmentsAtOutputTime } from './segment-ranges'
import { applySpeedToOutputRange } from './speed'
import { pick, random } from '../../../../tests/random'

// Seeded properties over random timelines. A failure names its seed; rerun one case with `seeds = [seed]`.
const seeds = Array.from({ length: 200 }, (_, index) => index + 1)
const epsilon = 0.0001

function timeline(next: () => number): SourceSegment[] {
  return Array.from({ length: 1 + Math.floor(next() * 6) }, (_, index): SourceSegment => {
    const sourceStart = Math.round(next() * 500) / 10
    if (next() < 0.2) return { kind: 'freeze', id: `f${index}`, sourceId: 'source', sourceTime: sourceStart, duration: 0.5 + Math.round(next() * 45) / 10 }
    const playbackRate = pick(next, videoSpeeds)
    return { id: `s${index}`, sourceId: 'source', sourceStart, sourceEnd: sourceStart + 0.2 + Math.round(next() * 98) / 10,
      ...(playbackRate === 1 ? {} : { playbackRate }) }
  })
}

describe('timeline model properties', () => {
  it.each(seeds)('maps every output time to a source time and back (seed %i)', (seed) => {
    const next = random(seed)
    const segments = timeline(next)
    const total = timelineDuration(segments)
    for (let sample = 0; sample < 8; sample += 1) {
      const time = next() * total
      const position = positionAtOutputTime(segments, time)
      if (!position) throw new Error(`seed ${seed}: no position at ${time}`)
      const back = outputTimeForSource(segments, position.segmentIndex, position.sourceTime)
      expect(back).toBeCloseTo(position.segment.kind === 'freeze' ? position.outputStart : time, 9)
    }
    expect(positionAtOutputTime(segments, total + 5)?.segmentIndex).toBe(segments.length - 1)
  })

  it.each(seeds)('shortens the timeline by exactly the clamped removed range (seed %i)', (seed) => {
    const next = random(seed)
    const segments = timeline(next)
    const total = timelineDuration(segments)
    const [from, to] = [next() * (total + 4) - 2, next() * (total + 4) - 2]
    const removed = Math.min(total, Math.max(0, Math.max(from, to))) - Math.min(total, Math.max(0, Math.min(from, to)))
    const result = removeOutputRange(segments, [], from, to)
    if (removed <= epsilon) expect(result.segments).toBe(segments)
    // Remainders shorter than epsilon are dropped, at most one each side of the cut.
    expect(Math.abs(timelineDuration(result.segments) - (total - removed))).toBeLessThanOrEqual(2 * epsilon)
    expect(result.overlap).toBe(0)
    expect(removeOutputRange(segments, [], -1, total + 1).segments).toEqual([])
  })

  it.each(seeds)('keeps marks normalized and removal times monotonic (seed %i)', (seed) => {
    const next = random(seed)
    const total = 1 + next() * 30
    const marks = Array.from({ length: Math.floor(next() * 8) }, () => Math.round((next() * (total + 2) - 1) * 1000) / 1000)
    const normalized = normalizedMarks([...marks, ...marks], total)
    expect(normalizedMarks(normalized, total)).toEqual(normalized)
    const apart = (mark: number, index: number): boolean => index === 0 || mark - (normalized[index - 1] ?? 0) > epsilon
    expect(normalized.every((mark, index) => mark > epsilon && mark < total - epsilon && apart(mark, index))).toBe(true)
    const start = next() * total
    const end = start + next() * (total - start)
    const after = marksAfterRemoval(marks, start, end, total - (end - start))
    expect(after).toEqual([...new Set(after)].sort((left, right) => left - right))
    expect(after.every((mark) => mark > epsilon && mark < total - (end - start) - epsilon)).toBe(true)
    const times = [...marks].sort((left, right) => left - right).map((time) => timeAfterOutputRemoval(time, start, end))
    expect(times.every((time, index) => index === 0 || time >= (times[index - 1] ?? 0))).toBe(true)
  })

  it.each(seeds)('keeps every overlay length when footage is inserted inside it (seed %i)', (seed) => {
    const next = random(seed)
    const overlays = Array.from({ length: 1 + Math.floor(next() * 5) }, (_, index): Overlay => ({
      id: `a${index}`, type: 'audio', name: 'audio', path: '/audio.wav', start: next() * 20, duration: 0.1 + next() * 10,
      zIndex: 1, volume: 1, sourceIn: next() * 5
    }))
    const point = next() * 25
    const inserted = 0.1 + next() * 5
    const result = overlaysAfterInsertion(overlays, point, inserted)
    const length = (items: readonly Overlay[]): number => items.reduce((sum, item) => sum + item.duration, 0)
    expect(length(result)).toBeCloseTo(length(overlays), 9)
    for (const overlay of result) {
      expect(overlay.start < point - epsilon || overlay.start >= point + inserted - epsilon
        ? true : `${overlay.id} starts inside the inserted footage`).toBe(true)
    }
  })

  it.each(seeds)('restores every source position when inserted footage is removed again (seed %i)', (seed) => {
    const next = random(seed)
    const segments = timeline(next)
    const total = timelineDuration(segments)
    const point = next() * total
    const inserted: SourceSegment = { id: 'inserted', sourceId: 'other', sourceStart: 0, sourceEnd: 0.5 + next() * 5 }
    const length = segmentOutputDuration(inserted)
    const grown = insertSegmentsAtOutputTime(segments, point, [inserted])
    expect(timelineDuration(grown)).toBeCloseTo(total + length, 9)
    const restored = removeOutputRange(grown, [], point, point + length).segments
    expect(timelineDuration(restored)).toBeCloseTo(total, 6)
    for (let sample = 0; sample < 8; sample += 1) {
      const time = next() * total
      const [before, after] = [positionAtOutputTime(segments, time), positionAtOutputTime(restored, time)]
      expect(after?.segment.sourceId).toBe(before?.segment.sourceId)
      expect(after?.sourceTime).toBeCloseTo(before?.sourceTime ?? Number.NaN, 6)
    }
  })

  it.each(seeds)('changes the timeline length by the speed change of the moving footage only (seed %i)', (seed) => {
    const next = random(seed)
    const segments = timeline(next)
    const total = timelineDuration(segments)
    const [from, to] = [next() * total, next() * total]
    const [start, end] = [Math.min(from, to), Math.max(from, to)]
    const rate = pick(next, videoSpeeds)
    let cursor = 0
    let expected = total
    for (const segment of segments) {
      const length = segmentOutputDuration(segment)
      const overlap = Math.max(0, Math.min(cursor + length, end) - Math.max(cursor, start))
      if (segment.kind !== 'freeze') expected += overlap * (segmentPlaybackRate(segment) / rate - 1)
      cursor += length
    }
    const session = { ...createSession({ path: '/video.mp4', name: 'video.mp4', size: 1, modifiedAt: 1, duration: 60, width: 1280,
      height: 720, fps: 30, videoCodec: 'h264', hasAudio: true }), segments }
    const changed = applySpeedToOutputRange(session, from, to, rate)
    // Pieces shorter than epsilon are not split off, at most one at each end of the range.
    expect(Math.abs(timelineDuration(changed.segments) - expected)).toBeLessThanOrEqual(2 * epsilon)
    if (end - start <= epsilon) expect(changed).toBe(session)
  })
})
