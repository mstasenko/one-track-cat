import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AvatarOverlay } from '@shared/types'
import { scheduleScreenRoam } from '../avatar/drone-event'
import type { AvatarPose } from '../avatar/types'
import { createSession } from '../model/timeline'
import * as avatarOverlayModule from '../model/avatar-overlay'
import { avatarFullPreviewKey, clearAvatarRendererCache, defaultAvatarOverlay } from '../model/avatar-overlay'
import { setAppliedAvatarPreview } from '../model/avatar-preview-cache'
import { previewAvatarItem } from '../model/avatar-item-preview'

const draw = vi.hoisted(() => vi.fn())
vi.mock('../avatar/webgl', () => ({
  createAvatarRenderer: vi.fn(() => Promise.resolve({ draw, setPhoto: vi.fn(() => Promise.resolve(null)), isContextLost: () => false, dispose: vi.fn() }))
}))

import { AvatarCanvas } from './AvatarCanvas'
import { AvatarInspector } from './AvatarInspector'

const metadata = { path: '/source.mp4', name: 'source.mp4', size: 100, modifiedAt: 1, duration: 1200,
  width: 1280, height: 720, fps: 30, videoCodec: 'h264', hasAudio: true }
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  vi.stubGlobal('otc', {
    getPathUrl: (path: string) => Promise.resolve(`media://${path}`),
    avatar: { defaults: () => Promise.resolve({ coatPath: '/coat.png' }) }
  })
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  draw.mockClear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function drawnPose(overlay: AvatarOverlay, outputTime: number): Promise<Partial<AvatarPose> | undefined> {
  const session = createSession(metadata)
  for (let step = 0; step < 6; step += 1) {
    await act(async () => {
      root.render(<AvatarCanvas session={session} overlay={overlay} outputTime={outputTime} playing={false} />)
      await Promise.resolve()
    })
  }
  expect(draw).toHaveBeenCalled()
  return draw.mock.calls.at(-1)?.[0] as Partial<AvatarPose> | undefined
}

describe('static avatar preview', () => {
  it('leaves the pet away from the cat while the separate roaming pet flies', async () => {
    const session = createSession(metadata)
    const overlay = { ...defaultAvatarOverlay(session, '/cat.png'), start: 0, duration: 1200 }
    overlay.avatar = { ...overlay.avatar, pet: 'neon-helper-drone', droneSeed: 2710938419 }
    const roam = scheduleScreenRoam(overlay.duration, overlay.avatar.droneSeed, 'neon-helper-drone',
      { x: overlay.x, y: overlay.y, width: overlay.width, height: overlay.height })
    if (!roam) throw new Error('Expected a screen roam')

    expect((await drawnPose(overlay, roam.start + roam.duration / 2))?.droneDetached).toBe(true)
    expect((await drawnPose(overlay, Math.max(0, roam.start - 30)))?.droneDetached).toBeFalsy()
    const grounded = { ...overlay, avatar: { ...overlay.avatar, pet: 'alley-goldfish-bag' as const } }
    expect((await drawnPose(grounded, roam.start + roam.duration / 2))?.droneDetached).toBe(false)
  })

  it('keeps a pointed-at pet on the cat unless the chosen pet roams', async () => {
    const session = createSession(metadata)
    const overlay = { ...defaultAvatarOverlay(session, '/cat.png'), start: 0, duration: 1200 }
    overlay.avatar = { ...overlay.avatar, hat: 'beanie', droneSeed: 2710938419 }
    const roam = scheduleScreenRoam(overlay.duration, overlay.avatar.droneSeed, 'neon-helper-drone',
      { x: overlay.x, y: overlay.y, width: overlay.width, height: overlay.height })
    if (!roam) throw new Error('Expected a screen roam')
    const hover = async (pet: AvatarOverlay['avatar']['pet'] | null): Promise<void> => {
      await act(async () => {
        previewAvatarItem(overlay.id, pet ? { pet } : null)
        await new Promise((resolve) => requestAnimationFrame(resolve))
      })
    }
    const mid = roam.start + roam.duration / 2
    // Still pictures under reduced motion: the cat draws each change at once instead of at its next turning picture.
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce') }))
    try {
      // SoloDroneOverlay roams only a chosen pet, so the cat must keep this one at home.
      await hover('neon-helper-drone')
      expect(await drawnPose(overlay, mid)).toMatchObject({ hat: 'beanie', pet: 'neon-helper-drone', droneDetached: false })
      await hover('wizard-winged-orb')
      const chosen = { ...overlay, avatar: { ...overlay.avatar, pet: 'neon-helper-drone' as const } }
      expect(await drawnPose(chosen, mid)).toMatchObject({ hat: 'beanie', pet: 'wizard-winged-orb', droneDetached: true })
      await hover('alley-goldfish-bag')
      expect(await drawnPose(chosen, mid)).toMatchObject({ pet: 'alley-goldfish-bag', droneDetached: false })
    } finally {
      await hover(null)
    }
  })
})

describe('item picker preview', () => {
  // Renderer creation, photo and media URL lookups settle over a few microtask rounds.
  const settle = async (): Promise<void> => { for (let step = 0; step < 6; step += 1) await act(async () => { await Promise.resolve() }) }
  const nextFrame = async (): Promise<void> => {
    await act(async () => { await new Promise((resolve) => requestAnimationFrame(resolve)) })
    await settle()
  }

  it('draws a pointed-at item on the live avatar without an edit or a cache entry, then restores the applied video', async () => {
    const session = createSession(metadata)
    const overlay = { ...defaultAvatarOverlay(session, '/cat.png'), start: 0, duration: 10 }
    session.overlays = [overlay]
    const realKey = avatarFullPreviewKey(session, overlay)
    const hoveredKey = avatarFullPreviewKey(session, { ...overlay, avatar: { ...overlay.avatar, hat: 'crown' } })
    clearAvatarRendererCache()
    setAppliedAvatarPreview(overlay.id, { path: '/tmp/applied.webm', url: 'media:///tmp/applied.webm', key: realKey, fps: 24 })
    const noted = vi.spyOn(avatarOverlayModule, 'noteLatestOverlayKey')
    const hydrated = vi.spyOn(avatarOverlayModule, 'hydrateCachedAvatarPreview')
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
    const onChange = vi.fn()
    const view = (): React.JSX.Element => <>
      <AvatarCanvas session={session} overlay={overlay} outputTime={1} playing={false} />
      <AvatarInspector overlay={overlay} session={session} onChange={onChange} />
    </>
    await act(async () => { root.render(view()); await Promise.resolve() })
    await settle()
    expect(container.querySelector('video.avatar-preview-canvas')).not.toBeNull()

    act(() => { container.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Hat"]')?.click() })
    const crown = container.querySelector('[role="option"][data-value="crown"]')
    act(() => { crown?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    await nextFrame()
    expect(container.querySelector('video.avatar-preview-canvas')).toBeNull()
    expect(draw.mock.calls.at(-1)?.[0]).toMatchObject({ hat: 'crown' })

    act(() => { container.querySelector('[role="listbox"]')?.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })) })
    await nextFrame()
    expect(container.querySelector('video.avatar-preview-canvas')).not.toBeNull()
    expect(onChange).not.toHaveBeenCalled()
    expect(noted.mock.calls.every(([, key]) => key === realKey)).toBe(true)
    expect(noted.mock.calls.some(([, key]) => key === hoveredKey)).toBe(false)
    expect(hydrated).not.toHaveBeenCalled()
    act(() => { root.render(null) })
    clearAvatarRendererCache()
  })
})
