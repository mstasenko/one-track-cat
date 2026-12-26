import { describe, expect, it, vi } from 'vitest'
import type { AvatarPet, EditSession } from '@shared/types'
import { defaultAvatarSettings } from '@shared/avatar-types'
import { avatarRenderRevision } from '@shared/cache-revisions'
import {
  applyAvatarPreview,
  avatarDiskCacheKey,
  avatarFullPreviewKey,
  avatarRenderKey,
  avatarTimelineKey,
  clearAvatarRendererCache,
  compactCacheKey,
  defaultAvatarOverlay,
  droneRoamDiskCacheKey,
  hydrateCachedAvatarPreview,
  isPersistedAvatarPath,
  renderAvatarToWebm
} from './avatar-overlay'
import { prepareExportRequest } from './export-request'
import { getAppliedAvatarPreview, setAppliedAvatarPreview } from './avatar-preview-cache'
import * as avatarWebgl from '../avatar/webgl'

function makeSession(duration = 12): EditSession {
  return {
    canvas: { width: 1920, height: 1080, fps: 30, fit: 'contain' },
    sources: [{
      id: 'source-1',
      playbackPath: 'media:///main.mp4',
      waveform: [0.1, 0.2],
      metadata: {
        path: '/tmp/main.mp4', name: 'main.mp4', size: 1000, modifiedAt: 100,
        duration, width: 1920, height: 1080, fps: 30, videoCodec: 'h264', hasAudio: true
      }
    }],
    segments: [{ id: 'seg-1', sourceId: 'source-1', sourceStart: 0, sourceEnd: duration }],
    overlays: [],
    selectedOverlayId: null,
    playhead: 0,
    marks: [],
    focusZooms: []
  }
}

describe('avatar persistent disk cache renderer flow', () => {
  it('reuses persistent disk cache, enforces key exactness, skips degraded AI persistence, and survives first AI download', async () => {
    const session = makeSession()
    const avatar = {
      ...defaultAvatarOverlay(session, '/tmp/tilly.jpg'),
      duration: 0.25,
      avatar: { ...defaultAvatarSettings, speechMode: 'standard' as const }
    }
    const prevWindow = (globalThis as unknown as { window?: unknown }).window
    const prevDocument = (globalThis as unknown as { document?: unknown }).document
    const tKey = avatarTimelineKey(session, avatar.start, avatar.duration, 'standard')
    const diskKey = avatarDiskCacheKey(tKey, avatar, 512, 512, 24, 0.42)
    const lookupCached = vi.fn().mockResolvedValue('/cache/persisted.webm')
    const storeCached = vi.fn().mockResolvedValue('/cache/stored.webm')
    const pinPreview = vi.fn().mockResolvedValue(true)
    const releaseRendered = vi.fn().mockResolvedValue(undefined)
    const analyze = vi.fn().mockResolvedValue({ sampleRate: 16000, speechFrames: [], motion: { fps: 25, width: 96, frames: [] } })
    const encodeStart = vi.fn().mockResolvedValue('enc-1')
    const encodeFinish = vi.fn().mockResolvedValue('/tmp/raw.webm')
    const webglSpy = vi.spyOn(avatarWebgl, 'createAvatarRenderer').mockResolvedValue({
      cat: null, isContextLost: () => false, setPhoto: vi.fn(), draw: vi.fn(), drawPrepared: vi.fn(),
      relight: vi.fn(), readPixelsRgba: vi.fn(), readPixelsRgbaView: vi.fn((w = 512, h = 512) => new Uint8Array(w * h * 4)),
      dispose: vi.fn()
    })
    ;(globalThis as unknown as { document: unknown }).document = { createElement: () => ({ width: 0, height: 0 }) }
    ;(globalThis as unknown as { window: unknown }).window = {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      otc: {
        getPathUrl: vi.fn((p: string) => Promise.resolve(`media://${p}`)),
        avatar: {
          defaults: vi.fn().mockResolvedValue({ photoPath: '/tmp/tilly.jpg', coatPath: '/tmp/coat.png' }),
          analyze, encodeStart, encodeFrame: vi.fn().mockResolvedValue(undefined), encodeFinish,
          encodeCancel: vi.fn().mockResolvedValue(undefined),
          pinPreview, releaseRendered, lookupCached, storeCached
        }
      }
    }
    try {
      clearAvatarRendererCache()
      const h1 = await hydrateCachedAvatarPreview(avatar, session)
      const h2 = await hydrateCachedAvatarPreview(avatar, session)
      expect(h1?.path).toBe('/cache/persisted.webm')
      expect(h2?.path).toBe('/cache/persisted.webm')
      expect(lookupCached).toHaveBeenCalledTimes(1)
      expect(lookupCached).toHaveBeenCalledWith(diskKey, { inputPaths: ['/tmp/tilly.jpg', '/tmp/main.mp4'], includeAiStamp: false })
      expect(analyze).not.toHaveBeenCalled()
      expect(encodeStart).not.toHaveBeenCalled()
      expect(pinPreview).toHaveBeenCalledWith('/cache/persisted.webm')
      expect(isPersistedAvatarPath('/cache/persisted.webm')).toBe(true)

      clearAvatarRendererCache()
      const exported = await prepareExportRequest({ ...session, overlays: [avatar] }, '/tmp/out.mp4', { materializeAvatars: true })
      expect(exported.overlays[0]?.type === 'avatar' && exported.overlays[0].renderedVideoPath).toBe('/cache/persisted.webm')
      expect(analyze).not.toHaveBeenCalled()
      clearAvatarRendererCache()
      expect(releaseRendered).not.toHaveBeenCalled()

      const applied = await applyAvatarPreview(avatar, session)
      expect(lookupCached).toHaveBeenCalledTimes(2)
      expect(encodeStart).toHaveBeenCalledTimes(1)
      expect(storeCached).toHaveBeenCalledWith(diskKey, '/tmp/raw.webm', { inputPaths: ['/tmp/tilly.jpg', '/tmp/main.mp4'], includeAiStamp: false })
      expect(applied.path).toBe('/cache/stored.webm')
      expect(applied.persisted).toBe(true)

      expect(avatarTimelineKey(session, 0, 1, 'ai')).not.toBe(avatarTimelineKey(session, 0, 1.0004, 'ai'))
      expect(await compactCacheKey('a'.repeat(13_000))).toMatch(/^sha256:[a-f0-9]{64}$/u)
      const fullBox = { x: 0, y: 0, width: 1, height: 1, pixelWidth: 540, pixelHeight: 960 }
      expect(droneRoamDiskCacheKey('t', { ...avatar, x: 0.35 }, fullBox, { width: 1080, height: 1920 }, 12, 100, 10))
        .not.toBe(droneRoamDiskCacheKey('t', { ...avatar, x: 0.40 }, fullBox, { width: 1080, height: 1920 }, 12, 100, 10))

      const aiAvatar = { ...avatar, avatar: { ...avatar.avatar, speechMode: 'ai' as const } }
      const aiStatus = vi.fn().mockResolvedValueOnce({
        runtimeAvailable: true, modelsInstalled: false, missingBytes: 10, separatorAvailable: false, message: ''
      })
      Object.assign(window.otc.avatar ?? {}, { aiStatus })
      clearAvatarRendererCache()
      expect(await hydrateCachedAvatarPreview(aiAvatar, session)).toBeNull()
      expect(lookupCached).toHaveBeenCalledTimes(2)
      storeCached.mockClear()
      aiStatus.mockResolvedValue({ runtimeAvailable: false, modelsInstalled: false, missingBytes: 0, separatorAvailable: false, message: '' })
      expect(await renderAvatarToWebm(aiAvatar, session, { forceRender: true })).toBe('/tmp/raw.webm')
      expect(storeCached).not.toHaveBeenCalled()

      const baseNarration = {
        id: 'n1', type: 'audio' as const, name: 'Narration', path: '/tmp/n.wav',
        start: 0, duration: 1, zIndex: 1, sourceIn: 0, volume: 1,
        narration: { enabled: true, draftId: 'd1', voiceId: 'original' }
      }
      expect(avatarTimelineKey({ ...session, overlays: [{ ...baseNarration, start: 9.9994999 }] }, 0, 10, 'ai'))
        .not.toBe(avatarTimelineKey({ ...session, overlays: [{ ...baseNarration, start: 9.9995001 }] }, 0, 10, 'ai'))

      const startAiDownload = vi.fn().mockResolvedValue(undefined)
      aiStatus.mockResolvedValue({ runtimeAvailable: true, modelsInstalled: false, missingBytes: 20_000_000, separatorAvailable: false, message: '' })
      Object.assign(window.otc.avatar ?? {}, {
        startAiDownload, cancelAiDownload: vi.fn().mockResolvedValue(undefined), subscribeAiDownload: () => () => undefined
      })
      clearAvatarRendererCache()
      const firstAi = await applyAvatarPreview(aiAvatar, session)
      expect(startAiDownload).toHaveBeenCalledTimes(1)
      expect(firstAi.path).toBe('/tmp/raw.webm')
    } finally {
      clearAvatarRendererCache()
      webglSpy.mockRestore()
      ;(globalThis as unknown as { window: unknown }).window = prevWindow
      ;(globalThis as unknown as { document: unknown }).document = prevDocument
    }
  })

  it('does not reuse a cat render of a span over two minutes or a drone roam render stored by the previous revision', async () => {
    const session = makeSession(160)
    const avatar = {
      ...defaultAvatarOverlay(session, '/tmp/tilly.jpg'), start: 0, duration: 150,
      avatar: { ...defaultAvatarSettings, speechMode: 'standard' as const }
    }
    const atVersion = (key: string, v: number): string => JSON.stringify({ ...JSON.parse(key) as object, v })
    const current = avatarFullPreviewKey(session, avatar)
    const previous = avatarRenderRevision - 1
    const disk = new Map([[atVersion(current, previous), '/cache/previous.webm']])
    const prevWindow = (globalThis as unknown as { window?: unknown }).window
    ;(globalThis as unknown as { window: unknown }).window = {
      otc: {
        getPathUrl: (p: string) => Promise.resolve(`media://${p}`),
        avatar: { lookupCached: (key: string) => Promise.resolve(disk.get(key) ?? null), pinPreview: () => Promise.resolve(true) }
      }
    }
    try {
      clearAvatarRendererCache()
      expect(await hydrateCachedAvatarPreview(avatar, session)).toBeNull()
      disk.set(current, '/cache/current.webm')
      expect((await hydrateCachedAvatarPreview(avatar, session))?.path).toBe('/cache/current.webm')
      const box = { x: 0, y: 0, width: 1, height: 1, pixelWidth: 540, pixelHeight: 960 }
      const roam = droneRoamDiskCacheKey('t', avatar, box, { width: 1080, height: 1920 }, 12, 0, 10)
      expect(roam).not.toBe(atVersion(roam, previous))
    } finally {
      clearAvatarRendererCache()
      ;(globalThis as unknown as { window: unknown }).window = prevWindow
    }
  })

  it('keeps the key of a look without a pet as it was before pets had a slot, and keys a worn pet', () => {
    const overlay = { path: '/cat.jpg', avatar: { ...defaultAvatarSettings, hat: 'witch' as const, droneSeed: 7 } }
    // Written out field by field in the order the shipped key has, so a cached render of such a look stays valid.
    expect(avatarRenderKey('t', overlay)).toBe(JSON.stringify({
      timelineKey: 't', path: '/cat.jpg', hat: 'witch', glasses: 'none', neckwear: 'none', xPad: 0, topPad: 0, desk: 'gaming',
      lighting: 'studio', expressionStrength: 1, headMotion: 1, pawReactivity: 1, fluffiness: 1, speechMode: 'ai', droneSeed: 7
    }))
    const withPet = { ...overlay, avatar: { ...overlay.avatar, pet: 'alley-sparrow' as const } }
    expect(JSON.parse(avatarRenderKey('t', withPet))).toMatchObject({ hat: 'witch', pet: 'alley-sparrow' })
    const box = { x: 0, y: 0, width: 1, height: 1, pixelWidth: 540, pixelHeight: 960 }
    const roam = (pet: AvatarPet): string => droneRoamDiskCacheKey('t', { ...withPet, avatar: { ...withPet.avatar, pet },
      duration: 900, x: 0.7, y: 0.6, width: 0.2, height: 0.3 }, box, { width: 1920, height: 1080 }, 30, 300, 10)
    expect(roam('alley-sparrow')).not.toBe(roam('alley-moth'))
  })

  it('holds one pin per applied cached file when the same file is applied again or hydrated meanwhile', async () => {
    const session = makeSession()
    const avatar = { ...defaultAvatarOverlay(session, '/tmp/tilly.jpg'), avatar: { ...defaultAvatarSettings, speechMode: 'standard' as const } }
    const key = avatarFullPreviewKey(session, avatar)
    let pins = 0
    const pinPreview = vi.fn(() => { pins += 1; return Promise.resolve(true) })
    const unpinPreview = vi.fn(() => { pins -= 1; return Promise.resolve() })
    const releaseRendered = vi.fn().mockResolvedValue(undefined)
    let resolveUrl: (url: string) => void = () => undefined
    const prevWindow = (globalThis as unknown as { window?: unknown }).window
    ;(globalThis as unknown as { window: unknown }).window = {
      otc: {
        // The hydration waits here while a render applies the same cached file.
        getPathUrl: () => new Promise<string>((resolve) => { resolveUrl = resolve }),
        avatar: { lookupCached: () => Promise.resolve('/cache/same.webm'), pinPreview, unpinPreview, releaseRendered }
      }
    }
    try {
      clearAvatarRendererCache()
      const hydrating = hydrateCachedAvatarPreview(avatar, session)
      await vi.waitFor(() => { expect(pinPreview).toHaveBeenCalledTimes(1) })
      pins += 1
      setAppliedAvatarPreview(avatar.id, { path: '/cache/same.webm', url: 'media:///cache/same.webm', key, fps: 24, persisted: true })
      resolveUrl('media:///cache/same.webm')
      expect((await hydrating)?.path).toBe('/cache/same.webm')
      expect(pins).toBe(1)
      pins += 1
      setAppliedAvatarPreview(avatar.id, { path: '/cache/same.webm', url: 'media:///cache/same.webm', key, fps: 24, persisted: true })
      expect(pins).toBe(1)
      // A temp render shown again under a new entry is not released while it is still shown.
      setAppliedAvatarPreview(avatar.id, { path: '/tmp/temp.webm', url: 'media:///tmp/temp.webm', key, fps: 24 })
      setAppliedAvatarPreview(avatar.id, { path: '/tmp/temp.webm', url: 'media:///tmp/temp.webm', key, fps: 24 })
      expect(releaseRendered).not.toHaveBeenCalled()
      expect(pins).toBe(0)
      expect(getAppliedAvatarPreview(avatar.id, key)?.path).toBe('/tmp/temp.webm')
    } finally {
      clearAvatarRendererCache()
      ;(globalThis as unknown as { window: unknown }).window = prevWindow
    }
  })
})
