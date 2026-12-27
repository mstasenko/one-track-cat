import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EditSession, Overlay } from '@shared/types'

const renderTextBitmapMock = vi.hoisted(() => vi.fn())
vi.mock('./text-render', () => ({ renderTextBitmap: renderTextBitmapMock }))

import { prepareExportRequest } from './export-request'

const baseSession: EditSession = {
  canvas: { width: 1920, height: 1080, fps: 60, fit: 'contain' },
  sources: [{
    id: 'src-1',
    playbackPath: '/video/clip.mp4',
    waveform: [],
    metadata: {
      path: '/video/clip.mp4', name: 'clip.mp4', size: 10_000_000, modifiedAt: 1,
      duration: 10, width: 1920, height: 1080, fps: 60, videoCodec: 'av1', hasAudio: true
    }
  }],
  segments: [{ id: 'seg-1', sourceId: 'src-1', sourceStart: 0, sourceEnd: 10 }],
  overlays: [],
  selectedOverlayId: null,
  marks: [],
  focusZooms: [],
  playhead: 0
}

class FakeImage {
  naturalWidth = 8000
  naturalHeight = 4000
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  set src(value: string) {
    queueMicrotask(() => {
      if (value.includes('broken')) this.onerror?.()
      else this.onload?.()
    })
  }
}

describe('prepareExportRequest', () => {
  const originalImage = globalThis.Image
  const originalOtc = window.otc
  const drawImage = vi.fn()
  const toDataURL = vi.fn(() => 'data:image/png;base64,RASTERIZED')
  let getContextSpy: { mockReturnValue: (value: CanvasRenderingContext2D | null) => unknown; mockRestore: () => void }
  let toDataUrlSpy: { mockRestore: () => void }

  beforeEach(() => {
    vi.clearAllMocks()
    globalThis.Image = FakeImage as unknown as typeof Image
    renderTextBitmapMock.mockResolvedValue({ dataUrl: 'data:image/png;base64,TEXT', x: 0, y: 0, anchorX: 0.5, anchorY: 0.5 })
    window.otc = { getSvgDataUrl: vi.fn((path: string) => Promise.resolve(`data:image/svg+xml;path=${path}`)) } as unknown as typeof window.otc
    getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage
    } as unknown as CanvasRenderingContext2D)
    toDataUrlSpy = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(toDataURL)
  })

  afterEach(() => {
    globalThis.Image = originalImage
    window.otc = originalOtc
    getContextSpy.mockRestore()
    toDataUrlSpy.mockRestore()
  })

  it('rasterizes SVG and text overlays, clamps oversized SVGs to 4096px, and passes audio/PNG through', async () => {
    const overlays: Overlay[] = [
      {
        id: 'audio-1', type: 'audio', name: 'Music', path: '/a.mp3', sourceIn: 0,
        start: 0, duration: 5, zIndex: 1, volume: 1
      },
      {
        id: 'png-1', type: 'image', name: 'Logo', path: '/logo.png',
        start: 0, duration: 5, zIndex: 2, x: 0, y: 0, width: 0.2, height: 0.2, opacity: 1
      },
      {
        id: 'svg-1', type: 'image', name: 'Sticker', path: '/sticker.SVG',
        start: 1, duration: 3, zIndex: 3, x: 0.1, y: 0.1, width: 0.3, height: 0.3, opacity: 1
      },
      {
        id: 'text-1', type: 'text', name: 'Title', text: 'Hello',
        start: 2, duration: 2, zIndex: 4, x: 0.1, y: 0.1, width: 0.5, height: 0.2, opacity: 1,
        fontFamily: 'Roboto', fontSize: 48, color: '#ffffff', outlineColor: '#000000',
        outlineWidth: 2, shadow: false, align: 'center'
      }
    ]
    const result = await prepareExportRequest({
      ...baseSession,
      overlays,
      videoTransitions: [{
        id: 'vt-1', start: 0, duration: 2,
        into: { effect: 'fade', duration: 5 },
        out: { effect: 'fade', duration: 5 }
      }]
    }, '/out/final.mp4')

    expect(result.outputPath).toBe('/out/final.mp4')
    expect(result.overlays).toHaveLength(4)
    expect(result.overlays[0]).toBe(overlays[0])
    expect(result.overlays[1]).toBe(overlays[1])
    expect(result.overlays[2]).toMatchObject({ id: 'svg-1', renderedImageDataUrl: 'data:image/png;base64,RASTERIZED' })
    expect(result.overlays[3]).toMatchObject({ id: 'text-1', renderedTextBitmap: { dataUrl: 'data:image/png;base64,TEXT' } })
    // 8000x4000 SVG is clamped proportionally to 4096x2048.
    expect(drawImage).toHaveBeenCalledWith(expect.any(FakeImage), 0, 0, 4096, 2048)
    expect((result.videoTransitions?.[0]?.into?.duration ?? 0) + (result.videoTransitions?.[0]?.out?.duration ?? 0))
      .toBeLessThanOrEqual(2)
  })

  it('zeroes the temporary SVG rasterization canvas backing store after toDataURL', async () => {
    const seen = new Set<HTMLCanvasElement>()
    getContextSpy.mockRestore()
    getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      seen.add(this)
      return { drawImage } as unknown as CanvasRenderingContext2D
    })
    const svgOverlay: Overlay = {
      id: 'svg-z', type: 'image', name: 'Sticker', path: '/sticker.svg',
      start: 0, duration: 2, zIndex: 1, x: 0, y: 0, width: 0.2, height: 0.2, opacity: 1
    }
    await prepareExportRequest({ ...baseSession, overlays: [svgOverlay] }, '/out/z.mp4')
    expect(seen.size).toBe(1)
    for (const c of seen) expect([c.width, c.height]).toEqual([0, 0])
  })

  it('rejects when an SVG image fails to load or 2D canvas rendering is unavailable', async () => {
    const svgOverlay: Overlay = {
      id: 'svg-bad', type: 'image', name: 'Broken', path: '/broken.svg',
      start: 0, duration: 2, zIndex: 1, x: 0, y: 0, width: 0.5, height: 0.5, opacity: 1
    }
    await expect(prepareExportRequest({ ...baseSession, overlays: [svgOverlay] }, '/out/a.mp4'))
      .rejects.toThrow('The SVG image could not be loaded')

    getContextSpy.mockReturnValue(null)
    await expect(prepareExportRequest({
      ...baseSession,
      overlays: [{ ...svgOverlay, path: '/valid.svg' }]
    }, '/out/b.mp4')).rejects.toThrow('Canvas image renderer is unavailable')
  })

  it('releases already-rendered avatar temp files when a later overlay fails during export preparation', async () => {
    const releaseRendered = vi.fn().mockResolvedValue(undefined)
    window.otc = {
      getSvgDataUrl: vi.fn((path: string) => Promise.resolve(`data:image/svg+xml;path=${path}`)),
      avatar: { releaseRendered }
    } as unknown as typeof window.otc
    const avatarModule = await import('./avatar-overlay')
    const renderSpy = vi.spyOn(avatarModule, 'renderAvatarToWebm').mockResolvedValueOnce('/tmp/rendered-1.webm')
    const overlays: Overlay[] = [
      {
        id: 'avatar-1', type: 'avatar', name: 'Cat 1', path: 'builtin:tilly',
        start: 0, duration: 2, zIndex: 1, x: 0.6, y: 0.6, width: 0.3, height: 0.3, opacity: 1,
        avatar: {
          hat: 'none', glasses: 'none', neckwear: 'none', pet: 'none', desk: 'gaming', lighting: 'studio',
          expressionStrength: 1, headMotion: 1, pawReactivity: 1, fluffiness: 1
        }
      },
      {
        id: 'svg-bad', type: 'image', name: 'Broken', path: '/broken.svg',
        start: 0, duration: 2, zIndex: 2, x: 0, y: 0, width: 0.5, height: 0.5, opacity: 1
      }
    ]
    try {
      await expect(prepareExportRequest({ ...baseSession, overlays }, '/out/c.mp4', { materializeAvatars: true }))
        .rejects.toThrow('The SVG image could not be loaded')
      expect(releaseRendered).toHaveBeenCalledWith(['/tmp/rendered-1.webm'])
    } finally {
      renderSpy.mockRestore()
    }
  })

  it('skips disjoint visual overlays for previewRange while keeping overlapping visuals and all audio', async () => {
    const avatarModule = await import('./avatar-overlay')
    const renderSpy = vi.spyOn(avatarModule, 'renderAvatarToWebm').mockResolvedValue('/tmp/rendered-in.webm')
    const baseAvatar = {
      type: 'avatar' as const, name: 'Cat', path: 'builtin:tilly', zIndex: 1,
      x: 0.6, y: 0.6, width: 0.3, height: 0.3, opacity: 1,
      avatar: {
        hat: 'none' as const, glasses: 'none' as const, neckwear: 'none' as const, pet: 'none' as const,
        desk: 'gaming' as const, lighting: 'studio' as const,
        expressionStrength: 1, headMotion: 1, pawReactivity: 1, fluffiness: 1
      }
    }
    const overlays: Overlay[] = [
      { id: 'audio-off', type: 'audio', name: 'Music', path: '/a.mp3', sourceIn: 0, start: 0, duration: 2, zIndex: 0, volume: 1 },
      { ...baseAvatar, id: 'avatar-before', start: 0, duration: 3 }, // touching at 3.0 -> skipped
      { ...baseAvatar, id: 'avatar-in', start: 4, duration: 2 },
      { id: 'svg-after', type: 'image', name: 'Sticker', path: '/after.svg', start: 6, duration: 2, zIndex: 2, x: 0, y: 0, width: 0.2, height: 0.2, opacity: 1 }
    ]
    try {
      const result = await prepareExportRequest(
        { ...baseSession, overlays },
        '/out/preview.mp4',
        { materializeAvatars: true, previewRange: [3, 6] }
      )
      expect(result.overlays.map((item) => item.id)).toEqual(['audio-off', 'avatar-in'])
      expect(renderSpy).toHaveBeenCalledTimes(1)
      expect(renderSpy.mock.calls[0]?.[0].id).toBe('avatar-in')
      expect(window.otc.getSvgDataUrl).not.toHaveBeenCalled()
    } finally {
      renderSpy.mockRestore()
    }
  })
})
