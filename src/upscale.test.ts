import { describe, expect, it } from 'vitest'
import {
  flashWorkingGeometry, isRifeAxisSupported, isRifeGeometrySupported,
  timelineCutFrames, upscalePlan, upscaleRenderRequest, isFlashSpatialSupported
} from './upscale'
import type { ExportRequest } from './types'

describe('FlashVSR+ enhancement planning', () => {
  const zoom = { id: 'zoom', start: 2, duration: 3, zoom: 2 as const, focusX: 0.5, focusY: 0.5 }
  const source4k: ExportRequest['sources'][number] = {
    id: '4k', metadata: { path: '/4k.mp4', name: '4k.mp4', size: 1, modifiedAt: 1,
      duration: 40, width: 3840, height: 2160, fps: 60, videoCodec: 'hevc', hasAudio: true }
  }
  const short = { width: 1080, height: 1920, fps: 60, fit: 'cover' as const }
  const clip = { id: 'clip', sourceId: '4k', sourceStart: 0, sourceEnd: 40 }
  const timeline = { sources: [source4k], segments: [clip] }

  it.each([30, 50, 50.426654053916, 59, 59.000001, 59.94, 60, 120])('uses the inclusive 59 fps eligibility rule at %s fps', (fps) => {
    const plan = upscalePlan({ ...short, fps })
    expect(plan.interpolate).toBe(fps <= 59)
    expect(plan.canvas.fps).toBe(fps <= 59 ? 60 : fps)
  })

  it('checks used clips, not the first clip or unused imports, and accounts for slow motion', () => {
    const low = { ...source4k, id: 'low', metadata: { ...source4k.metadata, fps: 30 } }
    const sources = [source4k, low]
    expect(upscalePlan(short, 'turbo', [], { ...timeline, sources }).interpolate).toBe(false)
    const mixed = { sources, segments: [...timeline.segments, { ...clip, id: 'next', sourceId: 'low' }] }
    const plan = upscalePlan(short, 'turbo', [], mixed)
    expect(plan.interpolate).toBe(true)
    expect(plan.canvas.fps).toBe(60)
    expect(plan.interpolationRanges).toEqual([[40, 80]])
    expect(upscalePlan(short, 'turbo', [], { sources: [], segments: [] }).interpolate).toBe(false)
    const slow = { ...timeline, segments: [{ ...clip, playbackRate: 0.5 as const }] }
    expect(upscalePlan(short, 'turbo', [], slow).interpolationRanges).toEqual([[0, 80]])
    const frozen = { ...timeline, segments: [{ ...clip, kind: 'freeze' as const, sourceTime: 0, duration: 2 }] }
    expect(upscalePlan(short, 'turbo', [], frozen).interpolate).toBe(false)
  })

  it.each(['turbo', 'base'] as const)('limits a 4K-source Short to its close-ups in %s mode', (mode) => {
    const plan = upscalePlan(short, mode, [zoom, { ...zoom, start: 9 }], timeline)
    expect(plan).toMatchObject({ spatial: true, spatialRanges: [[2, 5], [9, 12]], mode,
      canvas: { width: 2160, height: 3840, fps: 60 } })
    expect(isFlashSpatialSupported(plan)).toBe(true)
    expect(upscalePlan(short, mode, [], timeline).spatial).toBe(false)
  })

  it('does not upscale an unchanged area highlighted by a circle', () => {
    const circle = { ...zoom, mode: 'circle' as const }
    const native = { width: 3840, height: 2160, fps: 60, fit: 'contain' as const }
    expect(upscalePlan(native, 'turbo', [circle]).spatial).toBe(false)
    expect(upscalePlan(short, 'turbo', [circle], timeline).spatial).toBe(false)
    expect(upscalePlan(native, 'turbo', [circle, zoom]).spatialRanges).toEqual([[2, 5]])
  })

  it('does not mistake a low-resolution inserted clip for 4K footage', () => {
    const low = { ...source4k, id: 'low', metadata: { ...source4k.metadata, width: 1920, height: 1080 } }
    const sources = [source4k, low]
    // An unused imported source must not change the plan.
    expect(upscalePlan(short, 'turbo', [zoom], { ...timeline, sources }).spatialRanges).toEqual([[2, 5]])
    const mixed = { sources, segments: [...timeline.segments, { id: 'low-clip', sourceId: 'low', sourceStart: 0, sourceEnd: 10 }] }
    expect(upscalePlan(short, 'turbo', [zoom], mixed).spatialRanges).toBeUndefined()
    expect(upscalePlan(short, 'turbo', [zoom], mixed).spatial).toBe(true)
    expect(upscalePlan(short, 'turbo', [zoom], { sources, segments: [] }).spatialRanges).toBeUndefined()
    expect(upscalePlan(short, 'turbo', [zoom], { sources: [], segments: timeline.segments }).spatialRanges).toBeUndefined()
  })

  it.each([[3840, 2160], [2160, 3840]])('enhances only close-ups on a native %dx%d timeline', (width, height) => {
    const canvas = { width, height, fps: 60, fit: 'contain' as const }
    const plan = upscalePlan(canvas, 'base', [zoom, { ...zoom, start: 5 }, { ...zoom, start: 9 }])
    expect(plan).toMatchObject({ spatial: true, interpolate: false, mode: 'base', spatialRanges: [[2, 8], [9, 12]] })
    expect(plan.canvas).toEqual(canvas)
    expect(isFlashSpatialSupported(plan)).toBe(true)
    expect(upscalePlan(canvas).spatial).toBe(false)
  })

  it('still enhances the whole video below 4K and never shrinks a larger canvas', () => {
    const below = upscalePlan({ width: 1920, height: 1080, fps: 30, fit: 'contain' }, 'turbo', [zoom])
    expect(below.spatial).toBe(true)
    expect(below.spatialRanges).toBeUndefined()
    const above = upscalePlan({ width: 7680, height: 4320, fps: 60, fit: 'contain' }, 'turbo', [zoom])
    expect(above.spatial).toBe(false)
    expect(above.canvas.width).toBe(7680)
  })

  it('drops empty sub-frame ranges and joins ranges separated by no source frame', () => {
    const canvas = { width: 3840, height: 2160, fps: 60, fit: 'contain' as const }
    expect(upscalePlan(canvas, 'turbo', [{ ...zoom, start: 0.001, duration: 0.001 }]).spatial).toBe(false)
    const plan = upscalePlan(canvas, 'turbo', [{ ...zoom, start: 0, duration: 0.095 }, { ...zoom, start: 0.098, duration: 0.202 }])
    expect(plan.spatialRanges).toEqual([[0, 0.3]])
    expect(isFlashSpatialSupported(upscalePlan({ ...canvas, height: 2880 }, 'turbo', [zoom]))).toBe(false)
  })
  it('defaults spatial work to Turbo without changing the 4K landscape plan', () => {
    const plan = upscalePlan({ width: 1920, height: 1080, fps: 30, fit: 'contain' })
    expect(plan.mode).toBe('turbo')
    expect(plan.spatial).toBe(true)
    expect(plan.canvas).toMatchObject({ width: 3840, height: 2160, fps: 60 })
    expect(isFlashSpatialSupported(plan)).toBe(true)
  })

  it('preserves an explicitly selected Base mode', () => {
    const plan = upscalePlan({ width: 1920, height: 1080, fps: 60, fit: 'contain' }, 'base')
    expect(plan.mode).toBe('base')
    expect(isFlashSpatialSupported(plan)).toBe(true)
  })

  it('enhances the current Short to portrait 4K60 without cropping or stretching it', () => {
    const plan = upscalePlan({ width: 1080, height: 1920, fps: 30.000845094228005, fit: 'cover' }, 'base')
    expect(plan.spatial).toBe(true)
    expect(plan.canvas).toMatchObject({ width: 2160, height: 3840, fps: 60 })
    expect(plan.mode).toBe('base')
    expect(isFlashSpatialSupported(plan)).toBe(true)
  })

  it.each([[1440, 1080], [1920, 800]])('still rejects an unsupported %dx%d spatial aspect ratio', (width, height) => {
    const plan = upscalePlan({ width, height, fps: 30, fit: 'contain' })
    expect(isFlashSpatialSupported(plan)).toBe(false)
  })

  it.each([30, 50.426654053916, 51.06664065180121, 56.88029616158317])('converts %s fps to 60 without spatial upscaling', (fps) => {
    const plan = upscalePlan({ width: 3840, height: 2160, fps, fit: 'contain' })
    expect(plan.spatial).toBe(false)
    expect(plan.interpolate).toBe(true)
    expect(plan.canvas.fps).toBe(60)
  })

  it('renders RIFE-only conversion at 60 fps and marks gaps without changing project state', () => {
    const canvas = { width: 3840, height: 2160, fps: 50.426654053916, fit: 'contain' as const }
    const request = { ...timeline, canvas, outputPath: '/output.mp4' } as ExportRequest
    request.sources = [{ ...source4k, metadata: { ...source4k.metadata, fps: canvas.fps } }]
    const plan = upscalePlan(canvas, 'turbo', [], request)
    expect(plan.interpolationRanges).toEqual([[0, 40]])
    expect(upscaleRenderRequest(request, plan).canvas.fps).toBe(60)
    expect(request.canvas.fps).toBe(canvas.fps)
    // Flash must never upscale 60 images when only 24 original images exist.
    const spatial = upscalePlan({ ...canvas, width: 1920, height: 1080 })
    expect(upscaleRenderRequest(request, spatial)).toBe(request)
    expect(upscaleRenderRequest(request, { ...plan, interpolate: false })).toBe(request)
  })

  it('does not lower a faster canvas when filling a slower inserted clip', () => {
    const canvas = { width: 3840, height: 2160, fps: 120, fit: 'contain' as const }
    const sources = [{ ...source4k, metadata: { ...source4k.metadata, fps: 30 } }]
    const plan = upscalePlan(canvas, 'turbo', [], { ...timeline, sources })
    expect(plan.interpolate).toBe(true)
    expect(plan.canvas.fps).toBe(120)
    expect(plan.interpolationRanges).toEqual([[0, 40]])
  })

  it('does not require Flash geometry for RIFE-only work', () => {
    const plan = upscalePlan({ width: 2160, height: 3840, fps: 30, fit: 'contain' })
    expect(plan.spatial).toBe(false)
    expect(plan.interpolate).toBe(true)
    expect(isFlashSpatialSupported(plan)).toBe(true)
  })

  it('does not falsely mark a 59.94 fps clip for interpolation when another clip has slow motion', () => {
    const ntsc = { ...source4k, id: 'ntsc', metadata: { ...source4k.metadata, fps: 59.94 } }
    const slow = { ...source4k, id: 'slow', metadata: { ...source4k.metadata, fps: 30 } }
    const plan = upscalePlan({ width: 2560, height: 1440, fps: 60, fit: 'contain' }, 'turbo', [], {
      sources: [ntsc, slow],
      segments: [
        { id: 'c1', sourceId: 'ntsc', sourceStart: 0, sourceEnd: 40 },
        { id: 'c2', sourceId: 'slow', sourceStart: 0, sourceEnd: 10 }
      ]
    }, 'effects')
    expect(plan.interpolate).toBe(true)
    expect(plan.interpolationRanges).toEqual([[40, 50]])
  })

  it('supports explicit interpolate and effects scopes across resolutions, zooms, and slow-mo', () => {
    const below4k = { width: 1920, height: 1080, fps: 30, fit: 'contain' as const }
    const interp = upscalePlan(below4k, 'turbo', [zoom], undefined, 'interpolate')
    expect(interp).toMatchObject({ spatial: false, interpolate: true, canvas: { width: 1920, height: 1080, fps: 60 } })
    expect(interp.spatialRanges).toBeUndefined()
    expect(isFlashSpatialSupported(interp)).toBe(true)

    const slowMo = { sources: [source4k], segments: [{ ...clip, playbackRate: 0.5 as const }] }
    const slowPlan = upscalePlan({ width: 1920, height: 1080, fps: 60, fit: 'contain' }, 'turbo', [zoom], slowMo, 'interpolate')
    expect(slowPlan).toMatchObject({ spatial: false, interpolate: true, interpolationRanges: [[0, 80]], canvas: { width: 1920, height: 1080, fps: 60 } })

    const odd = upscalePlan({ width: 1440, height: 1080, fps: 30, fit: 'contain' }, 'turbo', [], undefined, 'interpolate')
    expect(odd).toMatchObject({ spatial: false, interpolate: true, canvas: { width: 1440, height: 1080, fps: 60 } })
    expect(isFlashSpatialSupported(odd)).toBe(true)

    const noNeed = upscalePlan({ width: 1920, height: 1080, fps: 60, fit: 'contain' }, 'turbo', [zoom], undefined, 'interpolate')
    expect(noNeed).toMatchObject({ spatial: false, interpolate: false, canvas: { width: 1920, height: 1080, fps: 60 } })

    const effectsZoom = upscalePlan(below4k, 'base', [zoom, { ...zoom, mode: 'circle' as const, start: 8 }], slowMo, 'effects')
    expect(effectsZoom).toMatchObject({
      spatial: true, interpolate: true, mode: 'base', spatialRanges: [[2, 5]], interpolationRanges: [[0, 80]],
      canvas: { width: 1920, height: 1080, fps: 60 }
    })
    expect(isFlashSpatialSupported(effectsZoom)).toBe(true)
    const effects1440 = upscalePlan({ width: 2560, height: 1440, fps: 30, fit: 'contain' }, 'turbo', [zoom], undefined, 'effects')
    expect(effects1440).toMatchObject({ spatial: true, interpolate: true, spatialRanges: [[2, 5]], canvas: { width: 2560, height: 1440, fps: 60 } })
    expect(isFlashSpatialSupported(effects1440)).toBe(true)
    const effectsNoZoom = upscalePlan(below4k, 'turbo', [{ ...zoom, mode: 'circle' as const }], slowMo, 'effects')
    expect(effectsNoZoom).toMatchObject({
      spatial: false, interpolate: true, interpolationRanges: [[0, 80]],
      canvas: { width: 1920, height: 1080, fps: 60 }
    })
    expect(effectsNoZoom.spatialRanges).toBeUndefined()
    const effectsOdd = upscalePlan({ width: 1440, height: 1080, fps: 30, fit: 'contain' }, 'turbo', [zoom], undefined, 'effects')
    expect(effectsOdd).toMatchObject({ spatial: true, clipResolutionFlash: true, canvas: { width: 1440, height: 1080, fps: 60 } })
    expect(isFlashSpatialSupported(effectsOdd)).toBe(true)

    const ultrawide = upscalePlan({ width: 2560, height: 1080, fps: 30, fit: 'contain' }, 'turbo', [zoom], undefined, 'effects')
    expect(ultrawide).toMatchObject({ spatial: true, clipResolutionFlash: true, canvas: { width: 2560, height: 1080, fps: 60 } })
    expect(isFlashSpatialSupported(ultrawide)).toBe(true)
    expect(isFlashSpatialSupported(upscalePlan({ width: 2560, height: 1080, fps: 30, fit: 'contain' }, 'turbo', [zoom], undefined, 'all'))).toBe(false)

    const uw3440 = upscalePlan({ width: 3440, height: 1440, fps: 60, fit: 'contain' }, 'turbo', [zoom], undefined, 'effects')
    expect(uw3440).toMatchObject({ spatial: true, clipResolutionFlash: true, canvas: { width: 3440, height: 1440, fps: 60 } })
    expect(isFlashSpatialSupported(uw3440)).toBe(true)

    // 4K-source Short default keeps 2160x3840 exact UHD (no clipResolutionFlash).
    const shortDefault = upscalePlan(short, 'turbo', [zoom], timeline)
    expect(shortDefault.clipResolutionFlash).toBeUndefined()
    expect(shortDefault.canvas).toMatchObject({ width: 2160, height: 3840 })

    // flashWorkingGeometry boundaries mirroring native makeFlashGeometry.
    expect(flashWorkingGeometry(1920, 1080)).toEqual({ visibleWidth: 1920, visibleHeight: 1080, workingWidth: 1920, workingHeight: 1152, spatialWindows: 135 })
    expect(flashWorkingGeometry(1080, 1920)).toEqual({ visibleWidth: 1920, visibleHeight: 1080, workingWidth: 1920, workingHeight: 1152, spatialWindows: 135 })
    expect(flashWorkingGeometry(2560, 1440)?.spatialWindows).toBe(240)
    expect(flashWorkingGeometry(2560, 1080)?.spatialWindows).toBe(180)
    expect(flashWorkingGeometry(3440, 1440)?.spatialWindows).toBe(324)
    expect(flashWorkingGeometry(3840, 2160)?.spatialWindows).toBe(510)
    expect(flashWorkingGeometry(2304, 2304)?.spatialWindows).toBe(324)
    expect(flashWorkingGeometry(126, 126)?.workingWidth).toBe(128)
    expect(flashWorkingGeometry(128, 128)?.spatialWindows).toBe(1)
    expect(flashWorkingGeometry(130, 130)?.workingWidth).toBe(256)
    expect(flashWorkingGeometry(2, 2)?.spatialWindows).toBe(1)
    expect(flashWorkingGeometry(3840, 2176)?.spatialWindows).toBe(510)
    expect(flashWorkingGeometry(3840, 2178)).toBeUndefined()
    expect(flashWorkingGeometry(3842, 2160)).toBeUndefined()
    expect(flashWorkingGeometry(0, 1080)).toBeUndefined()
    expect(flashWorkingGeometry(1921, 1080)).toBeUndefined()
    expect(flashWorkingGeometry(2816, 2816)?.spatialWindows).toBe(484)
    expect(flashWorkingGeometry(2944, 2944)).toBeUndefined()

    // B5: clipped-away tolerance zoom on a 2s 30fps 4K Short yields no spatial work.
    const short2s = {
      sources: [{ ...source4k, metadata: { ...source4k.metadata, duration: 2 } }],
      segments: [{ id: 'c', sourceId: '4k', sourceStart: 0, sourceEnd: 2 }]
    }
    const short30 = { width: 1080, height: 1920, fps: 30, fit: 'cover' as const }
    const vanished = upscalePlan(short30, 'turbo', [{ ...zoom, start: 1.999, duration: 0.00105 }], short2s)
    expect(vanished.spatial).toBe(false)
    expect(vanished.spatialRanges).toBeUndefined()
    const exactEnd = upscalePlan(short30, 'turbo', [{ ...zoom, start: 2, duration: 0.5 }], short2s)
    expect(exactEnd.spatial).toBe(false)
    const lastFrame = upscalePlan(short30, 'turbo', [{ ...zoom, start: 1.95, duration: 0.05 }], short2s)
    expect(lastFrame.spatial).toBe(true)
    expect(lastFrame.spatialRanges).toEqual([[59 / 30, 60 / 30]])

    // H1: RIFE REFLECT pad requires (32 - d % 32) % 32 < d independently per axis.
    expect(isRifeAxisSupported(2)).toBe(false)
    expect(isRifeAxisSupported(16)).toBe(false)
    expect(isRifeAxisSupported(18)).toBe(true)
    expect(isRifeAxisSupported(32)).toBe(true)
    expect(isRifeGeometrySupported(16, 128)).toBe(false)
    expect(isRifeGeometrySupported(128, 2)).toBe(false)
    expect(isRifeGeometrySupported(18, 18)).toBe(true)
  })

  it('runs RIFE only to add frames, never in place of real 60 fps frames', () => {
    // FlashVSR+ upscales every source frame; RIFE only adds frames for a slower clip or slow motion.
    const zoom60 = upscalePlan({ width: 16, height: 128, fps: 60, fit: 'contain' }, 'turbo',
      [{ ...zoom, start: 0, duration: 3 / 60 }], undefined, 'effects')
    expect(zoom60.spatial).toBe(true)
    expect(zoom60.interpolate).toBe(false)
    const whole60 = upscalePlan({ width: 1920, height: 1080, fps: 60, fit: 'contain' }, 'turbo', [], timeline)
    expect(whole60.spatial).toBe(true)
    expect(whole60.interpolate).toBe(false)

    const slowMo = { sources: [source4k], segments: [{ ...clip, playbackRate: 0.5 as const }] }
    const slowPlan = upscalePlan({ width: 1920, height: 1080, fps: 60, fit: 'contain' }, 'turbo', [], slowMo)
    expect(slowPlan.interpolationRanges).toEqual([[0, 80]])
    expect(slowPlan.interpolate).toBe(true)
    expect(upscalePlan({ width: 1920, height: 1080, fps: 30, fit: 'contain' }).interpolate).toBe(true)
    expect(timelineCutFrames({ segments: [
      { id: 'a', sourceId: 's', sourceStart: 0, sourceEnd: 2 },
      { id: 'b', sourceId: 's', sourceStart: 5, sourceEnd: 7 }
    ] }, 4, 60)).toEqual([120])
  })
})
