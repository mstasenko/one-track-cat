import { describe, expect, it } from 'vitest'
import { focusZoomAmounts } from '@shared/types'
import { circleDrawDuration, focusCircleGeometry, focusZoomAmountAtProgress, focusZoomDefaultTransitionDuration, focusZoomTransitionDuration, smoothstep } from '@shared/focus-zoom'
import { addFocusZoom, focusCameraTransformAtTime, focusCropAtTime, mapFocusPickToSource, removeFocusZoomFromRange } from './focus-zoom'
import { createSession, timelineDuration } from './timeline'
import { timedRangesAfterRemoval } from './timed-ranges'
import type { MediaMetadata } from '@shared/types'

const source: MediaMetadata = { path: '/video.mp4', name: 'video.mp4', size: 1, modifiedAt: 1, duration: 10, width: 1920, height: 1080, fps: 60, videoCodec: 'h264', hasAudio: false }

describe('focus zoom', () => {
  it('supports every configured zoom preset', () => {
    expect(focusZoomAmounts).toEqual([1.5, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  })

  it('clamps crop focus and ramps deterministically', () => {
    const effect = { id: 'z', start: 2, duration: 3, zoom: 10 as const, focusX: 0.95, focusY: 0.1 }
    const crop = focusCropAtTime(effect, 3.5)
    expect(crop.zoom).toBe(10)
    expect(crop.width).toBe(0.1)
    expect(crop.left + crop.width).toBeLessThanOrEqual(1.0001)
    expect(crop.top).toBeGreaterThanOrEqual(0)
    expect(focusCropAtTime(effect, 2).zoom).toBe(1)
    expect(focusCropAtTime(effect, 5).zoom).toBe(1)
    expect(focusCameraTransformAtTime([effect], 3.5)).toBe('scale(10) translate(-90%, -5%)')
    expect(focusCameraTransformAtTime([effect], 6)).toBeUndefined()
  })

  it('keeps circle geometry inside the output frame', () => {
    const geometry = focusCircleGeometry({ focusX: 0, focusY: 1, zoom: 2 }, { width: 320, height: 180 })
    expect(geometry.x).toBe(0)
    expect(geometry.y).toBeCloseTo(100.8)
    expect(geometry.size).toBeCloseTo(79.2)
    expect(geometry.borderWidth).toBe(2)
    const centered = focusCircleGeometry({ focusX: 0.5, focusY: 0.5, zoom: 2 }, { width: 1920, height: 1080 })
    expect(centered.x).toBeCloseTo(722.4)
    expect(centered.y).toBeCloseTo(302.4)
    expect(centered.size).toBeCloseTo(475.2)
    expect(centered.borderWidth).toBeCloseTo(11.88)
  })

  it('uses the full circle duration and skips frame transforms for circle mode', () => {
    const effect = { id: 'circle', start: 0, duration: 0.3, transitionDuration: 0.5, mode: 'circle' as const, zoom: 2 as const, focusX: 0.5, focusY: 0.5 }
    expect(circleDrawDuration(effect)).toBe(0.3)
    expect(circleDrawDuration({ duration: 2 })).toBe(0.5)
    expect(circleDrawDuration({ duration: 2, transitionDuration: 4 })).toBe(2)
    expect(focusCameraTransformAtTime([effect], 0.15)).toBeUndefined()
    expect(addFocusZoom(createSession(source), 1, 2, 2, 0.5, 0.5, 0.5, 'circle').focusZooms[0]?.mode).toBe('circle')
  })

  it('clamps smoothstep and keeps nonfinite values safe', () => {
    expect(smoothstep(-1)).toBe(0)
    expect(smoothstep(0)).toBe(0)
    expect(smoothstep(0.5)).toBe(0.5)
    expect(smoothstep(1)).toBe(1)
    expect(smoothstep(2)).toBe(1)
    expect(smoothstep(Number.NEGATIVE_INFINITY)).toBe(0)
    expect(smoothstep(Number.POSITIVE_INFINITY)).toBe(1)
    expect(smoothstep(Number.NaN)).toBe(0)
  })

  it('uses a fractional smoothstep transition and caps it at half the effect', () => {
    const effect = { id: 'z', start: 0, duration: 2, transitionDuration: 5, zoom: 2 as const, focusX: 0.5, focusY: 0.5 }
    expect(focusZoomDefaultTransitionDuration).toBe(0.5)
    expect(focusZoomTransitionDuration(effect)).toBe(1)
    expect(focusZoomAmountAtProgress(effect, 0.25)).toBeCloseTo(smoothstep(0.5))
    expect(focusZoomAmountAtProgress(effect, 0.5)).toBe(1)
    expect(focusZoomAmountAtProgress(effect, 0.75)).toBeCloseTo(smoothstep(0.5))
    expect(focusCropAtTime({ ...effect, transitionDuration: 0.5 }, 0.25).zoom).toBe(1.5)
  })

  it('maps Short crop coordinates without moving the output frame', () => {
    const effect = { id: 'short-zoom', start: 1, duration: 5, zoom: 3 as const, focusX: 0.4, focusY: 0.6 }
    for (const frame of [
      { left: 0, top: 0, width: 0.31640625, height: 1 },
      { left: 0.4, top: 0, width: 0.31640625, height: 1 },
      { left: 0, top: 0.2, width: 1, height: 0.6 }
    ]) {
      for (const time of [1, 1.25, 3, 5.75, 6]) {
        const crop = focusCropAtTime(effect, time)
        const transform = focusCameraTransformAtTime([effect], time, frame)
        const values = transform?.match(/scale\(([^)]+)\) translate\(([^%]+)%, ([^%]+)%\)/)
        expect(values).not.toBeNull()
        const zoom = Number(values?.[1])
        const x = Number(values?.[2]) / 100
        const y = Number(values?.[3]) / 100
        // The same source crop exported by zoompan must fill the fixed guide.
        expect(zoom * (frame.left + frame.width * crop.left + x)).toBeCloseTo(frame.left, 6)
        expect(zoom * (frame.top + frame.height * crop.top + y)).toBeCloseTo(frame.top, 6)
        expect(zoom * (frame.left + frame.width * (crop.left + crop.width) + x)).toBeCloseTo(frame.left + frame.width, 6)
        expect(zoom * (frame.top + frame.height * (crop.top + crop.height) + y)).toBeCloseTo(frame.top + frame.height, 6)
      }
    }
  })

  it('replaces overlapping effects in the active range', () => {
    const session = createSession(source)
    const first = addFocusZoom(session, 2, 5, 1.5, 0.5, 0.5)
    const second = addFocusZoom({ ...first, playhead: 3 }, 2, 5, 2, 0.2, 0.8)
    expect(second.focusZooms).toHaveLength(1)
    expect(second.focusZooms[0]?.zoom).toBe(2)
    expect(timelineDuration(second.segments)).toBe(10)
    const separate = addFocusZoom(second, 6, 8, 3, -1, 2)
    expect(separate.focusZooms).toHaveLength(2)
    expect(separate.focusZooms[1]).toMatchObject({ focusX: 0, focusY: 1 })
  })

  it('ripples and trims timed zoom ranges after removal', () => {
    const effects = [
      { id: 'before', start: 0, duration: 1, zoom: 3 as const, focusX: 0.5, focusY: 0.5 },
      { id: 'inside', start: 2, duration: 1, zoom: 1.5 as const, focusX: 0.5, focusY: 0.5 },
      { id: 'cross', start: 3, duration: 4, zoom: 2 as const, focusX: 0.5, focusY: 0.5 },
      { id: 'after', start: 8, duration: 1, zoom: 1.5 as const, focusX: 0.5, focusY: 0.5 }
    ]
    const result = timedRangesAfterRemoval(effects, 2, 5)
    expect(result.map(({ id, start, duration }) => ({ id, start, duration }))).toEqual([
      { id: 'before', start: 0, duration: 1 },
      { id: 'cross', start: 2, duration: 2 },
      { id: 'after', start: 5, duration: 1 }
    ])
  })

  it('bounds effect ranges and handles zero-duration input', () => {
    const session = createSession(source)
    const added = addFocusZoom(session, -2, 20, 5, 0.5, 0.5)
    expect(added.focusZooms[0]).toMatchObject({ start: 0, duration: 10, transitionDuration: focusZoomDefaultTransitionDuration })
    expect(removeFocusZoomFromRange(added, 20, 21).focusZooms).toHaveLength(1)
    expect(removeFocusZoomFromRange(session, 0, 1).focusZooms).toEqual([])
    expect(focusCropAtTime({ id: 'zero', start: 1, duration: 0, zoom: 2, focusX: 0.5, focusY: 0.5 }, 1).zoom).toBe(2)
  })

  it('preserves unaffected outer pieces when replacing or removing a subrange', () => {
    const session = addFocusZoom(createSession(source), 2, 8, 2, 0.5, 0.5)
    const replaced = addFocusZoom(session, 4, 6, 3, 0.2, 0.8)
    expect(replaced.focusZooms.map(({ start, duration, zoom }) => ({ start, duration, zoom }))).toEqual([
      { start: 2, duration: 2, zoom: 2 },
      { start: 4, duration: 2, zoom: 3 },
      { start: 6, duration: 2, zoom: 2 }
    ])
    const removed = removeFocusZoomFromRange(session, 4, 6)
    expect(removed.focusZooms.map(({ start, duration, zoom }) => ({ start, duration, zoom }))).toEqual([
      { start: 2, duration: 2, zoom: 2 },
      { start: 6, duration: 2, zoom: 2 }
    ])
    expect(mapFocusPickToSource(session.focusZooms, 5, 0.5, 0.5)).toEqual([0.5, 0.5])
    const offCenter = addFocusZoom(createSession(source), 0, 10, 2, 0.25, 0.25)
    expect(mapFocusPickToSource(offCenter.focusZooms, 5, 0.5, 0.5)).toEqual([0.25, 0.25])
    expect(mapFocusPickToSource([], 5, 0.4, 0.6)).toEqual([0.4, 0.6])
  })
})
