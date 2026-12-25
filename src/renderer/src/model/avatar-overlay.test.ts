import { describe, expect, it, vi } from 'vitest'
import type { EditSession, SavedSession } from '@shared/types'
import { avatarCanvasExpansion, avatarExpandedBox, avatarExpandedSize, defaultAvatarSettings } from '@shared/avatar-types'
import {
  avatarFullPreviewKey,
  avatarRenderKey,
  avatarTimelineKey,
  buildAvatarPerformance,
  candidateAvatarSpan,
  clearAvatarRendererCache,
  defaultAvatarOverlay,
  findOverlappingAvatar,
  getAppliedAvatarPreview,
  loadAvatarAnalysis,
  renderAvatarToWebm,
  subscribeAvatarPreviews
} from './avatar-overlay'
import { setAppliedAvatarPreview } from './avatar-preview-cache'
import { restoredEditorState, savedSession, sessionAfterMarkedRemoval } from './store-session'
import { prepareExportRequest } from './export-request'
import { useEditorStore } from './store'
import { ExportFallbackError } from '../avatar/pixel-pack'
import * as avatarWebgl from '../avatar/webgl'

function makeSession(marks: number[] = [], short = false): EditSession {
  return {
    canvas: { width: short ? 1080 : 1920, height: short ? 1920 : 1080, fps: 30, fit: short ? 'cover' : 'contain' },
    sources: [
      {
        id: 'source-1',
        playbackPath: 'media:///main.mp4',
        waveform: [0.1, 0.2],
        metadata: {
          path: '/tmp/main.mp4', name: 'main.mp4', size: 1000, modifiedAt: 100,
          duration: 12, width: 1920, height: 1080, fps: 30, videoCodec: 'h264', hasAudio: true
        }
      },
      {
        id: 'source-2',
        playbackPath: 'media:///insert.mp4',
        waveform: [0.5, 0.6],
        metadata: {
          path: '/tmp/insert.mp4', name: 'insert.mp4', size: 500, modifiedAt: 200,
          duration: 4, width: 1920, height: 1080, fps: 30, videoCodec: 'h264', hasAudio: true
        }
      }
    ],
    segments: [
      { id: 'seg-1', sourceId: 'source-1', sourceStart: 0, sourceEnd: 6 },
      { id: 'seg-2', sourceId: 'source-2', sourceStart: 0, sourceEnd: 4 },
      { id: 'seg-3', sourceId: 'source-1', sourceStart: 6, sourceEnd: 12 }
    ],
    overlays: [],
    selectedOverlayId: null,
    playhead: 7,
    marks,
    focusZooms: []
  }
}

describe('avatar overlay model and RAM cleanup helpers', () => {
  it('places avatar across the marked range when selected, or across the whole video otherwise', () => {
    const whole = defaultAvatarOverlay(makeSession([]), '/assets/tilly.jpg', () => 0.3)
    expect(whole.start).toBe(0)
    expect(whole.duration).toBeCloseTo(16, 4)
    expect(whole.width).toBeLessThan(whole.height) // Square in 16:9 pixels
    expect(whole.animation).toBe('fade')
    // The appearance is drawn from every entrance but None.
    const appearance = (sample: number): unknown => defaultAvatarOverlay(makeSession([]), '/assets/tilly.jpg', () => sample).animation
    expect([0, 0.5, 0.999, 1].map(appearance)).toEqual(['pop', 'bounce', 'shake', 'shake'])

    const marked = defaultAvatarOverlay(makeSession([2, 8]), '/assets/tilly.jpg')
    expect(marked.start).toBe(2)
    expect(marked.duration).toBe(6)

    const shortOverlay = defaultAvatarOverlay(makeSession([], true), '/assets/tilly.jpg')
    expect(shortOverlay.width).toBeGreaterThan(shortOverlay.height) // Square in 9:16 pixels
  })

  it('caches avatar analysis by timeline fingerprint and builds performance tracks', async () => {
    clearAvatarRendererCache()
    const analyze = vi.fn().mockResolvedValue({
      sampleRate: 16000,
      speechFrames: [],
      motion: { fps: 25, width: 96, frames: [] }
    })
    const prev = (globalThis as unknown as { window?: unknown }).window
    ;(globalThis as unknown as { window: unknown }).window = { otc: { avatar: { analyze } } }
    try {
      const session = makeSession()
      expect(avatarTimelineKey(session, 0, 5)).toContain('main.mp4')
      expect(avatarTimelineKey(session, 0, 5, 'ai')).not.toBe(avatarTimelineKey(session, 0, 5, 'standard'))
      const a = await loadAvatarAnalysis(session, 0, 5, 'standard')
      const b = await loadAvatarAnalysis(session, 0, 5, 'standard')
      expect(a).toBe(b)
      expect(analyze).toHaveBeenCalledTimes(1)
      // Degraded AI analysis (no aiTrack) is not retained so retries re-attempt AI.
      await loadAvatarAnalysis(session, 0, 5, 'ai')
      await loadAvatarAnalysis(session, 0, 5, 'ai')
      expect(analyze).toHaveBeenCalledTimes(3)
      const perf = buildAvatarPerformance(a, 1)
      expect(perf.pose(0.1).yaw).toBe(0)
      const withSwear = buildAvatarPerformance({ ...a, swearSpans: [{ start: 1, end: 1.5, word: 'shit' }] }, 1)
      expect(withSwear.pose(1.2).coverMouth ?? 0).toBeGreaterThan(0.8)
      expect(perf.pose(1.2).coverMouth).toBe(0)
    } finally {
      ;(globalThis as unknown as { window: unknown }).window = prev
      clearAvatarRendererCache()
    }
  })

  it('strips transient renderedVideoPath on save, prunes removed insert sources, and drops nested history', async () => {
    const session = makeSession()
    const avatar = { ...defaultAvatarOverlay(session, '/tmp/tilly.jpg'), renderedVideoPath: '/tmp/temp.webm', avatar: { ...defaultAvatarSettings } }
    const saved = savedSession({ ...session, overlays: [avatar] })
    expect(saved.overlays[0]?.type).toBe('avatar')
    expect('renderedVideoPath' in (saved.overlays[0] ?? {})).toBe(false)

    // Removing [6, 10] deletes source-2 completely; its entry and waveform should be pruned.
    const trimmed = sessionAfterMarkedRemoval(session, 6, 10)
    expect(trimmed.sources.map((s) => s.id)).toEqual(['source-1'])

    const prev = (globalThis as unknown as { window?: unknown }).window
    ;(globalThis as unknown as { window: unknown }).window = { otc: { getPathUrl: vi.fn((p: string) => Promise.resolve(`media://${p}`)) } }
    try {
      const savedWithStacks: SavedSession = { ...saved, history: [saved], future: [saved] }
      const restored = await restoredEditorState(savedWithStacks)
      expect('history' in restored.session).toBe(false)
      expect('future' in restored.session).toBe(false)

      // Preview/Re-voice export preparation skips avatar WebM materialization by default.
      const encodeStart = vi.fn()
      ;(globalThis as unknown as { window: unknown }).window = { otc: { avatar: { encodeStart } } }
      const previewRequest = await prepareExportRequest({ ...session, overlays: [avatar] }, '/tmp/preview.mp4')
      expect(encodeStart).not.toHaveBeenCalled()
      expect(previewRequest.overlays[0]?.type).toBe('avatar')

      // Missing avatar API throws cleanly from renderAvatarToWebm.
      ;(globalThis as unknown as { window: unknown }).window = { otc: {} }
      await expect(renderAvatarToWebm(avatar, session)).rejects.toThrow(/unavailable/)

      // Applied preview video is cached by render key (ignoring placement/opacity) and reused on export.
      const releaseRendered = vi.fn().mockResolvedValue(undefined)
      ;(globalThis as unknown as { window: unknown }).window = { otc: { avatar: { releaseRendered } } }
      const key = avatarFullPreviewKey(session, avatar)
      const movedAvatar = { ...avatar, x: 0.1, y: 0.1, opacity: 0.5 }
      expect(avatarFullPreviewKey(session, movedAvatar)).toBe(key)
      let changes = 0
      const unsub = subscribeAvatarPreviews(() => { changes += 1 })
      setAppliedAvatarPreview(avatar.id, { path: '/tmp/applied-1.webm', url: 'media:///tmp/applied-1.webm', key, fps: 24 })
      expect(changes).toBe(1)
      expect(getAppliedAvatarPreview(avatar.id, key)?.path).toBe('/tmp/applied-1.webm')
      // Export reuses the applied preview immediately without invoking encodeStart.
      expect(await renderAvatarToWebm(avatar, session)).toBe('/tmp/applied-1.webm')
      // Replacing the applied preview releases the superseded file.
      setAppliedAvatarPreview(avatar.id, { path: '/tmp/applied-2.webm', url: 'media:///tmp/applied-2.webm', key, fps: 24 })
      expect(releaseRendered).toHaveBeenCalledWith(['/tmp/applied-1.webm'])
      clearAvatarRendererCache()
      expect(getAppliedAvatarPreview(avatar.id, key)).toBeNull()
      unsub()
    } finally {
      ;(globalThis as unknown as { window: unknown }).window = prev
    }
  })

  it('downloads missing AI speech models as part of Apply progress and cancels on abort', async () => {
    const session = makeSession()
    const aiAvatar = {
      ...defaultAvatarOverlay(session, '/tmp/tilly.jpg'),
      avatar: { ...defaultAvatarSettings, speechMode: 'ai' as const }
    }
    const prev = (globalThis as unknown as { window?: unknown }).window
    try {
      const controller = new AbortController()
      let emitDownload: ((p: { phase: 'downloading' | 'verifying' | 'ready' | 'error'; percent: number; message: string; etaSeconds?: number }) => void) | undefined
      const cancelAiDownload = vi.fn().mockResolvedValue(true)
      const startAiDownload = vi.fn().mockImplementation(async () => {
        emitDownload?.({ phase: 'downloading', percent: 45, etaSeconds: 12, message: 'Downloading Avatar AI models: 45%' })
        controller.abort()
        await Promise.resolve()
      })
      ;(globalThis as unknown as { window: unknown }).window = {
        otc: {
          avatar: {
            aiStatus: vi.fn().mockResolvedValue({
              runtimeAvailable: true,
              modelsInstalled: false,
              missingBytes: 380_000_000,
              separatorAvailable: false,
              message: 'missing'
            }),
            startAiDownload,
            cancelAiDownload,
            subscribeAiDownload: vi.fn((cb: typeof emitDownload) => {
              emitDownload = cb
              return () => { emitDownload = undefined }
            })
          }
        }
      }
      const phases: string[] = []
      await expect(renderAvatarToWebm(aiAvatar, session, {
        signal: controller.signal,
        onProgress: (p) => phases.push(`${p.phase}:${Math.round(p.fraction * 100)}`)
      })).rejects.toThrow(/cancelled/)
      expect(startAiDownload).toHaveBeenCalledTimes(1)
      expect(cancelAiDownload).toHaveBeenCalledTimes(1)
      expect(phases).toContain('downloading:0')
      expect(phases).toContain('downloading:45')
    } finally {
      ;(globalThis as unknown as { window: unknown }).window = prev
      clearAvatarRendererCache()
    }
  })

  it('expands Light Wings render dimensions, cache keys, and export coordinates without changing other outfits', async () => {
    expect(avatarCanvasExpansion('none')).toEqual({ xPad: 0, topPad: 0 })
    expect(avatarCanvasExpansion('angel-wings')).toEqual({ xPad: 0, topPad: 0 })
    expect(avatarCanvasExpansion('demon-wings')).toEqual({ xPad: 0, topPad: 0 })
    expect(avatarCanvasExpansion('angel-light-wings')).toEqual({ xPad: 0.42, topPad: 0.16 })
    expect(avatarExpandedSize('none', 512)).toEqual({ width: 512, height: 512 })
    expect(avatarExpandedSize('angel-light-wings', 512)).toEqual({ width: 812, height: 512 })

    const baseBox = { x: 0.5, y: 0.5, width: 0.3, height: 0.38 }
    expect(avatarExpandedBox(baseBox, 'none')).toEqual(baseBox)
    const expBox = avatarExpandedBox(baseBox, 'angel-light-wings')
    expect(expBox.x).toBeCloseTo(0.5 - 0.3 * 0.42, 6)
    expect(expBox.y).toBeCloseTo(0.5 - 0.38 * 0.16, 6)
    expect(expBox.width).toBeCloseTo(0.3 * 1.84, 6)
    expect(expBox.height).toBeCloseTo(0.38 * 1.16, 6)

    const session = makeSession()
    const square = defaultAvatarOverlay(session, '/tmp/tilly.jpg')
    const winged = {
      ...square,
      ...baseBox,
      avatar: { ...square.avatar, neckwear: 'angel-light-wings' as const, speechMode: 'standard' as const }
    }
    const tKey = avatarTimelineKey(session, winged.start, winged.duration, 'standard')
    expect(avatarRenderKey(tKey, winged)).not.toBe(avatarRenderKey(tKey, square))
    expect(JSON.parse(avatarRenderKey(tKey, winged))).toMatchObject({ xPad: 0.42, topPad: 0.16 })

    const encodeStart = vi.fn().mockResolvedValue('enc-1')
    const encodeFrame = vi.fn().mockResolvedValue(undefined)
    const encodeFinish = vi.fn().mockResolvedValue('/tmp/wings.webm')
    const releaseRendered = vi.fn().mockResolvedValue(undefined)
    const fakeRenderer = {
      cat: null,
      isContextLost: () => false,
      setPhoto: vi.fn(),
      draw: vi.fn(),
      drawPrepared: vi.fn(),
      relight: vi.fn(),
      readPixelsRgba: vi.fn(),
      readPixelsRgbaView: vi.fn((w = 512, h = 512) => new Uint8Array(w * h * 4)),
      dispose: vi.fn()
    }
    const webglSpy = vi.spyOn(avatarWebgl, 'createAvatarRenderer').mockResolvedValue(fakeRenderer)
    const prevWindow = (globalThis as unknown as { window?: unknown }).window
    const prevDocument = (globalThis as unknown as { document?: unknown }).document
    const canvasStub = { width: 0, height: 0 }
    ;(globalThis as unknown as { document: unknown }).document = { createElement: () => canvasStub }
    ;(globalThis as unknown as { window: unknown }).window = {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      otc: {
        getPathUrl: vi.fn((p: string) => Promise.resolve(`media://${p}`)),
        avatar: {
          defaults: vi.fn().mockResolvedValue({ photoPath: '/tmp/tilly.jpg', coatPath: '/tmp/coat.png' }),
          analyze: vi.fn().mockResolvedValue({ sampleRate: 16000, speechFrames: [], motion: { fps: 25, width: 96, frames: [] } }),
          encodeStart,
          encodeFrame,
          encodeFinish,
          encodeCancel: vi.fn().mockResolvedValue(undefined),
          releaseRendered
        }
      }
    }
    try {
      clearAvatarRendererCache()
      const exported = await prepareExportRequest({ ...session, overlays: [winged] }, '/tmp/out.mp4', { materializeAvatars: true })
      expect(canvasStub.width).toBe(0) // cleaned up in finally
      expect(encodeStart).toHaveBeenCalledWith({ width: 812, height: 512, fps: 24 })
      expect(fakeRenderer.readPixelsRgbaView).toHaveBeenCalledWith(812, 512)
      const outOverlay = exported.overlays[0]
      expect(outOverlay?.type).toBe('avatar')
      if (outOverlay?.type === 'avatar') {
        expect(outOverlay.x).toBeCloseTo(expBox.x, 6)
        expect(outOverlay.y).toBeCloseTo(expBox.y, 6)
        expect(outOverlay.width).toBeCloseTo(expBox.width, 6)
        expect(outOverlay.height).toBeCloseTo(expBox.height, 6)
        expect(outOverlay.renderedVideoPath).toBe('/tmp/wings.webm')
      }
    } finally {
      clearAvatarRendererCache()
      webglSpy.mockRestore()
      ;(globalThis as unknown as { window: unknown }).window = prevWindow
      ;(globalThis as unknown as { document: unknown }).document = prevDocument
    }
  })

  it('pipelines async PBO export, skips it on software WebGL, and falls back once on ExportFallbackError', async () => {
    const session = makeSession()
    const gamingAvatar = {
      ...defaultAvatarOverlay(session, '/tmp/tilly.jpg'),
      duration: 0.25, // 6 frames at 24 fps
      avatar: { ...defaultAvatarSettings, desk: 'gaming' as const, speechMode: 'standard' as const }
    }
    const prevWindow = (globalThis as unknown as { window?: unknown }).window
    const prevDocument = (globalThis as unknown as { document?: unknown }).document
    const makeEnv = (gpuCompositing: string) => {
      const encodeStart = vi.fn().mockResolvedValue('enc-gpu')
      const encodeFrame = vi.fn().mockResolvedValue(undefined)
      const encodeFinish = vi.fn().mockResolvedValue('/tmp/gpu.webm')
      const encodeCancel = vi.fn().mockResolvedValue(undefined)
      ;(globalThis as unknown as { document: unknown }).document = { createElement: () => ({ width: 0, height: 0 }) }
      ;(globalThis as unknown as { window: unknown }).window = {
        setTimeout: globalThis.setTimeout.bind(globalThis),
        otc: {
          getPathUrl: vi.fn((p: string) => Promise.resolve(`media://${p}`)),
          getGpuDiagnostics: vi.fn().mockResolvedValue({ gpuCompositing }),
          avatar: {
            defaults: vi.fn().mockResolvedValue({ photoPath: '/tmp/tilly.jpg', coatPath: '/tmp/coat.png' }),
            analyze: vi.fn().mockResolvedValue({ sampleRate: 16000, speechFrames: [], motion: { fps: 25, width: 96, frames: [] } }),
            encodeStart, encodeFrame, encodeFinish, encodeCancel,
            releaseRendered: vi.fn().mockResolvedValue(undefined)
          }
        }
      }
      return { encodeStart, encodeFrame, encodeFinish, encodeCancel }
    }
    try {
      // 1) Hardware WebGL2: enables static desk, uses async PBO session, drains all 6 frames.
      const pending: Uint8Array[] = []
      let frameIdx = 0
      const pboSession = {
        asyncPbo: true,
        submitFrame: vi.fn(() => {
          pending.push(new Uint8Array(4).fill(++frameIdx))
          return pending.length >= 2 ? (pending.shift() ?? null) : null
        }),
        waitFrame: vi.fn(() => Promise.resolve(pending.shift() ?? new Uint8Array(4))),
        pendingCount: vi.fn(() => pending.length),
        dispose: vi.fn()
      }
      const enableStaticDesk = vi.fn(() => true)
      const createExportSession = vi.fn(() => pboSession)
      const readPixelsRgbaView = vi.fn((w = 512, h = 512) => new Uint8Array(w * h * 4))
      const webglSpy = vi.spyOn(avatarWebgl, 'createAvatarRenderer').mockResolvedValue({
        cat: null, isContextLost: () => false, setPhoto: vi.fn(), draw: vi.fn(), drawPrepared: vi.fn(),
        relight: vi.fn(), readPixelsRgba: vi.fn(), readPixelsRgbaView,
        enableStaticDesk, createExportSession, dispose: vi.fn()
      })
      const env1 = makeEnv('enabled')
      clearAvatarRendererCache()
      expect(await renderAvatarToWebm(gamingAvatar, session, { forceRender: true })).toBe('/tmp/gpu.webm')
      expect(enableStaticDesk).toHaveBeenCalledTimes(1)
      expect(createExportSession).toHaveBeenCalledWith(512, 512, { allowAsyncPbo: true })
      expect(env1.encodeFrame).toHaveBeenCalledTimes(6)
      expect(readPixelsRgbaView).not.toHaveBeenCalled()
      expect(pboSession.dispose).toHaveBeenCalledTimes(1)

      // 2) Software WebGL skips createExportSession and uses readPixelsRgbaView directly.
      createExportSession.mockClear()
      const env2 = makeEnv('disabled_off')
      clearAvatarRendererCache()
      expect(await renderAvatarToWebm(gamingAvatar, session, { forceRender: true })).toBe('/tmp/gpu.webm')
      expect(createExportSession).not.toHaveBeenCalled()
      expect(readPixelsRgbaView).toHaveBeenCalledTimes(6)
      expect(env2.encodeFrame).toHaveBeenCalledTimes(6)

      // 3) ExportFallbackError on async PBO disposes the session and retries once on sync readback.
      const failingSession = {
        asyncPbo: true,
        submitFrame: vi.fn(() => { throw new ExportFallbackError('fence failed') }),
        waitFrame: vi.fn(),
        pendingCount: vi.fn(() => 0),
        dispose: vi.fn()
      }
      createExportSession.mockReturnValue(failingSession)
      readPixelsRgbaView.mockClear()
      const env3 = makeEnv('enabled')
      clearAvatarRendererCache()
      expect(await renderAvatarToWebm(gamingAvatar, session, { forceRender: true })).toBe('/tmp/gpu.webm')
      expect(failingSession.dispose).toHaveBeenCalledTimes(1)
      expect(env3.encodeCancel).toHaveBeenCalledTimes(1)
      expect(readPixelsRgbaView).toHaveBeenCalledTimes(6)

      // 4) Context loss does NOT trigger a retry.
      const lostRenderer = {
        cat: null, isContextLost: () => true, setPhoto: vi.fn(), draw: vi.fn(), drawPrepared: vi.fn(),
        relight: vi.fn(), readPixelsRgba: vi.fn(), readPixelsRgbaView,
        enableStaticDesk, createExportSession, dispose: vi.fn()
      }
      webglSpy.mockResolvedValueOnce(lostRenderer)
      const env4 = makeEnv('enabled')
      clearAvatarRendererCache()
      await expect(renderAvatarToWebm(gamingAvatar, session, { forceRender: true })).rejects.toThrow(/lost/)
      expect(env4.encodeStart).toHaveBeenCalledTimes(1)
      webglSpy.mockRestore()
    } finally {
      ;(globalThis as unknown as { window: unknown }).window = prevWindow
      ;(globalThis as unknown as { document: unknown }).document = prevDocument
      clearAvatarRendererCache()
    }
  })

  it('detects overlapping Cat Avatar spans and guards concurrent store.addAvatar calls', async () => {
    const withRange = (marks: number[], playhead: number): EditSession => ({ ...makeSession(marks), playhead })
    const base = makeSession([])
    const wholeAvatar = defaultAvatarOverlay(base, '/tmp/tilly.jpg')
    expect(candidateAvatarSpan(base)).toEqual([0, 16])
    expect(findOverlappingAvatar({ ...base, overlays: [wholeAvatar] })).toBe(wholeAvatar)
    expect(findOverlappingAvatar({ ...withRange([2, 8], 5), overlays: [wholeAvatar] })).toBe(wholeAvatar)

    const firstMarked = defaultAvatarOverlay(withRange([10], 5), '/tmp/tilly.jpg')
    expect([firstMarked.start, firstMarked.duration]).toEqual([0, 10])
    expect(findOverlappingAvatar({ ...withRange([5, 15], 10), overlays: [firstMarked] })).toBe(firstMarked)
    expect(findOverlappingAvatar({ ...withRange([2, 8], 5), overlays: [firstMarked] })).toBe(firstMarked)
    expect(findOverlappingAvatar({ ...withRange([], 7), overlays: [firstMarked] })).toBe(firstMarked)
    expect(findOverlappingAvatar({ ...withRange([10], 12), overlays: [firstMarked] })).toBeUndefined()
    expect(findOverlappingAvatar({ ...withRange([12], 14), overlays: [firstMarked] })).toBeUndefined()

    const edge = withRange([15.95], 15.98)
    expect(candidateAvatarSpan(edge)[0]).toBeCloseTo(15.9, 6)
    expect(candidateAvatarSpan(edge)[1]).toBeCloseTo(16, 6)
    expect(findOverlappingAvatar({ ...edge, overlays: [{ ...firstMarked, start: 15.8, duration: 0.15 }] })).toBeDefined()

    const prevWindow = (globalThis as unknown as { window?: unknown }).window
    const resolvers: ((value: { photoPath: string; coatPath: string }) => void)[] = []
    const defaults = vi.fn(() => new Promise<{ photoPath: string; coatPath: string }>((resolve) => {
      resolvers.push(resolve)
    }))
    ;(globalThis as unknown as { window: unknown }).window = { otc: { avatar: { defaults } } }
    useEditorStore.setState({ session: withRange([10], 5), history: [], future: [], gesture: null, error: null })
    try {
      const p1 = useEditorStore.getState().addAvatar()
      const p2 = useEditorStore.getState().addAvatar()
      for (const resolve of resolvers) resolve({ photoPath: '/tmp/tilly.jpg', coatPath: '/tmp/coat.jpg' })
      await Promise.all([p1, p2])
      expect(useEditorStore.getState().session?.overlays).toHaveLength(1)
      expect(useEditorStore.getState().history).toHaveLength(1)

      // Overlapping marked range returns before calling defaults().
      defaults.mockClear()
      useEditorStore.setState((state) => ({ session: state.session ? { ...state.session, marks: [5, 15], playhead: 10 } : null }))
      await useEditorStore.getState().addAvatar()
      expect(defaults).not.toHaveBeenCalled()
      expect(useEditorStore.getState().session?.overlays).toHaveLength(1)
      expect(useEditorStore.getState().history).toHaveLength(1)

      // Touching adjacent marked range [10, 16] succeeds cleanly.
      defaults.mockResolvedValue({ photoPath: '/tmp/tilly.jpg', coatPath: '/tmp/coat.jpg' })
      useEditorStore.setState((state) => ({ session: state.session ? { ...state.session, marks: [10], playhead: 12 } : null }))
      await useEditorStore.getState().addAvatar()
      expect(defaults).toHaveBeenCalledTimes(1)
      expect(useEditorStore.getState().session?.overlays).toHaveLength(2)
      expect(useEditorStore.getState().history).toHaveLength(2)
    } finally {
      ;(globalThis as unknown as { window: unknown }).window = prevWindow
    }
  })
})
