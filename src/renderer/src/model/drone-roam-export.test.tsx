import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultAvatarSettings } from '@shared/avatar-types'
import type { AvatarOverlay, EditSession } from '@shared/types'
import { scheduleScreenRoam } from '../avatar/drone-event'
import { SoloDroneOverlay } from '../components/SoloDroneOverlay'
import { computeDroneRoamBox, renderDroneRoamToWebm } from './drone-roam-export'
import { avatarRenderKey } from './avatar-preview-cache'
import { previewAvatarItem } from './avatar-item-preview'

const mockRenderer = {
  cat: null,
  isContextLost: () => false,
  setPhoto: vi.fn(),
  draw: vi.fn(),
  drawPrepared: vi.fn(),
  relight: vi.fn(),
  readPixelsRgba: vi.fn(),
  readPixelsRgbaView: vi.fn(),
  dispose: vi.fn()
}

vi.mock('../avatar/webgl', () => ({
  createAvatarRenderer: vi.fn(() => Promise.resolve(mockRenderer))
}))

function makeSession(duration: number): EditSession {
  return {
    canvas: { width: 1280, height: 720, fps: 12, fit: 'contain' },
    sources: [{ id: 's1', metadata: { path: '/src.mp4', name: 'src', size: 1, modifiedAt: 1, duration, width: 1280, height: 720, fps: 12, videoCodec: 'h264', hasAudio: true }, playbackPath: '/src.mp4', waveform: [] }],
    segments: [{ id: 'seg1', sourceId: 's1', sourceStart: 0, sourceEnd: duration }],
    overlays: [],
    selectedOverlayId: null,
    playhead: 0,
    marks: [],
    focusZooms: []
  }
}

type DronePet = 'none' | 'neon-helper-drone' | 'neon-patrol-drone' | 'wizard-winged-orb' | 'alley-goldfish-bag'

function makeOverlay(duration: number, pet: DronePet = 'neon-helper-drone', seed = 123456): AvatarOverlay {
  return {
    id: 'av1',
    type: 'avatar',
    name: 'Cat Avatar',
    path: '/cat.png',
    start: 10,
    duration,
    zIndex: 2,
    x: 0.72,
    y: 0.58,
    width: 0.25,
    height: 0.38,
    opacity: 1,
    animation: 'fade',
    avatar: { ...defaultAvatarSettings, pet, droneSeed: seed }
  }
}

const origGetContext = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'getContext')
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const ctx2d = {
    clearRect: vi.fn(),
    drawImage: vi.fn(),
    getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) })
  }
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: () => ctx2d
  })
  Object.defineProperty(window, 'otc', {
    configurable: true,
    value: {
      getPathUrl: vi.fn((p: string) => Promise.resolve(`file://${p}`)),
      avatar: {
        defaults: vi.fn().mockResolvedValue({ coatPath: '/coat.png' }),
        encodeStart: vi.fn().mockResolvedValue('enc-1'),
        encodeFrame: vi.fn().mockResolvedValue(undefined),
        encodeFinish: vi.fn().mockResolvedValue('/out-drone.webm'),
        encodeCancel: vi.fn().mockResolvedValue(undefined),
        releaseRendered: vi.fn().mockResolvedValue(undefined)
      }
    }
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  if (origGetContext) Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', origGetContext)
})

describe('Drone roam export and live solo overlay', () => {
  it('computes bounded even roam boxes, renders VP9 webm, and cancels cleanly on abort', async () => {
    const shortSession = makeSession(120)
    expect(computeDroneRoamBox(makeOverlay(120), shortSession)).toBeNull()
    expect(await renderDroneRoamToWebm(makeOverlay(120), shortSession)).toBeNull()
    expect(computeDroneRoamBox(makeOverlay(900, 'none'), makeSession(900))).toBeNull()

    const session = makeSession(900)
    const overlay = makeOverlay(900, 'neon-patrol-drone', 0x123456)
    const box = computeDroneRoamBox(overlay, session)
    if (!box) throw new Error('Expected roam box')
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.y).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(1.0001)
    expect(box.y + box.height).toBeLessThanOrEqual(1.0001)
    expect(box.pixelWidth % 2).toBe(0)
    expect(box.pixelHeight % 2).toBe(0)
    expect(Math.max(box.pixelWidth, box.pixelHeight)).toBeLessThanOrEqual(960)

    const roam = scheduleScreenRoam(overlay.duration, overlay.avatar.droneSeed, overlay.avatar.pet, overlay)
    if (!roam) throw new Error('Expected roam schedule')
    const rendered = await renderDroneRoamToWebm(overlay, session)
    expect(rendered).toMatchObject({ path: '/out-drone.webm', start: overlay.start + roam.start, duration: roam.duration })
    expect(window.otc.avatar?.encodeStart).toHaveBeenCalledWith({ width: box.pixelWidth, height: box.pixelHeight, fps: 12 })
    expect(mockRenderer.draw).toHaveBeenCalled()
    expect(mockRenderer.dispose).toHaveBeenCalledTimes(1)

    const controller = new AbortController()
    controller.abort()
    await expect(renderDroneRoamToWebm(overlay, session, { signal: controller.signal })).rejects.toThrow('cancelled')

    // avatarRenderKey incorporates overlay box only on >= 600s drone companions.
    const k1 = avatarRenderKey('t', overlay)
    const k2 = avatarRenderKey('t', { ...overlay, x: 0.1 })
    expect(k1).not.toBe(k2)
    expect(avatarRenderKey('t', makeOverlay(120))).toBe(avatarRenderKey('t', { ...makeOverlay(120), x: 0.1 }))
  })

  it('renders no roam for a grounded companion, live or in the export', async () => {
    const session = makeSession(900)
    const overlay = makeOverlay(900, 'alley-goldfish-bag', 0xabcdef)
    const roam = scheduleScreenRoam(overlay.duration, overlay.avatar.droneSeed, 'neon-helper-drone', overlay)
    if (!roam) throw new Error('Expected roam schedule')
    expect(computeDroneRoamBox(overlay, session)).toBeNull()
    expect(await renderDroneRoamToWebm(overlay, session)).toBeNull()
    expect(window.otc.avatar?.encodeStart).not.toHaveBeenCalled()
    await act(async () => {
      root.render(<SoloDroneOverlay overlay={overlay} canvas={session.canvas} outputTime={overlay.start + roam.start + roam.duration * 0.5} />)
      await Promise.resolve()
    })
    expect(container.querySelector('canvas')).toBeNull()
    // Its box shapes no roam, so moving it keeps the cat render.
    expect(avatarRenderKey('t', overlay)).toBe(avatarRenderKey('t', { ...overlay, x: 0.1 }))
  })

  it('mounts SoloDroneOverlay only inside the active screen roam window', async () => {
    const session = makeSession(900)
    const overlay = makeOverlay(900, 'neon-helper-drone', 0xabcdef)
    const roam = scheduleScreenRoam(overlay.duration, overlay.avatar.droneSeed, overlay.avatar.pet, overlay)
    if (!roam) throw new Error('Expected roam schedule')

    await act(async () => {
      root.render(<SoloDroneOverlay overlay={overlay} canvas={session.canvas} outputTime={overlay.start + roam.start - 1} />)
      await Promise.resolve()
    })
    expect(container.querySelector('canvas')).toBeNull()

    await act(async () => {
      root.render(<SoloDroneOverlay overlay={overlay} canvas={session.canvas} outputTime={overlay.start + roam.start + roam.duration * 0.5} />)
      await Promise.resolve()
      await Promise.resolve()
    })
    const el = container.querySelector('canvas.solo-drone-overlay')
    expect(el?.getAttribute('width')).toBe('160')
    expect(el?.getAttribute('height')).toBe('160')
    expect(mockRenderer.draw).toHaveBeenCalledWith(expect.objectContaining({ soloDrone: true, pet: 'neon-helper-drone' }), 0.5)
  })

  it('roams the pet the item picker points at, and hides the roam for a hovered pet that does not roam', async () => {
    const session = makeSession(900)
    const overlay = makeOverlay(900, 'neon-helper-drone', 0xabcdef)
    const roam = scheduleScreenRoam(overlay.duration, overlay.avatar.droneSeed, overlay.avatar.pet, overlay)
    if (!roam) throw new Error('Expected roam schedule')
    const hover = async (item: Partial<AvatarOverlay['avatar']> | null): Promise<void> => {
      await act(async () => {
        previewAvatarItem(overlay.id, item)
        await new Promise((resolve) => requestAnimationFrame(resolve))
      })
    }
    try {
      // The cat canvas draws the pointed-at pet as detached, so the roaming overlay must be that one too.
      await hover({ pet: 'wizard-winged-orb' })
      await act(async () => {
        root.render(<SoloDroneOverlay overlay={overlay} canvas={session.canvas} outputTime={overlay.start + roam.start + roam.duration * 0.5} />)
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(mockRenderer.draw).toHaveBeenLastCalledWith(expect.objectContaining({ soloDrone: true, pet: 'wizard-winged-orb' }), 0.5)
      // A hovered hat leaves the chosen pet roaming. No pet, or a grounded one, has no roam; the canvas stays mounted
      // (no WebGL context churn on hover).
      await hover({ hat: 'beanie' })
      const el = container.querySelector<HTMLCanvasElement>('canvas.solo-drone-overlay')
      expect(el?.style.visibility).toBe('')
      expect(mockRenderer.draw).toHaveBeenLastCalledWith(expect.objectContaining({ pet: 'neon-helper-drone' }), 0.5)
      await hover({ pet: 'none' })
      expect(el?.style.visibility).toBe('hidden')
      await hover({ pet: 'alley-goldfish-bag' })
      expect(el?.style.visibility).toBe('hidden')
      await hover(null)
      expect(container.querySelector('canvas.solo-drone-overlay')).toBe(el)
      expect(el?.style.visibility).toBe('')
      expect(mockRenderer.draw).toHaveBeenLastCalledWith(expect.objectContaining({ pet: 'neon-helper-drone' }), 0.5)
      expect(mockRenderer.dispose).not.toHaveBeenCalled()
    } finally {
      await hover(null)
    }
  })

  it('computes roam box and renders VP9 webm for the winged gold orb', async () => {
    const session = makeSession(900)
    const orbOverlay = makeOverlay(900, 'wizard-winged-orb', 0x654321)
    const box = computeDroneRoamBox(orbOverlay, session)
    if (!box) throw new Error('Expected winged orb roam box')
    expect(box.pixelWidth % 2).toBe(0)
    expect(box.pixelHeight % 2).toBe(0)
    const roam = scheduleScreenRoam(orbOverlay.duration, orbOverlay.avatar.droneSeed, orbOverlay.avatar.pet, orbOverlay)
    if (!roam) throw new Error('Expected winged orb roam schedule')
    const rendered = await renderDroneRoamToWebm(orbOverlay, session)
    expect(rendered).toMatchObject({ path: '/out-drone.webm', start: orbOverlay.start + roam.start, duration: roam.duration })
    expect(mockRenderer.draw).toHaveBeenCalledWith(expect.objectContaining({ soloDrone: true, pet: 'wizard-winged-orb' }), expect.any(Number))
  })

  it('reuses cached drone roam renders and persists fresh ones', async () => {
    const session = makeSession(900)
    const overlay = makeOverlay(900, 'neon-helper-drone', 0x777777)
    const lookupCached = vi.fn().mockResolvedValueOnce('/cache/roam.webm').mockResolvedValueOnce(null)
    const storeCached = vi.fn().mockResolvedValue('/cache/roam-stored.webm')
    Object.assign(window.otc.avatar ?? {}, { lookupCached, storeCached })

    const hit = await renderDroneRoamToWebm(overlay, session)
    expect(hit?.path).toBe('/cache/roam.webm')
    expect(window.otc.avatar?.encodeStart).not.toHaveBeenCalled()
    expect(mockRenderer.draw).not.toHaveBeenCalled()

    const fresh = await renderDroneRoamToWebm(overlay, session)
    expect(fresh?.path).toBe('/cache/roam-stored.webm')
    expect(window.otc.avatar?.encodeStart).toHaveBeenCalledTimes(1)
    expect(storeCached).toHaveBeenCalledWith(expect.any(String), '/out-drone.webm', expect.any(Object))
  })
})
