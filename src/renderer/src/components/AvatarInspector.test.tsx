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
  avatarPets,
  defaultAvatarSettings,
  randomizeAvatarSettings
} from '@shared/avatar-types'
import type { AvatarOverlay } from '@shared/types'
import { AvatarInspector } from './AvatarInspector'
import { AvatarCanvas } from './AvatarCanvas'
import * as thumbnailModule from '../avatar/thumbnail'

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

function trigger(slot: string): HTMLButtonElement {
  const button = container?.querySelector<HTMLButtonElement>(`button[role="combobox"][aria-label="${slot}"]`)
  if (!button) throw new Error(`no ${slot} picker`)
  return button
}

function openPicker(slot: string): HTMLElement {
  act(() => { trigger(slot).click() })
  const list = container?.querySelector<HTMLElement>(`[role="listbox"][aria-label="${slot}"]`)
  if (!list) throw new Error(`${slot} picker did not open`)
  return list
}

function chooseItem(slot: string, value: string): void {
  const item = openPicker(slot).querySelector<HTMLElement>(`[role="option"][data-value="${value}"]`)
  act(() => { item?.click() })
}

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

    chooseItem('Hat', 'wizard-crooked-hat')
    expect(onChange).toHaveBeenCalledWith({
      avatar: expect.objectContaining({ hat: 'wizard-crooked-hat' }) as unknown
    })

    const neckwear = openPicker('Neckwear')
    const angel = neckwear.querySelector('[role="group"] [role="option"][data-value="angel-wings"]')
    expect(angel?.closest('[role="group"]')?.firstElementChild?.textContent).toBe('Angel & Demon')
    expect(angel?.nextElementSibling?.textContent).toBe('Light Wings')
    act(() => { trigger('Neckwear').click() })
    chooseItem('Neckwear', 'angel-light-wings')
    expect(onChange).toHaveBeenCalledWith({
      avatar: expect.objectContaining({ neckwear: 'angel-light-wings' }) as unknown
    })

    chooseItem('Lighting', 'cyberpunk')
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

    const presenceSelect = container.querySelector<HTMLSelectElement>('select[aria-label="Stage presence"]')
    expect(presenceSelect?.value).toBe('steady')
    act(() => {
      if (!presenceSelect) return
      presenceSelect.value = 'auto-duck'
      presenceSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(onChange).toHaveBeenCalledWith({
      avatar: expect.objectContaining({ presence: 'auto-duck' }) as unknown
    })

    const saveThumbnail = vi.fn().mockResolvedValue('/tmp/cat-thumbnail-rage.png')
    const renderThumbSpy = vi.spyOn(thumbnailModule, 'renderAvatarThumbnailPng').mockResolvedValue(new Uint8Array([1, 2, 3]))
    ;(window as unknown as { otc: { avatar: Record<string, unknown> } }).otc.avatar.saveThumbnail = saveThumbnail
    await act(async () => { root?.render(<AvatarInspector overlay={sampleOverlay()} onChange={onChange} />); await Promise.resolve() })
    const poseList = openPicker('Thumbnail pose')
    const poseValues = Array.from(poseList.querySelectorAll('[role="option"]')).map((o) => o.getAttribute('data-value'))
    expect(poseValues).toEqual(expect.arrayContaining(['cinema', 'sixSeven', 'skull', 'sarcasm', 'mindblown', 'vibing']))
    expect(document.querySelector('canvas[aria-label="Thumbnail PNG preview"]')).toBeTruthy()
    // Hovering or arrow-scrolling through options updates the live small PNG preview caption before selecting.
    const cinemaOpt = poseList.querySelector<HTMLElement>('[role="option"][data-value="cinema"]')
    act(() => { cinemaOpt?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    expect(document.querySelector('.avatar-thumbnail-preview-caption')?.textContent).toBe('Absolute Cinema')
    act(() => { poseList.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })) })
    expect(document.querySelector('.avatar-thumbnail-preview-caption')?.textContent).toBe('6-7')
    const rageOpt = poseList.querySelector<HTMLElement>('[role="option"][data-value="rage"]')
    act(() => { rageOpt?.click() })
    expect(document.querySelector('canvas[aria-label="Thumbnail PNG preview"]')).toBeNull()
    const saveBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Save PNG')
    expect(saveBtn).toBeTruthy()
    await act(async () => { saveBtn?.click(); await Promise.resolve(); await Promise.resolve() })
    expect(renderThumbSpy).toHaveBeenCalledWith(expect.objectContaining({ preset: 'rage', signal: expect.any(AbortSignal) as unknown }))
    expect(saveThumbnail).toHaveBeenCalledWith(new Uint8Array([1, 2, 3]), 'rage')

    // Error display during a failed thumbnail render.
    renderThumbSpy.mockRejectedValueOnce(new Error('WebGL busy'))
    await act(async () => { saveBtn?.click(); await Promise.resolve(); await Promise.resolve() })
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('WebGL busy')

    const randomizeBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.includes('Randomize avatar'))
    expect(randomizeBtn).toBeTruthy()
    act(() => { randomizeBtn?.click() })
    const lastCall = onChange.mock.calls.at(-1)?.[0] as { avatar?: typeof defaultAvatarSettings } | undefined
    expect(lastCall?.avatar).toBeDefined()
    expect(avatarHats).toContain(lastCall?.avatar?.hat)
    expect(avatarGlasses).toContain(lastCall?.avatar?.glasses)
    expect(avatarNeckwear).toContain(lastCall?.avatar?.neckwear)
    expect(avatarPets).toContain(lastCall?.avatar?.pet)
    expect(avatarDesks).toContain(lastCall?.avatar?.desk)
    expect(avatarLightings).toContain(lastCall?.avatar?.lighting)
    expect(lastCall?.avatar?.speechMode).toBe('ai')

    // Switching overlays aborts an in-flight thumbnail render, skips saveThumbnail, and re-enables the button.
    let aborted = false
    renderThumbSpy.mockImplementationOnce(({ signal }) => new Promise((_res, rej) => {
      signal?.addEventListener('abort', () => { aborted = true; rej(new Error('cancelled')) })
    }))
    await act(async () => { saveBtn?.click(); await Promise.resolve() })
    await act(async () => { root?.render(<AvatarInspector overlay={{ ...sampleOverlay(), id: 'avatar-2' }} onChange={onChange} />); await Promise.resolve() })
    expect(aborted).toBe(true)
    expect(saveThumbnail).toHaveBeenCalledTimes(1)
    expect(saveBtn?.disabled).toBe(false)
    expect(saveBtn?.textContent).toBe('Save PNG')

    // Deterministic randomize helper never leaves all accessories empty and preserves speechMode.
    const forcedZero = randomizeAvatarSettings({ ...defaultAvatarSettings, speechMode: 'standard' }, () => 0)
    expect(forcedZero.hat).not.toBe('none')
    expect(forcedZero.speechMode).toBe('standard')
    expect(forcedZero.fluffiness).toBeGreaterThanOrEqual(0.5)
    expect(forcedZero.fluffiness).toBeLessThanOrEqual(1.5)
  })

  it('randomizes a pet apart from the hat, with no pet in most looks', () => {
    let pets = 0
    let hatAndPet = 0
    for (let i = 0; i < 300; i += 1) {
      // A fixed sequence that visits every part of [0, 1) for each draw.
      let k = i
      const look = randomizeAvatarSettings(defaultAvatarSettings, () => (k = (k * 7919 + 104729) % 1000) / 1000)
      if (look.pet !== 'none') pets += 1
      if (look.pet !== 'none' && look.hat !== 'none') hatAndPet += 1
    }
    expect(pets / 300).toBeGreaterThan(0.2)
    expect(pets / 300).toBeLessThan(0.5)
    expect(hatAndPet).toBeGreaterThan(0)
  })

  it('randomizes to a desk style and never removes the desk', () => {
    const picked = new Set<string>()
    for (let i = 0; i < 64; i += 1) {
      const sample = (i + 0.5) / 64
      picked.add(randomizeAvatarSettings({ ...defaultAvatarSettings, desk: 'none' }, () => sample).desk)
    }
    expect(picked.has('none')).toBe(false)
    expect([...picked].sort()).toEqual(avatarDesks.filter((desk) => desk !== 'none').sort())
  })

  it('keeps the item picker groups, order and labels', async () => {
    ;(window as unknown as { otc: unknown }).otc = { getPathUrl: vi.fn().mockResolvedValue('media:///assets/tilly.jpg'), avatar: {} }
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root?.render(<AvatarInspector overlay={sampleOverlay()} onChange={vi.fn()} />)
      await Promise.resolve()
    })
    const line = (option: Element): string => `${option.getAttribute('data-value') ?? ''}: ${option.textContent}`
    const listing = (list: Element): string[] => Array.from(list.children).flatMap((child) =>
      child.getAttribute('role') === 'group'
        ? [`# ${child.firstElementChild?.textContent ?? ''}`, ...Array.from(child.querySelectorAll('[role="option"]')).map(line)]
        : [line(child)])
    const picker = ['Hat', 'Glasses', 'Neckwear', 'Pet'].flatMap((slot) => {
      const list = openPicker(slot)
      const lines = [`## ${slot}`, ...listing(list)]
      act(() => { trigger(slot).click() })
      return lines
    })
    await expect(picker.join('\n') + '\n').toMatchFileSnapshot('./avatar-picker.golden.txt')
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
    const { avatarFullPreviewKey, clearAvatarRendererCache } = await import('../model/avatar-overlay')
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
      const previewKey = avatarFullPreviewKey(session, overlay)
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

  it('keeps unapplied avatar visible when paused on fade start frame while playing and applied views still fade', async () => {
    const fadeOverlay: AvatarOverlay = { ...sampleOverlay(), animation: 'fade' }
    const session = {
      canvas: { width: 1920, height: 1080, fps: 30, fit: 'contain' as const },
      sources: [],
      segments: [],
      overlays: [fadeOverlay],
      selectedOverlayId: fadeOverlay.id,
      playhead: 0,
      marks: [],
      focusZooms: []
    }
    const { avatarFullPreviewKey, clearAvatarRendererCache } = await import('../model/avatar-overlay')
    const { setAppliedAvatarPreview } = await import('../model/avatar-preview-cache')
    const avatarWebgl = await import('../avatar/webgl')
    vi.spyOn(avatarWebgl, 'createAvatarRenderer').mockRejectedValue(new Error('no webgl in jsdom'))
    clearAvatarRendererCache()
    ;(window as unknown as { otc: unknown }).otc = {
      getPathUrl: vi.fn().mockResolvedValue('media:///assets/tilly.jpg'),
      avatar: {
        defaults: vi.fn().mockResolvedValue({ photoPath: '/assets/tilly.jpg', coatPath: '/assets/coat.jpg' }),
        releaseRendered: vi.fn().mockResolvedValue(undefined)
      }
    }
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)

    await act(async () => {
      root?.render(<AvatarCanvas session={session} overlay={fadeOverlay} outputTime={fadeOverlay.start} playing={false} />)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(container.querySelector('canvas')?.style.opacity).not.toBe('0')

    await act(async () => {
      root?.render(<AvatarCanvas session={session} overlay={fadeOverlay} outputTime={fadeOverlay.start} playing={true} />)
      await Promise.resolve()
    })
    expect(container.querySelector('canvas')?.style.opacity).toBe('0')

    const key = avatarFullPreviewKey(session, fadeOverlay)
    await act(async () => {
      setAppliedAvatarPreview(fadeOverlay.id, { path: '/tmp/preview.webm', url: 'media:///tmp/preview.webm', key, fps: 24 })
      root?.render(<AvatarCanvas session={session} overlay={fadeOverlay} outputTime={fadeOverlay.start} playing={false} />)
      await Promise.resolve()
    })
    expect(container.querySelector('video')?.style.opacity).toBe('0')

    act(() => { root?.unmount(); root = null })
    clearAvatarRendererCache()
  })
})
