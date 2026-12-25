import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AvatarOverlay, EditSession } from '@shared/types'
import type { AvatarPose } from '../avatar/types'
import { createSession } from '../model/timeline'
import { defaultAvatarOverlay } from '../model/avatar-overlay'
import type { PreviewAudioMixer } from './usePreviewAudioMixer'

interface FakeRenderer {
  canvas: HTMLCanvasElement
  draw: ReturnType<typeof vi.fn>
  dispose: ReturnType<typeof vi.fn>
  lost: boolean
}
const renderers = vi.hoisted(() => [] as FakeRenderer[])
const createAvatarRenderer = vi.hoisted(() => vi.fn())
vi.mock('../avatar/webgl', () => ({ createAvatarRenderer }))

import { AvatarInspector } from './AvatarInspector'
import { PreviewOverlays } from './PreviewOverlays'

const metadata = { path: '/source.mp4', name: 'source.mp4', size: 100, modifiedAt: 1, duration: 60,
  width: 1280, height: 720, fps: 30, videoCodec: 'h264', hasAudio: true }
const mixer: PreviewAudioMixer = { register: () => () => undefined, setGain: () => undefined, resume: () => undefined }
let container: HTMLDivElement
let root: Root
let frames = new Map<number, FrameRequestCallback>()
let nextFrameId = 1
let clock = 0

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  frames = new Map()
  clock = 1000
  renderers.length = 0
  createAvatarRenderer.mockImplementation((canvas: HTMLCanvasElement) => {
    const fake: FakeRenderer = { canvas, draw: vi.fn(), dispose: vi.fn(), lost: false }
    renderers.push(fake)
    return Promise.resolve({ draw: fake.draw, dispose: fake.dispose, isContextLost: () => fake.lost, setPhoto: vi.fn() })
  })
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(nextFrameId, callback)
    return nextFrameId++
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id) })
  // The turn starts at performance.now() and goes on with the frame times: both are this test's clock.
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  vi.stubGlobal('otc', {
    getPathUrl: (path: string) => Promise.resolve(`media://${path}`),
    avatar: { defaults: () => Promise.resolve({ coatPath: '/coat.png' }) }
  })
})

afterEach(() => {
  act(() => root.unmount())
  // Closing the list restores the item preview at its next frame; run it, so the next test starts with none.
  runFrame()
  container.remove()
  createAvatarRenderer.mockReset()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const settle = async (): Promise<void> => { for (let step = 0; step < 6; step += 1) await act(async () => { await Promise.resolve() }) }

/** Runs the frames queued so far, `step` ms after the last ones (60 Hz by default). */
function runFrame(step = 1000 / 60): void {
  clock += step
  const queued = [...frames.values()]
  frames.clear()
  act(() => { for (const callback of queued) callback(clock) })
}

/** Runs 60 Hz frames until the cat draws again; the turn draws at most every fourth frame. */
function drawNext(cat: FakeRenderer): void {
  const before = cat.draw.mock.calls.length
  for (let step = 0; step < 8 && cat.draw.mock.calls.length === before; step += 1) runFrame()
  expect(cat.draw.mock.calls.length).toBe(before + 1)
}

const poses = (cat: FakeRenderer): Partial<AvatarPose>[] => cat.draw.mock.calls.map(([pose]) => pose as Partial<AvatarPose>)
const lastPose = (cat: FakeRenderer): Partial<AvatarPose> | undefined => poses(cat).at(-1)
const stageCanvas = (): HTMLCanvasElement | null => container.querySelector('canvas.avatar-preview-canvas')
const option = (value: string): Element | null => container.querySelector(`[role="option"][data-value="${value}"]`)
const hover = (value: string): void => { act(() => { option(value)?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) }) }
const leaveList = (): void => {
  act(() => { container.querySelector('[role="listbox"]')?.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })) })
}
const openList = (label: string): void => {
  act(() => { container.querySelector<HTMLButtonElement>(`button[role="combobox"][aria-label="${label}"]`)?.click() })
}
const pressEscape = (): void => {
  act(() => { container.querySelector('input[role="combobox"]')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
}

interface Stage { session: EditSession; onChange: ReturnType<typeof vi.fn> }

/** The stage at `outputTime` with the inspector of the first avatar; the avatars cover 2 s to 6 s and fade in and out. */
async function mountStage(outputTime: number, { playing = false, avatars = 1 } = {}): Promise<Stage> {
  const session = createSession(metadata)
  session.overlays = Array.from({ length: avatars }, (_, index): AvatarOverlay => {
    const cat = defaultAvatarOverlay(session, '/cat.png')
    return { ...cat, id: `cat-${String(index)}`, start: 2, duration: 4, animation: 'fade', avatar: { ...cat.avatar, hat: 'beanie' } }
  })
  const overlay = session.overlays[0] as AvatarOverlay
  const onChange = vi.fn()
  await act(async () => {
    root.render(<>
      <PreviewOverlays session={session} playing={playing} outputTime={outputTime} stageRef={{ current: null }} onSelect={vi.fn()}
        onChange={vi.fn()} onGestureStart={vi.fn()} onGestureEnd={vi.fn()} onGestureCancel={vi.fn()} mixer={mixer} />
      <AvatarInspector overlay={overlay} onChange={onChange} />
    </>)
    await Promise.resolve()
  })
  await settle()
  return { session, onChange }
}

/** Points at `value` in the open list and runs the frame that hands it to the stage. */
async function pointAt(value: string): Promise<void> {
  hover(value)
  runFrame()
  await settle()
}

function onlyCat(): FakeRenderer {
  expect(renderers).toHaveLength(1)
  const [cat] = renderers
  if (!cat) throw new Error('The stage has no cat')
  return cat
}

describe('stage cat while the wardrobe points at an item', () => {
  it('turns and talks with the pointed-at item, then draws the chosen look still again, without an edit', async () => {
    const { session, onChange } = await mountStage(3)
    const before = structuredClone(session.overlays)
    const cat = onlyCat()
    expect(poses(cat)).toEqual([expect.objectContaining({ hat: 'beanie', yaw: 0, open: 0 })])

    openList('Hat')
    await settle()
    expect(cat.draw).toHaveBeenCalledTimes(1)

    // The turn starts at once from the still frontal picture.
    await pointAt('crown')
    expect(cat.draw).toHaveBeenCalledTimes(2)
    expect(lastPose(cat)).toMatchObject({ hat: 'crown', yaw: 0, open: 0 })
    for (let step = 0; step < 12; step += 1) drawNext(cat)
    const turning = poses(cat).slice(1)
    expect(new Set(turning.map((pose) => Math.round(pose.yaw ?? 0))).size).toBeGreaterThan(3)
    expect(Math.max(...turning.map((pose) => pose.open ?? 0))).toBeGreaterThan(0)
    expect(turning.every((pose) => pose.hat === 'crown' && (pose.open ?? 0) <= 0.45 && pose.droneDetached === false)).toBe(true)

    leaveList()
    runFrame()
    expect(lastPose(cat)).toMatchObject({ hat: 'beanie', yaw: 0, open: 0 })
    const drawn = cat.draw.mock.calls.length
    for (let step = 0; step < 10; step += 1) runFrame()
    expect(cat.draw).toHaveBeenCalledTimes(drawn)
    expect(frames.size).toBe(0)

    expect(onChange).not.toHaveBeenCalled()
    expect(session.overlays).toEqual(before)
    expect(createAvatarRenderer).toHaveBeenCalledTimes(1)
  })

  it('stops turning and restores the chosen look when the list closes', async () => {
    await mountStage(3)
    const cat = onlyCat()
    openList('Hat')
    await pointAt('crown')
    drawNext(cat)
    pressEscape()
    runFrame()
    expect(lastPose(cat)).toMatchObject({ hat: 'beanie', yaw: 0 })
    const drawn = cat.draw.mock.calls.length
    for (let step = 0; step < 10; step += 1) runFrame()
    expect(cat.draw).toHaveBeenCalledTimes(drawn)
  })

  it('waits four times as long as a slow frame took before it turns further', async () => {
    await mountStage(3)
    const cat = onlyCat()
    openList('Hat')
    await pointAt('crown')
    drawNext(cat)
    const drawn = cat.draw.mock.calls.length
    // The frame after the draw comes 300 ms late (software WebGL): the next draw is due 1200 ms after it.
    runFrame(300)
    for (let step = 0; step < 50; step += 1) runFrame()
    expect(cat.draw).toHaveBeenCalledTimes(drawn)
    for (let step = 0; step < 5; step += 1) runFrame()
    expect(cat.draw).toHaveBeenCalledTimes(drawn + 1)
  })

  it('draws only the newest of several pointed-at items, after twice the cost of the last frame', async () => {
    await mountStage(3)
    const cat = onlyCat()
    openList('Hat')
    await pointAt('crown')
    drawNext(cat)
    const drawn = cat.draw.mock.calls.length
    runFrame(300)
    hover('none')
    hover('angel-halo')
    // Due 600 ms after the draw: 317 ms now, 16 frames to 583 ms, then the draw within three more frames.
    for (let step = 0; step < 16; step += 1) runFrame()
    expect(cat.draw).toHaveBeenCalledTimes(drawn)
    for (let step = 0; step < 3; step += 1) runFrame()
    expect(poses(cat).slice(drawn).map((pose) => pose.hat)).toEqual(['angel-halo'])
  })

  it('draws each pointed-at item once and still when the system asks for reduced motion', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce') }))
    await mountStage(3)
    const cat = onlyCat()
    openList('Hat')
    await pointAt('crown')
    for (let step = 0; step < 10; step += 1) runFrame()
    await pointAt('angel-halo')
    for (let step = 0; step < 10; step += 1) runFrame()
    expect(poses(cat).map((pose) => [pose.hat, pose.yaw, pose.open])).toEqual([['beanie', 0, 0], ['crown', 0, 0], ['angel-halo', 0, 0]])
    expect(frames.size).toBe(0)
  })

  it('shows the cat at its place outside its span while an item is pointed at, and gives the renderer back after', async () => {
    const { session, onChange } = await mountStage(8, { playing: true })
    const before = structuredClone(session.overlays)
    expect(stageCanvas()).toBeNull()
    openList('Hat')
    await settle()
    expect(stageCanvas()).toBeNull()

    await pointAt('crown')
    const cat = onlyCat()
    expect(stageCanvas()).toBe(cat.canvas)
    // Past the span the fade-out would hide the cat while playing; the wardrobe keeps it fully shown.
    expect(cat.canvas.style.opacity).toBe('')
    expect(lastPose(cat)).toMatchObject({ hat: 'crown', yaw: 0 })
    drawNext(cat)

    leaveList()
    runFrame()
    expect(stageCanvas()).toBeNull()
    expect(cat.dispose).toHaveBeenCalledTimes(1)
    expect(frames.size).toBe(0)
    expect(onChange).not.toHaveBeenCalled()
    expect(session.overlays).toEqual(before)
  })

  it('keeps an entrance animation from hiding the pointed-at item while playing', async () => {
    await mountStage(2, { playing: true })
    const cat = onlyCat()
    expect(cat.canvas.style.opacity).toBe('0')
    openList('Hat')
    await pointAt('crown')
    expect(cat.canvas.style.opacity).toBe('')
    leaveList()
    runFrame()
    expect(cat.canvas.style.opacity).toBe('0')
  })

  it('turns only the avatar whose wardrobe is open', async () => {
    await mountStage(3, { avatars: 2 })
    expect(renderers).toHaveLength(2)
    const [shown, other] = renderers as [FakeRenderer, FakeRenderer]
    openList('Hat')
    await pointAt('crown')
    for (let step = 0; step < 4; step += 1) drawNext(shown)
    expect(lastPose(shown)?.hat).toBe('crown')
    expect(poses(other)).toEqual([expect.objectContaining({ hat: 'beanie', yaw: 0 })])
  })

  it('draws a wider canvas at once when pointed-at neckwear widens it', async () => {
    await mountStage(3)
    const cat = onlyCat()
    openList('Neckwear')
    await pointAt('bowtie')
    drawNext(cat)
    const drawn = cat.draw.mock.calls.length
    expect(cat.canvas.width).toBe(cat.canvas.height)
    // The new size clears the picture: it is drawn in the same frame, not after the paced wait.
    hover('angel-light-wings')
    runFrame()
    expect(cat.canvas.width).toBeGreaterThan(cat.canvas.height)
    expect(poses(cat).slice(drawn).map((pose) => pose.neckwear)).toEqual(['angel-light-wings'])
  })

  it('stops drawing while the context is lost', async () => {
    await mountStage(3)
    const cat = onlyCat()
    openList('Hat')
    await pointAt('crown')
    drawNext(cat)
    cat.lost = true
    const drawn = cat.draw.mock.calls.length
    for (let step = 0; step < 20; step += 1) runFrame()
    expect(cat.draw).toHaveBeenCalledTimes(drawn)
  })
})
