import { describe, expect, it } from 'vitest'
import type { MediaMetadata, TextOverlay } from '@shared/types'
import { freezeBlockedAt, insertFreezeFrame, removeFreezeFrame } from './freeze'
import { createSession, isFreezeSegment, positionAtOutputTime, removeOutputRange, timelineDuration } from './timeline'

const source: MediaMetadata = {
  path: '/video.mp4', name: 'video.mp4', size: 1, modifiedAt: 1, duration: 10, width: 320, height: 180, fps: 30, videoCodec: 'h264', hasAudio: true
}
const text = (id: string, start: number, duration: number): TextOverlay => ({
  id, type: 'text', name: id, start, duration, zIndex: 1, x: 0, y: 0, width: 1, height: 1, opacity: 1, text: 'x', fontFamily: 'sans', fontSize: 4,
  color: '#fff', outlineColor: '#000', outlineWidth: 0, shadow: false, align: 'center'
})

describe('freeze frame', () => {
  it('splits at the exact source moment and ripples timed content', () => {
    const session = createSession(source)
    session.playhead = 4
    session.marks = [6]
    session.overlays = [text('text', 5, 1)]
    const frozen = insertFreezeFrame(session, 4, 1)
    expect(timelineDuration(frozen.segments)).toBe(11)
    expect(frozen.segments).toHaveLength(3)
    const freeze = frozen.segments[1]
    if (!freeze) throw new Error('freeze segment missing')
    expect(isFreezeSegment(freeze)).toBe(true)
    expect(frozen.marks).toEqual([7])
    expect(frozen.overlays[0]?.start).toBe(6)
    expect(positionAtOutputTime(frozen.segments, 4.5)?.sourceTime).toBe(4)
    const restored = removeFreezeFrame(frozen, freeze.id)
    expect(timelineDuration(restored.segments)).toBe(10)
  })

  it('keeps a join made by Remove when Freeze is chosen at the cut or inside its mix', () => {
    const session = createSession(source)
    session.segments = removeOutputRange(session.segments, [], 2, 4, { effect: 'zipper', duration: 0.35 }).segments
    // Remove parks the playhead on the cut at 1.65 s, half a frame before the snapped mix starts on frame 50.
    for (const time of [1.65, 1.8, 1.99]) expect(freezeBlockedAt(session, time)).toBe(true)
    expect(insertFreezeFrame(session, 1.65, 1)).toBe(session)
    expect(freezeBlockedAt(session, 1.6)).toBe(false)
    expect(freezeBlockedAt(session, 2.05)).toBe(false)
  })

  it('uses source mapping inside slowed video and ignores nested freezes', () => {
    const session = createSession(source)
    const original = session.segments[0]
    if (!original || original.kind === 'freeze') throw new Error('video segment missing')
    session.segments[0] = { ...original, playbackRate: 0.5 }
    const frozen = insertFreezeFrame(session, 4, 0.5)
    const freeze = frozen.segments.find((segment) => segment.kind === 'freeze')
    expect(freeze?.sourceTime).toBe(2)
    expect(freeze ? insertFreezeFrame(frozen, 4.25, 1) : null).toBe(frozen)
    expect(removeFreezeFrame(session, 'missing')).toBe(session)
  })

  it('handles boundary freezes and maps timed starts when removing one', () => {
    const session = createSession(source)
    session.marks = [0, 0.5, 2]
    session.overlays = [
      text('inside', 0.5, 1),
      text('after', 2, 1)
    ]
    session.focusZooms = [{ id: 'zoom', start: 0.25, duration: 2, zoom: 1.5, focusX: 0.5, focusY: 0.5 }]
    const frozen = insertFreezeFrame(session, 0, 1)
    expect(frozen.segments[0]?.kind).toBe('freeze')
    const removed = removeFreezeFrame(frozen, frozen.segments[0]?.id ?? '')
    expect(removed.marks).toEqual([0, 0.5, 2])
    expect(removed.overlays.map((overlay) => overlay.start)).toEqual([0.5, 2])
    expect(removed.focusZooms[0]).toMatchObject({ start: 0.25, duration: 2 })

    const atEnd = insertFreezeFrame(session, 10, 2)
    expect(atEnd.segments.at(-1)?.kind).toBe('freeze')
    expect(insertFreezeFrame(createSession(source), 3, 0.5).focusZooms).toEqual([])
  })

  it('keeps an overlay inside the video when a freeze before it is removed', () => {
    const frozen = insertFreezeFrame(createSession(source), 9, 2)
    frozen.overlays = [text('late', 10, 2)]
    const freeze = frozen.segments.find(isFreezeSegment)
    const removed = removeFreezeFrame(frozen, freeze?.id ?? '')
    expect(removed.overlays[0]).toMatchObject({ start: 9, duration: 1 })
  })

  it('keeps the freeze frame before the source EOF', () => {
    const atEnd = insertFreezeFrame(createSession(source), source.duration, 1)
    const endFreeze = atEnd.segments.at(-1)
    expect(endFreeze && isFreezeSegment(endFreeze) ? endFreeze.sourceTime : null).toBeCloseTo(source.duration - 1 / source.fps)

    const trimmed = createSession(source)
    const original = trimmed.segments[0]
    if (!original || original.kind === 'freeze') throw new Error('video segment missing')
    trimmed.segments = [{ ...original, sourceEnd: 8 }]
    const trimmedFreeze = insertFreezeFrame(trimmed, 8, 1).segments.at(-1)
    expect(trimmedFreeze && isFreezeSegment(trimmedFreeze) ? trimmedFreeze.sourceTime : null).toBe(8)
  })

  it('shortens or removes freezes when a cut crosses them', () => {
    const frozen = insertFreezeFrame(createSession(source), 4, 1)
    const shortened = removeOutputRange(frozen.segments, [], 4.25, 4.75).segments
    expect(shortened.find(isFreezeSegment)?.duration).toBe(0.5)
    const crossed = removeOutputRange(frozen.segments, [], 3.5, 5.5).segments
    expect(crossed.some(isFreezeSegment)).toBe(false)
    expect(timelineDuration(crossed)).toBe(9)
    expect(positionAtOutputTime(crossed, 3.75)?.sourceTime).toBeCloseTo(4.75)
  })

  it('clamps an overlay inside a removed trailing freeze and refuses to remove the only segment', () => {
    const trailing = insertFreezeFrame(createSession(source), 10, 2)
    trailing.overlays = [text('tail', 10.5, 1)]
    const freeze = trailing.segments.find(isFreezeSegment)
    const removed = removeFreezeFrame(trailing, freeze?.id ?? '')
    const kept = removed.overlays[0]
    expect(kept).toBeDefined()
    expect((kept?.start ?? 0) + (kept?.duration ?? 0)).toBeLessThanOrEqual(timelineDuration(removed.segments) + 0.0001)

    const onlyFreeze = { ...trailing, segments: freeze ? [freeze] : [] }
    expect(removeFreezeFrame(onlyFreeze, freeze?.id ?? '')).toBe(onlyFreeze)
  })
})
