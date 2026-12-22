// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  avatarDesks,
  avatarGlasses,
  avatarHats,
  avatarLightings,
  avatarNeckwear,
  defaultAvatarSettings,
  randomizeAvatarSettings
} from '@shared/avatar-types'
import type { AvatarOverlay } from '@shared/types'
import { AvatarInspector } from './AvatarInspector'
import { AvatarCanvas } from './AvatarCanvas'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement | null = null
let root: Root | null = null

afterEach(() => {
  if (root) act(() => { root?.unmount() })
  root = null
  container?.remove()
  container = null
  vi.restoreAllMocks()
})

function sampleOverlay(): AvatarOverlay {
  return {
    id: 'avatar-1',
    type: 'avatar',
    name: 'Cat Avatar',
    path: '/assets/tilly.jpg',
    start: 0,
    duration: 10,
    zIndex: 1,
    x: 0.65,
    y: 0.58,
    width: 0.3,
    height: 0.38,
    opacity: 1,
    avatar: { ...defaultAvatarSettings }
  }
}

describe('AvatarInspector', () => {
  it('updates wardrobe, lighting, tuning, and cat portrait photo', async () => {
    const pickPhoto = vi.fn().mockResolvedValue('/tmp/my-cat.jpg')
    const defaults = vi.fn().mockResolvedValue({ photoPath: '/assets/tilly.jpg', coatPath: '/assets/coat.jpg' })
    ;(window as unknown as { otc: unknown }).otc = {
      getPathUrl: vi.fn().mockResolvedValue('media:///assets/tilly.jpg'),
      avatar: { pickPhoto, defaults }
    }
    const onChange = vi.fn()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root?.render(<AvatarInspector overlay={sampleOverlay()} onChange={onChange} />)
      await Promise.resolve()
    })

    const hatSelect = container.querySelector<HTMLSelectElement>('select[aria-label="Hat"]')
    expect(hatSelect).toBeTruthy()
    act(() => {
      if (!hatSelect) return
      hatSelect.value = 'wizard-sorting'
      hatSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(onChange).toHaveBeenCalledWith({
      avatar: expect.objectContaining({ hat: 'wizard-sorting' }) as unknown
    })

    const neckwear = container.querySelector<HTMLSelectElement>('select[aria-label="Neckwear"]')
    const angel = neckwear?.querySelector('optgroup[label="Angel & Demon"] option[value="angel-wings"]')
    expect(angel?.nextElementSibling?.textContent).toBe('Light Wings')
    act(() => {
      if (!neckwear) return
      neckwear.value = 'angel-light-wings'
      neckwear.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(onChange).toHaveBeenCalledWith({
      avatar: expect.objectContaining({ neckwear: 'angel-light-wings' }) as unknown
    })

    const lightingSelect = container.querySelector<HTMLSelectElement>('select[aria-label="Lighting"]')
    expect(lightingSelect).toBeTruthy()
    act(() => {
      if (!lightingSelect) return
      lightingSelect.value = 'cyberpunk'
      lightingSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(onChange).toHaveBeenCalledWith({
      avatar: expect.objectContaining({ lighting: 'cyberpunk' }) as unknown
    })

    const pickButton = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.includes('Choose cat photo'))
    await act(async () => {
      pickButton?.click()
      await Promise.resolve()
    })
    expect(pickPhoto).toHaveBeenCalled()
    expect(onChange).toHaveBeenCalledWith({ path: '/tmp/my-cat.jpg' })

    const resetButton = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.includes('Reset to Tilly'))
    await act(async () => {
      resetButton?.click()
      await Promise.resolve()
    })
    expect(defaults).toHaveBeenCalled()
    expect(onChange).toHaveBeenCalledWith({ path: '/assets/tilly.jpg' })

    // Cover-mouth-on-swear is always enabled and has no user disable toggle.
    expect(container.querySelector('input[aria-label="Cover mouth on swear"]')).toBeNull()

    const speechSelect = container.querySelector<HTMLSelectElement>('select[aria-label="Speech sync"]')
    expect(speechSelect?.value).toBe('ai')
    act(() => {
      if (!speechSelect) return
      speechSelect.value = 'standard'
      speechSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(onChange).toHaveBeenCalledWith({
      avatar: expect.objectContaining({ speechMode: 'standard' }) as unknown
    })

    const randomizeBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.includes('Randomize avatar'))
    expect(randomizeBtn).toBeTruthy()
    act(() => { randomizeBtn?.click() })
    const lastCall = onChange.mock.calls.at(-1)?.[0] as { avatar?: typeof defaultAvatarSettings } | undefined
    expect(lastCall?.avatar).toBeDefined()
    expect(avatarHats).toContain(lastCall?.avatar?.hat)
    expect(avatarGlasses).toContain(lastCall?.avatar?.glasses)
    expect(avatarNeckwear).toContain(lastCall?.avatar?.neckwear)
    expect(avatarDesks).toContain(lastCall?.avatar?.desk)
    expect(avatarLightings).toContain(lastCall?.avatar?.lighting)
    expect(lastCall?.avatar?.speechMode).toBe('ai')

    // Deterministic randomize helper never leaves all accessories empty and preserves speechMode.
    const forcedZero = randomizeAvatarSettings({ ...defaultAvatarSettings, speechMode: 'standard' }, () => 0)
    expect(forcedZero.hat).not.toBe('none')
    expect(forcedZero.speechMode).toBe('standard')
    expect(forcedZero.fluffiness).toBeGreaterThanOrEqual(0.5)
    expect(forcedZero.fluffiness).toBeLessThanOrEqual(1.5)
  })

  it('keeps the inspector free of AI status notes and uses Precise/Basic speech labels', async () => {
    ;(window as unknown as { otc: unknown }).otc = {
      getPathUrl: vi.fn().mockResolvedValue('media:///assets/tilly.jpg'),
      avatar: {}
    }
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    const aiOverlay: AvatarOverlay = {
      ...sampleOverlay(),
      avatar: { ...defaultAvatarSettings, speechMode: 'ai' }
    }
    await act(async () => {
      root?.render(<AvatarInspector overlay={aiOverlay} onChange={vi.fn()} />)
      await Promise.resolve()
    })
    const speechOptions = Array.from(container.querySelectorAll('select[aria-label="Speech sync"] option')).map((o) => o.textContent)
    expect(speechOptions).toEqual(['Precise', 'Basic'])
    expect(container.querySelector('.avatar-ai-card')).toBeNull()
    expect(container.textContent).not.toContain('Download AI models')
  })

  it('shows Apply Avatar button when session is provided and switches to Applied state', async () => {
    const overlay = sampleOverlay()
    const session = {
      canvas: { width: 1920, height: 1080, fps: 60, fit: 'contain' as const },
      sources: [{
        id: 'src-1',
        playbackPath: 'media:///clip.mp4',
        waveform: [],
        metadata: {
          path: '/tmp/clip.mp4', name: 'clip.mp4', size: 100, modifiedAt: 1,
          duration: 10, width: 1920, height: 1080, fps: 60, videoCodec: 'h264', hasAudio: true
        }
      }],
      segments: [{ id: 'seg-1', sourceId: 'src-1', sourceStart: 0, sourceEnd: 10 }],
      overlays: [overlay],
      selectedOverlayId: overlay.id,
      playhead: 0,
      marks: [],
      focusZooms: []
    }
    const { avatarRenderKey, avatarTimelineKey, clearAvatarRendererCache } = await import('../model/avatar-overlay')
    const { setAppliedAvatarPreview } = await import('../model/avatar-preview-cache')
    clearAvatarRendererCache()
    ;(window as unknown as { otc: unknown }).otc = {
      getPathUrl: vi.fn().mockResolvedValue('media:///assets/tilly.jpg'),
      avatar: {
        defaults: vi.fn().mockResolvedValue({ photoPath: 'builtin:tilly', coatPath: '/assets/coat.jpg' }),
        releaseRendered: vi.fn().mockResolvedValue(undefined)
      }
    }
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root?.render(<AvatarInspector overlay={overlay} session={session} onChange={vi.fn()} />)
      await Promise.resolve()
    })
    const applyBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.includes('Apply Avatar'))
    expect(applyBtn).toBeTruthy()

    // Clicking Apply opens the modal progress dialog with ETA and Cancel, then completes cleanly.
    const avatarOverlayModule = await import('../model/avatar-overlay')
    const applySpy = vi.spyOn(avatarOverlayModule, 'applyAvatarPreview').mockImplementation((_ov, _sess, opts) => {
      opts?.onProgress?.({ phase: 'downloading', fraction: 0.4, etaSeconds: 18, message: 'Downloading AI models…' })
      opts?.onProgress?.({ phase: 'analyzing', fraction: 0, message: 'Analyzing…' })
      opts?.onProgress?.({ phase: 'rendering', fraction: 0.5, etaSeconds: 65, message: 'Rendering 50%' })
      opts?.onProgress?.({ phase: 'rendering', fraction: 0.9, etaSeconds: 0.4, message: 'Rendering 90%' })
      opts?.onProgress?.({ phase: 'rendering', fraction: 0.95, etaSeconds: 120, message: 'Rendering 95%' })
      opts?.onProgress?.({ phase: 'rendering', fraction: 0.98, etaSeconds: 12, message: 'Rendering 98%' })
      const previewKey = avatarRenderKey(avatarTimelineKey(session, overlay.start, overlay.duration, 'ai'), overlay)
      const applied = { path: '/tmp/preview.webm', url: 'media:///tmp/preview.webm', key: previewKey, fps: 24 }
      setAppliedAvatarPreview(overlay.id, applied)
      return Promise.resolve(applied)
    })
    await act(async () => {
      applyBtn?.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(applySpy).toHaveBeenCalled()
    expect(container.textContent).toContain('Re-apply Avatar')
    expect(container.textContent).not.toContain('smooth animated preview ready')

    // Applied AvatarCanvas renders a native <video> synced cleanly in paused & playing modes.
    const playMock = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    const pauseMock = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
    await act(async () => {
      root?.render(<AvatarCanvas session={session} overlay={overlay} outputTime={2.5} playing={false} />)
      await Promise.resolve()
    })
    const video = container.querySelector('video')
    expect(video).toBeTruthy()
    expect(video?.src).toContain('media:///tmp/preview.webm')
    await act(async () => {
      root?.render(<AvatarCanvas session={session} overlay={overlay} outputTime={3.0} playing={true} />)
      await Promise.resolve()
    })
    expect(playMock).toHaveBeenCalled()
    expect(pauseMock).toHaveBeenCalled()

    act(() => { root?.unmount(); root = null })
    clearAvatarRendererCache()
  })

  it('warns when AI speech sync is selected without voice-pack and hides when ready or standard', async () => {
    const aiStatus = vi.fn().mockResolvedValue({
      runtimeAvailable: false,
      modelsInstalled: false,
      missingBytes: 0,
      separatorAvailable: false,
      message: 'Missing runtime'
    })
    ;(window as unknown as { otc: unknown }).otc = {
      getPathUrl: vi.fn().mockResolvedValue('media:///assets/tilly.jpg'),
      avatar: { aiStatus }
    }
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    const aiOverlay: AvatarOverlay = { ...sampleOverlay(), avatar: { ...defaultAvatarSettings, speechMode: 'ai' } }
    await act(async () => {
      root?.render(<AvatarInspector overlay={aiOverlay} onChange={vi.fn()} />)
      await Promise.resolve()
      await Promise.resolve()
    })
    const notice = container.querySelector('.avatar-ai-notice[role="status"]')
    expect(notice?.textContent).toContain('voice-pack')
    expect(notice?.textContent).toContain('Standard CPU speech sync')

    // With a session, the notice appears inside the apply card directly under Apply Avatar.
    const session = {
      canvas: { width: 1280, height: 720, fps: 30, fit: 'contain' as const },
      sources: [],
      segments: [],
      overlays: [aiOverlay],
      selectedOverlayId: aiOverlay.id,
      playhead: 0,
      marks: [],
      focusZooms: []
    }
    await act(async () => {
      root?.render(<AvatarInspector overlay={aiOverlay} session={session} onChange={vi.fn()} />)
      await Promise.resolve()
    })
    expect(container.querySelector('.avatar-apply-card .avatar-ai-notice[role="status"]')).toBeTruthy()
    expect(container.querySelectorAll('.avatar-ai-notice')).toHaveLength(1)

    // Standard mode hides the notice.
    const stdOverlay: AvatarOverlay = { ...sampleOverlay(), avatar: { ...defaultAvatarSettings, speechMode: 'standard' } }
    await act(async () => {
      root?.render(<AvatarInspector overlay={stdOverlay} session={session} onChange={vi.fn()} />)
      await Promise.resolve()
    })
    expect(container.querySelector('.avatar-ai-notice')).toBeNull()

    // Ready runtime hides the notice.
    aiStatus.mockResolvedValue({
      runtimeAvailable: true,
      modelsInstalled: true,
      missingBytes: 0,
      separatorAvailable: true,
      message: 'Ready'
    })
    await act(async () => {
      root?.render(<AvatarInspector overlay={aiOverlay} onChange={vi.fn()} />)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(container.querySelector('.avatar-ai-notice')).toBeNull()

    // Rejections fail silently without crashing or showing a bogus notice.
    aiStatus.mockRejectedValue(new Error('IPC unavailable'))
    act(() => { root?.unmount() })
    root = createRoot(container)
    await act(async () => {
      root?.render(<AvatarInspector overlay={aiOverlay} onChange={vi.fn()} />)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(container.querySelector('.avatar-ai-notice')).toBeNull()
  })
})
