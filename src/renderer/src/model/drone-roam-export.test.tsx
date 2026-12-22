import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultAvatarSettings } from '@shared/avatar-types'
import type { AvatarOverlay, EditSession } from '@shared/types'
import { scheduleScreenRoam } from '../avatar/drone-event'
import { SoloDroneOverlay } from '../components/SoloDroneOverlay'
import { computeDroneRoamBox, renderDroneRoamToWebm } from './drone-roam-export'
import { avatarRenderKey } from './avatar-preview-cache'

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

function makeOverlay(duration: number, hat: 'none' | 'stray-b12' | 'stray-sentinel' | 'wizard-snitch' = 'stray-b12', seed = 123456): AvatarOverlay {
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
    avatar: { ...defaultAvatarSettings, hat, droneSeed: seed }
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
    const overlay = makeOverlay(900, 'stray-sentinel', 0x123456)
    const box = computeDroneRoamBox(overlay, session)
    if (!box) throw new Error('Expected roam box')
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.y).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(1.0001)
    expect(box.y + box.height).toBeLessThanOrEqual(1.0001)
    expect(box.pixelWidth % 2).toBe(0)
    expect(box.pixelHeight % 2).toBe(0)
    expect(Math.max(box.pixelWidth, box.pixelHeight)).toBeLessThanOrEqual(960)

    const roam = scheduleScreenRoam(overlay.duration, overlay.avatar.droneSeed, overlay)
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

  it('mounts SoloDroneOverlay only inside the active screen roam window', async () => {
    const session = makeSession(900)
    const overlay = makeOverlay(900, 'stray-b12', 0xabcdef)
    const roam = scheduleScreenRoam(overlay.duration, overlay.avatar.droneSeed, overlay)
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
    expect(mockRenderer.draw).toHaveBeenCalledWith(expect.objectContaining({ soloDrone: true, hat: 'stray-b12' }), 0.5)
  })

  it('computes roam box and renders VP9 webm for Golden Snitch', async () => {
    const session = makeSession(900)
    const snitch = makeOverlay(900, 'wizard-snitch', 0x654321)
    const box = computeDroneRoamBox(snitch, session)
    if (!box) throw new Error('Expected Golden Snitch roam box')
    expect(box.pixelWidth % 2).toBe(0)
    expect(box.pixelHeight % 2).toBe(0)
    const roam = scheduleScreenRoam(snitch.duration, snitch.avatar.droneSeed, snitch)
    if (!roam) throw new Error('Expected Golden Snitch roam schedule')
    const rendered = await renderDroneRoamToWebm(snitch, session)
    expect(rendered).toMatchObject({ path: '/out-drone.webm', start: snitch.start + roam.start, duration: roam.duration })
    expect(mockRenderer.draw).toHaveBeenCalledWith(expect.objectContaining({ soloDrone: true, hat: 'wizard-snitch' }), expect.any(Number))
  })
})
