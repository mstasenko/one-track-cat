import { describe, expect, it } from 'vitest'
import { estimatedFlashScratchBytes } from './export-space'
import type { ExportRequest } from '../types'

const baseRequest: ExportRequest = {
  outputPath: '/out.mp4',
  canvas: { width: 2560, height: 1440, fps: 60, fit: 'contain' },
  sources: [{
    id: 'src',
    metadata: {
      path: '/in.mp4', name: 'in.mp4', size: 1, modifiedAt: 1,
      duration: 60, width: 2560, height: 1440, fps: 60, videoCodec: 'hevc', hasAudio: true
    }
  }],
  segments: [{ id: 'seg', sourceId: 'src', sourceStart: 0, sourceEnd: 60 }],
  overlays: [],
  focusZooms: [{ id: 'z', start: 0, duration: 20, zoom: 2, focusX: 0.5, focusY: 0.5 }],
  upscale: { mode: 'turbo', scope: 'effects' }
}

describe('estimatedFlashScratchBytes native geometry scaling', () => {
  it.each([
    [1920, 1080, 135],
    [2560, 1440, 240],
    [2560, 1080, 180],
    [3440, 1440, 324],
    [3840, 2160, 510]
  ] as const)('scales scratch reserve by spatial windows for %dx%d (S=%d)', (width, height, s) => {
    // 20 s @ 60 fps = 1200 frames -> 76 calls -> maxGroups = 150 -> globalGroups = 3.
    const turboGroups = 5 * 3 + 25
    const baseGroups = 30 * 3
    const groupBytes = s * 128 * 1536 * 2 * 2
    const reserve = 16 * 1024 ** 3
    const src = baseRequest.sources[0]
    if (!src) throw new Error('missing fixture source')
    const req: ExportRequest = {
      ...baseRequest,
      canvas: { width, height, fps: 60, fit: 'contain' },
      sources: [{ ...src, metadata: { ...src.metadata, width, height } }]
    }
    expect(estimatedFlashScratchBytes(req)).toBe(turboGroups * groupBytes + reserve)
    expect(estimatedFlashScratchBytes({ ...req, upscale: { mode: 'base', scope: 'effects' } })).toBe(baseGroups * groupBytes + reserve)
  })

  it('counts every source frame of a 60 fps zoom: FlashVSR+ upscales all of them', () => {
    // 20 frames -> 2 calls -> maxGroups = 2 -> Turbo keeps 5 * 2 + 25 groups of S = 240 windows at 2560x1440.
    const twentyFrames: ExportRequest = { ...baseRequest, focusZooms: [{ id: 'z', start: 0, duration: 20 / 60, zoom: 2, focusX: 0.5, focusY: 0.5 }] }
    expect(estimatedFlashScratchBytes(twentyFrames)).toBe(35 * 240 * 128 * 1536 * 2 * 2 + 16 * 1024 ** 3)
  })

  it('requires zero scratch for single-call ranges or missing zooms', () => {
    expect(estimatedFlashScratchBytes({ ...baseRequest, focusZooms: [] })).toBe(0)
    expect(estimatedFlashScratchBytes({
      ...baseRequest,
      focusZooms: [{ id: 'short', start: 0, duration: 0.2, zoom: 2, focusX: 0.5, focusY: 0.5 }]
    })).toBe(0)
  })

  it('rejects unsupported spatial geometry and outdated native packs instead of falling back', () => {
    // M4: whole-video 2560x1080 -> 3840x1620 unsupported.
    expect(() => estimatedFlashScratchBytes({
      ...baseRequest,
      canvas: { width: 2560, height: 1080, fps: 60, fit: 'contain' },
      upscale: { mode: 'turbo', scope: 'all' }
    })).toThrow(/Whole-video FlashVSR\+/)

    // M4: invalid native 3840x2178 (short or long) throws instead of defaulting to 510 or 0.
    expect(() => estimatedFlashScratchBytes({
      ...baseRequest,
      canvas: { width: 3840, height: 2178, fps: 60, fit: 'contain' },
      focusZooms: [{ id: 'tiny', start: 0, duration: 0.2, zoom: 2, focusX: 0.5, focusY: 0.5 }]
    })).toThrow(/Whole-video FlashVSR\+/)
    expect(() => estimatedFlashScratchBytes({
      ...baseRequest,
      canvas: { width: 3840, height: 2178, fps: 60, fit: 'contain' }
    })).toThrow(/Whole-video FlashVSR\+/)

    // B4: older pack without nativeResolution cannot run or under-budget native zooms.
    expect(() => estimatedFlashScratchBytes(baseRequest, { nativeResolution: false }))
      .toThrow(/updated Upscale pack/)
  })
})
