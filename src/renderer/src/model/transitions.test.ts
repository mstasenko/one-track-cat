import { describe, expect, it } from 'vitest'
import type { EditSession, SourceSegment } from '@shared/types'
import { transitionAtOutputTime, transitionPreviewAtOutputTime, transitionStyles } from './transitions'
import { evaluateCyberpunkPixel } from '@shared/cyberpunk-transitions'
import { evaluateShaderPixel } from '@shared/shader-transitions'

const segments: SourceSegment[] = [
  { id: 'first', sourceId: 'source', sourceStart: 0, sourceEnd: 2 },
  {
    id: 'second', sourceId: 'source', sourceStart: 4, sourceEnd: 6,
    transition: { effect: 'fade', duration: 1 }
  }
]

describe('timeline transitions', () => {
  it('finds only the active incoming transition', () => {
    expect(transitionAtOutputTime(segments, 1.9, 30)).toBeNull()
    expect(transitionAtOutputTime(segments, 2.5, 30)).toMatchObject({
      effect: 'fade', previousSegmentIndex: 0, progress: 0.5
    })
    expect(transitionAtOutputTime(segments, 3, 30)).toBeNull()
    expect(transitionAtOutputTime([], 0, 30)).toBeNull()
  })

  it('uses the complete duration of a short transition', () => {
    const short: SourceSegment[] = [
      { id: 'first', sourceId: 'source', sourceStart: 0, sourceEnd: 2 },
      { id: 'second', sourceId: 'source', sourceStart: 4, sourceEnd: 6, transition: { effect: 'fade', duration: 0.65 } }
    ]
    expect(transitionAtOutputTime(short, 2.325, 20)?.progress).toBeCloseTo(0.5)
    expect(transitionAtOutputTime(short, 2.649, 20)).not.toBeNull()
    expect(transitionAtOutputTime(short, 2.651, 20)).toBeNull()
  })

  it('covers the frames the export mixes, from the snapped first frame on the export frame grid', () => {
    // 0.35 s at 24 fps snaps to 8 frames; a cut at 10.4 frames snaps to frame 10, before the cut time.
    const fps = 24
    const timeline: SourceSegment[] = [
      { id: 'first', sourceId: 'source', sourceStart: 0, sourceEnd: 10.4 / fps },
      { id: 'second', sourceId: 'source', sourceStart: 4, sourceEnd: 6, transition: { effect: 'blinds', duration: 0.35 } }
    ]
    expect(transitionAtOutputTime(timeline, 10 / fps, fps)).toMatchObject({ previousSegmentIndex: 0, progress: 0, duration: 8 / fps })
    // Frame 13 is the fourth of the mix: export draws it at 3/8.
    expect(transitionAtOutputTime(timeline, 13.5 / fps, fps)?.progress).toBeCloseTo(3.5 / 8)
    expect(transitionAtOutputTime(timeline, 17.9 / fps, fps)).not.toBeNull()
    expect(transitionAtOutputTime(timeline, 18 / fps, fps)).toBeNull()
  })

  it('gives each output frame to one join when a body is shorter than its incoming mix', () => {
    // A 10-frame body with an 11-frame Zipper in and Blinds out: the Zipper ends where Blinds starts, on frame 41.
    const fps = 30
    const timeline: SourceSegment[] = [
      { id: 'a', sourceId: 'source', sourceStart: 0, sourceEnd: 31 / fps },
      { id: 'b', sourceId: 'source', sourceStart: 4, sourceEnd: 4 + 10 / fps, transition: { effect: 'zipper', duration: 0.35 } },
      { id: 'c', sourceId: 'source', sourceStart: 1, sourceEnd: 2, transition: { effect: 'blinds', duration: 0.35 } }
    ]
    expect(transitionAtOutputTime(timeline, 40 / fps, fps)).toMatchObject({ effect: 'zipper', duration: 10 / fps })
    expect(transitionAtOutputTime(timeline, 41 / fps, fps)).toMatchObject({ effect: 'blinds', progress: 0 })
  })

  it('continues the outgoing source past its cut during a transition', () => {
    const session = {
      canvas: { width: 320, height: 180, fps: 20, fit: 'contain' },
      sources: [{
        id: 'source', playbackPath: 'media:/source.mp4', waveform: [],
        metadata: {
          path: '/source.mp4', name: 'source.mp4', size: 1, modifiedAt: 1, duration: 6,
          width: 320, height: 180, fps: 20, videoCodec: 'h264',
          hasAudio: false
        }
      }],
      segments,
      overlays: [], focusZooms: [], selectedOverlayId: null, playhead: 2.5, marks: []
    } satisfies EditSession
    expect(transitionPreviewAtOutputTime(session, 2.5)).toMatchObject({
      previousPath: 'media:/source.mp4', previousSourceTime: 2.5, previousPlaybackRate: 1,
      active: { effect: 'fade', progress: 0.5 }
    })
    expect(transitionPreviewAtOutputTime(session, 0)).toBeNull()
    expect(transitionPreviewAtOutputTime({ ...session, sources: [] }, 2.5)).toBeNull()
  })

  it('shows the outgoing frame the export mixes and never footage a Remove deleted', () => {
    // After removing 2-4 s with a 0.35 s Zipper at 30 fps, the kept clip ends at 1.65 s and its handle at 2 s.
    const metadata = {
      path: '/s.mp4', name: 's.mp4', size: 1, modifiedAt: 1, duration: 10, width: 320, height: 180, fps: 30, videoCodec: 'h264', hasAudio: false
    }
    const session = {
      canvas: { width: 320, height: 180, fps: 30, fit: 'contain' },
      sources: [{ id: 'source', playbackPath: 'media:/s.mp4', waveform: [], metadata }],
      segments: [
        { id: 'a', sourceId: 'source', sourceStart: 0, sourceEnd: 1.65 },
        { id: 'b', sourceId: 'source', sourceStart: 4, sourceEnd: 6, transition: { effect: 'zipper', duration: 0.35 } }
      ],
      overlays: [], focusZooms: [], selectedOverlayId: null, playhead: 0, marks: []
    } satisfies EditSession
    // The mix starts on frame 50 (1.65 s snaps up); its frame k shows outgoing frame 50 + k, at most frame 59.
    expect(transitionPreviewAtOutputTime(session, 50.5 / 30)?.previousSourceTime).toBeCloseTo(50 / 30)
    expect(transitionPreviewAtOutputTime(session, 2.025)?.previousSourceTime).toBeCloseTo(59 / 30)
  })

  it('keeps a transition after a freeze active and seeks the freeze source time', () => {
    const freezeThenVideo: SourceSegment[] = [
      { kind: 'freeze', id: 'freeze', sourceId: 'source', sourceTime: 3.25, duration: 1 },
      {
        id: 'video', sourceId: 'source', sourceStart: 4, sourceEnd: 6,
        transition: { effect: 'fade', duration: 1 }
      }
    ]
    const session = {
      canvas: { width: 320, height: 180, fps: 20, fit: 'contain' },
      sources: [{
        id: 'source', playbackPath: 'media:/source.mp4', waveform: [],
        metadata: {
          path: '/source.mp4', name: 'source.mp4', size: 1, modifiedAt: 1, duration: 6,
          width: 320, height: 180, fps: 20, videoCodec: 'h264',
          hasAudio: false
        }
      }],
      segments: freezeThenVideo,
      overlays: [], focusZooms: [], selectedOverlayId: null, playhead: 1.5, marks: []
    } satisfies EditSession

    expect(transitionAtOutputTime(freezeThenVideo, 1.5, 20)).toMatchObject({
      previousSegmentIndex: 0, progress: 0.5
    })
    expect(transitionPreviewAtOutputTime(session, 1.5)).toMatchObject({
      previousPath: 'media:/source.mp4', previousSourceTime: 3.25,
      active: { effect: 'fade', progress: 0.5 }
    })
  })

  it.each([
    ['fade', 'opacity'],
    ['dissolve', 'filter'],
    ['fadewhite', 'filter'],
    ['fadeblack', 'filter'],
    ['glitch', 'maskImage'],
    ['cyberglitch', 'maskImage'],
    ['cyberscan', 'maskImage'],
    ['holowipe', 'maskImage'],
    ['datamosh', 'transform'],
    ['coderain', 'maskImage'],
    ['pullout', 'transform'],
    ['vortex', 'transform'],
    ['ripple', 'clipPath'],
    ['shockwave', 'clipPath'],
    ['hexshatter', 'maskImage'],
    ['rainbowtrail', 'clipPath'],
    ['catlaser', 'clipPath'],
    ['catclaw', 'maskImage'],
    ['cateye', 'clipPath'],
    ['catpaw', 'maskImage'],
    ['cathead', 'maskImage'],
    ['catpounce', 'transform'],
    ['wipeleft', 'clipPath'],
    ['wiperight', 'clipPath'],
    ['slideleft', 'transform'],
    ['slideright', 'transform'],
    ['slideup', 'transform'],
    ['diagtl', 'clipPath'],
    ['radial', 'clipPath'],
    ['circleopen', 'clipPath'],
    ['vertopen', 'clipPath'],
    ['horzopen', 'clipPath'],
    ['zoomin', 'transform'],
    ['squeezeh', 'transform'],
    ['squeezev', 'transform'],
    ['pixelize', 'filter'],
    ['hblur', 'filter'],
    ['spin', 'transform']
  ] as const)('creates bounded %s preview styles across start, middle, and end', (effect, currentProperty) => {
    for (const progress of [0, 0.25, 0.75, 1.5]) {
      const styles = transitionStyles({ effect, progress })
      expect(styles.current).toHaveProperty(currentProperty)
      expect(styles.previous).toBeTypeOf('object')
    }
  })

  it('eases fades at both ends', () => {
    expect(transitionStyles({ effect: 'fade', progress: 0.25 }).current.opacity).toBeCloseTo(0.15625)
    expect(transitionStyles({ effect: 'fade', progress: 0.75 }).current.opacity).toBeCloseTo(0.84375)
  })

  it('keeps dissolve blur symmetric without darkening the outgoing source', () => {
    for (const progress of [0, 0.25, 0.5, 0.75, 1]) {
      const styles = transitionStyles({ effect: 'dissolve', progress })
      const sigma = 10 * progress * (1 - progress)
      expect(styles.current.opacity).toBe(progress)
      expect(styles.previous.opacity).toBeUndefined()
      expect(styles.current.filter).toBe(`blur(${sigma}px)`)
      expect(styles.previous.filter).toBe(`blur(${sigma}px)`)
    }
  })

  it('matches FFmpeg geometry for diagtl, squeezeh, squeezev, fadewhite, vertopen, horzopen, and slideup', () => {
    // diagtl sweeps from bottom-right (100% 100%) toward top-left (0% 0%).
    expect(transitionStyles({ effect: 'diagtl', progress: 0.25 }).current.clipPath)
      .toBe('polygon(100% 100%, 50.00% 100%, 100% 50.00%)')
    expect(transitionStyles({ effect: 'diagtl', progress: 0.75 }).current.clipPath)
      .toBe('polygon(100% 100%, 0% 100%, 0% 50.00%, 50.00% 0%, 100% 0%)')
    // squeezeh collapses vertically into a horizontal band; squeezev collapses horizontally into a vertical band.
    expect(transitionStyles({ effect: 'squeezeh', progress: 0.5 }).current.transform).toBe('scaleY(0.5)')
    expect(transitionStyles({ effect: 'squeezev', progress: 0.5 }).current.transform).toBe('scaleX(0.5)')
    // fadewhite peaks brightly enough at midpoint to wash dark frames white.
    expect(transitionStyles({ effect: 'fadewhite', progress: 0.5 }).current).toEqual({
      opacity: 1, filter: 'brightness(13)'
    })
    expect(transitionStyles({ effect: 'vertopen', progress: 0.5 }).current.clipPath).toBe('inset(0 25% 0 25%)')
    expect(transitionStyles({ effect: 'horzopen', progress: 0.5 }).current.clipPath).toBe('inset(25% 0 25% 0)')
    expect(transitionStyles({ effect: 'slideup', progress: 0.5 }).current.transform).toBe('translateY(50%)')
    // Cat eye opens a vertical slit polygon; Cat claw/paw/silhouette render inline SVG masks; Pull out shrinks 1.6x -> 1.0x.
    expect(transitionStyles({ effect: 'cateye', progress: 0.25 }).current.clipPath).toContain('polygon(')
    expect(transitionStyles({ effect: 'catclaw', progress: 0.5 }).current.maskImage).toContain('data:image/svg+xml')
    expect(transitionStyles({ effect: 'catpaw', progress: 0.5 }).current.maskImage).toContain('ellipse')
    expect(transitionStyles({ effect: 'cathead', progress: 0.5 }).current.maskImage).toContain('polygon')
    expect(transitionStyles({ effect: 'catpounce', progress: 0.2 }).previous.transform).toContain('rotate(')
    expect(transitionStyles({ effect: 'catpounce', progress: 0.8 }).current.opacity).toBeGreaterThan(0.5)
    expect(transitionStyles({ effect: 'glitch', progress: 0.5 }).current.maskImage).toContain('data:image/svg+xml')
    expect(transitionStyles({ effect: 'pullout', progress: 0 }).current.transform).toBe('scale(1.6000)')
    expect(transitionStyles({ effect: 'pullout', progress: 1 }).current.transform).toBe('scale(1.0000)')
    expect(transitionStyles({ effect: 'hexshatter', progress: 0.5 }).current.maskImage).toContain('data:image/svg+xml')
    expect(transitionStyles({ effect: 'vortex', progress: 0.5 }).current.transform).toContain('rotate(')
    expect(transitionStyles({ effect: 'shockwave', progress: 0.5 }).current.filter).toContain('brightness(')
    expect(transitionStyles({ effect: 'rainbowtrail', progress: 0.5 }).current.clipPath).toContain('inset(')
    expect(transitionStyles({ effect: 'catlaser', progress: 0.5 }).current.filter).toContain('drop-shadow(')
    expect(transitionStyles({ effect: 'wipeleft', progress: 0.5 }).current.clipPath).toBe('inset(0 0 0 50%)')
    expect(transitionStyles({ effect: 'wiperight', progress: 0.5 }).current.clipPath).toBe('inset(0 50% 0 0)')
    expect(transitionStyles({ effect: 'catlaser', progress: 0.5 }).current.clipPath).toContain('100% 100.0%, 50% 50.7%')
    // Clean p=0 endpoints on ripple/shockwave and spread band thresholds on cyberglitch.
    expect(evaluateShaderPixel('ripple', 0.5, 0.5, 0).mix).toBe(0)
    expect(evaluateShaderPixel('shockwave', 0.5, 0.5, 0).mix).toBe(0)
    let switchedAtMid = 0
    for (let band = 0; band < 20; band += 1) {
      if (evaluateCyberpunkPixel('cyberglitch', 0.5, (band + 0.5) / 20, 0.5).mix > 0.5) switchedAtMid += 1
    }
    expect(switchedAtMid).toBeGreaterThanOrEqual(8)
    expect(switchedAtMid).toBeLessThanOrEqual(13)
  })

  it('spins both sources while covering the frame and ends on normal incoming video', () => {
    const start = transitionStyles({ effect: 'spin', progress: 0 }, { width: 16, height: 9 })
    const middle = transitionStyles({ effect: 'spin', progress: 0.5 }, { width: 16, height: 9 })
    const end = transitionStyles({ effect: 'spin', progress: 1 }, { width: 16, height: 9 })
    expect(start.current).toMatchObject({ opacity: 0, transform: 'rotate(-360deg) scale(1)' })
    expect(end.current).toMatchObject({ opacity: 1, transform: 'rotate(0deg) scale(1)' })
    expect(middle.current.transform).toContain('rotate(-180deg)')
    expect(middle.previous.transform).toContain('rotate(180deg)')
    const quarter = transitionStyles({ effect: 'spin', progress: 0.25 }, { width: 16, height: 9 })
    expect(Number(quarter.current.transform?.match(/scale\(([^)]+)\)/)?.[1])).toBeGreaterThan(1)
  })
})
