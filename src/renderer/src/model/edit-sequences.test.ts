import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  focusZoomAmounts, freezeDurations, legacyTransitionEffects, transitionEffects, videoSpeeds, type AvatarApi, type FaceBlurSettings, type MediaMetadata
} from '@shared/types'
import { parseSavedSession } from '../../../main/validation'
import { metadata, resetEditorStore } from '../../../../tests/editor-store-fixtures'
import { pick, random } from '../../../../tests/random'
import { useEditorStore } from './store'
import { restoredEditorState, savedSession } from './store-session'
import { createSession, timelineDuration } from './timeline'

vi.mock('./video-picker', () => ({ chooseVideo: () => window.otc.openVideo() }))

// Seeded sequences of real editor actions: every project they leave must pass the main process's save check, and
// must still pass after a reload. A failure names its seed and its steps; rerun one case with `seeds = [seed]`.
// The 63.4 s source, 30 fps frame times and the 7.3 s insert are the lengths whose float sums broke saving (B1).
const seeds = Array.from({ length: 200 }, (_, index) => index + 1)
const fps = 30
const source: MediaMetadata = { ...metadata, duration: 63.4, fps }
const clip: MediaMetadata = { ...metadata, path: '/clip.mp4', name: 'clip.mp4', duration: 7.3 }
const blur: FaceBlurSettings = { sensitivity: 0.75, detail: 'small', holdSeconds: 0.4, strength: 0.8, style: 'pixelate' }

const store = useEditorStore.getState
const total = (): number => timelineDuration(store().session?.segments ?? [])
// Intro and Outro offer only the legacy effects, cuts and inserts all of them (TransitionControls.tsx).
const transition = (next: () => number, effects = transitionEffects) => ({ effect: pick(next, effects), duration: pick(next, [0.3, 0.8, 1.5]) })
const overlay = (next: () => number) => {
  const overlays = store().session?.overlays ?? []
  return overlays.length ? pick(next, overlays) : undefined
}
// Restore clamps overlays to the timeline, which can move a float sum by one ulp (73.7 against 73.69999999999999).
const rounded = (value: unknown): unknown =>
  JSON.parse(JSON.stringify(value, (_key, item: unknown) => typeof item === 'number' ? Number(item.toFixed(9)) : item))
// A timeline drag keeps the block inside the video (TimelineOverlays.tsx).
const dragStart = (next: () => number, duration: number): number => Math.max(0, Math.min(total() - duration, next() * total()))

// A frame time, sometimes the exact end, where playback stops.
function seek(next: () => number): void {
  store().setPlayhead(next() < 0.1 ? total() : Math.round(next() * total() * fps) / fps)
}

const actions: Record<string, (next: () => number) => void | Promise<void>> = {
  mark(next) { seek(next); store().addMark() },
  clearMark(next) { store().clearMark(pick(next, ['left', 'right'] as const)) },
  cut(next) { seek(next); store().removeMarked(next() < 0.3 ? transition(next) : null) },
  speed(next) { seek(next); store().setSpeed(pick(next, videoSpeeds)) },
  zoom(next) { seek(next); store().addFocusZoom(pick(next, focusZoomAmounts), next(), next(), 0.4, pick(next, ['frame', 'circle'] as const)) },
  unzoom(next) { seek(next); store().removeFocusZoom() },
  blur(next) { seek(next); store().applyFaceBlur(blur) },
  freeze(next) { seek(next); store().insertFreeze(pick(next, freezeDurations)) },
  unfreeze(next) { seek(next); store().removeFreeze() },
  replay(next) { seek(next); store().insertReplay() },
  unreplay(next) { seek(next); store().removeReplay() },
  transition(next) {
    store().applyVideoTransition(pick(next, ['start', 'end'] as const), next() < 0.8 ? transition(next, legacyTransitionEffects) : undefined)
  },
  async insert(next) { seek(next); await store().insertVideo(next() < 0.5 ? { into: transition(next), back: transition(next) } : {}) },
  text(next) { seek(next); store().addText() },
  async image(next) { seek(next); await store().addAsset({ type: 'image', name: 'cat.png', path: '/cat.png' }) },
  async avatar(next) { seek(next); await store().addAvatar() },
  move(next) {
    const item = overlay(next)
    if (item) store().updateOverlay(item.id, next() < 0.5 ? { start: next() * total() } : { duration: next() * total() })
  },
  drag(next) {
    const item = overlay(next)
    if (!item) return
    store().beginOverlayGesture()
    store().updateOverlayGesture(item.id, { start: dragStart(next, item.duration) })
    if (next() < 0.3) store().undo()
    store().updateOverlayGesture(item.id, { start: dragStart(next, item.duration) })
    store().commitOverlayGesture()
  },
  remove(next) { store().selectOverlay(overlay(next)?.id ?? null); store().removeSelectedOverlay() },
  undo() { store().undo() },
  redo() { store().redo() }
}
const names = Object.keys(actions)

beforeEach(() => {
  const bridge = resetEditorStore()
  vi.mocked(bridge.openVideo).mockResolvedValue(clip.path)
  vi.mocked(bridge.probe).mockResolvedValue(clip)
  bridge.avatar = { defaults: vi.fn().mockResolvedValue({ photoPath: '/cat.jpg', coatPath: '/coat.png' }) } as unknown as AvatarApi
})

describe('random edit sequences', () => {
  it.each(seeds)('leave a project that saves and reloads (seed %i)', async (seed) => {
    const next = random(seed)
    useEditorStore.setState({ session: createSession(source) })
    const steps: string[] = []
    for (let count = 10 + Math.floor(next() * 21); steps.length < count;) {
      const name = pick(next, names)
      steps.push(name)
      await actions[name]?.(next)
      expect(store().error, `seed ${seed} after ${steps.join(', ')}`).toBeNull()
    }
    const { session, history, future } = store()
    if (!session) throw new Error(`seed ${seed}: no session after ${steps.join(', ')}`)
    // As the app does: the save request crosses IPC (a structured clone), the file is JSON, reopening saves again.
    const check = (value: unknown) => {
      try { return parseSavedSession(value) } catch (error) {
        throw new Error(`seed ${seed} after ${steps.join(', ')}: ${(error as Error).message}`, { cause: error })
      }
    }
    const saved = check(structuredClone(savedSession(session, history, future)))
    const reopened = await restoredEditorState(check(JSON.parse(JSON.stringify(saved))))
    // One comparison covers the JSON file, the renderer restore and both Undo and Redo stacks.
    expect(rounded(check(structuredClone(savedSession(reopened.session, reopened.history, reopened.future))))).toEqual(rounded(saved))
  })
})
