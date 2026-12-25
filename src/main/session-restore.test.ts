import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultAvatarSettings } from '../avatar-types'
import type { LoadedSession, MediaMetadata, SavedSession } from '../types'
import { SessionPathRegistry } from './path-registry'

vi.mock('./media', () => ({
  createProxy: vi.fn(), probeAsset: vi.fn(),
  probeMedia: vi.fn((path: string): Promise<MediaMetadata> => Promise.resolve({ path, name: 'game.mp4', size: 1, modifiedAt: 1,
    width: 320, height: 180, fps: 30, duration: 10, videoCodec: 'h264', hasAudio: true }))
}))
import { restoreSavedSession } from './session-restore'

function project(result: LoadedSession | null): SavedSession {
  if (!result || !('sources' in result)) throw new Error('no project was restored')
  return result
}

let directory = ''
beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'otc-restore-')) })
afterEach(async () => { await rm(directory, { recursive: true, force: true }) })

async function saved(extraOverlays: object[] = []): Promise<{ state: string; text: string }> {
  const video = join(directory, 'game.mp4')
  const image = join(directory, 'sticker.png')
  await writeFile(video, 'video')
  await writeFile(image, 'image')
  const metadata = { path: video, name: 'game.mp4', size: 1, modifiedAt: 1, width: 320, height: 180, fps: 30, duration: 10,
    videoCodec: 'h264', hasAudio: true }
  const text = JSON.stringify({ canvas: { width: 320, height: 180, fps: 30, fit: 'contain' }, sources: [{ id: 's', metadata }],
    segments: [{ id: 'v', sourceId: 's', sourceStart: 0, sourceEnd: 10 }], selectedOverlayId: null, playhead: 0, marks: [],
    overlays: [{ id: 'i', type: 'image', name: 'sticker.png', path: image, start: 0, duration: 2, zIndex: 1, x: 0, y: 0,
      width: 0.2, height: 0.2, opacity: 1 }, ...extraOverlays] })
  const state = join(directory, 'editor-state.json')
  await writeFile(state, text)
  return { state, text }
}

describe('restoring the saved project', () => {
  it('keeps the project and names an overlay whose file is gone', async () => {
    const { state, text } = await saved()
    await rm(join(directory, 'sticker.png'))
    const restored = project(await restoreSavedSession(state, new SessionPathRegistry()))
    expect(restored.segments).toHaveLength(1)
    expect(restored.overlays).toEqual([])
    expect(restored.restoreNotice).toContain('sticker.png')
    const copy = (await readdir(directory)).find((name) => name.startsWith('editor-state.unrestored-'))
    expect(await readFile(join(directory, copy ?? ''), 'utf8')).toBe(text)
  })

  it('keeps a copy of a project whose video is gone and tells where it is', async () => {
    const { state, text } = await saved()
    await rm(join(directory, 'game.mp4'))
    const result = await restoreSavedSession(state, new SessionPathRegistry())
    const copies = (await readdir(directory)).filter((name) => name.startsWith('editor-state.unrestored-'))
    expect(copies).toHaveLength(1)
    expect(await readFile(join(directory, copies[0] ?? ''), 'utf8')).toBe(text)
    expect(result).toEqual({ restoreNotice: expect.stringContaining(join(directory, copies[0] ?? '')) as unknown })
    await restoreSavedSession(state, new SessionPathRegistry())
    expect((await readdir(directory)).filter((name) => name.startsWith('editor-state.unrestored-'))).toHaveLength(1)
  })

  it('keeps the custom portrait path of a disconnected drive in the notice and the kept copy', async () => {
    const portrait = '/media/player/usb/portrait.jpg'
    const avatar = { id: 'a', type: 'avatar', name: 'Cat Avatar', path: portrait, start: 0, duration: 2, zIndex: 2, x: 0.6, y: 0.5,
      width: 0.3, height: 0.38, opacity: 1, avatar: { ...defaultAvatarSettings } }
    const { state, text } = await saved([avatar])
    const restored = project(await restoreSavedSession(state, new SessionPathRegistry()))
    // Tilly stands in so the project opens; the next autosave drops the path, so the copy and the notice must keep it.
    expect(restored.overlays.find((overlay) => overlay.id === 'a')).toMatchObject({ path: 'builtin:tilly' })
    expect(restored.restoreNotice).toContain(portrait)
    const copy = (await readdir(directory)).find((name) => name.startsWith('editor-state.unrestored-'))
    expect(restored.restoreNotice).toContain(join(directory, copy ?? ''))
    expect(await readFile(join(directory, copy ?? ''), 'utf8')).toBe(text)
  })

  it('maps a bundled portrait of a vanished AppImage mount to Tilly without a notice', async () => {
    const avatar = { id: 'a', type: 'avatar', name: 'Cat Avatar', path: '/tmp/.mount_OneTraAb12/resources/resources/tilly.jpg', start: 0,
      duration: 2, zIndex: 2, x: 0.6, y: 0.5, width: 0.3, height: 0.38, opacity: 1, avatar: { ...defaultAvatarSettings } }
    const { state } = await saved([avatar])
    const restored = project(await restoreSavedSession(state, new SessionPathRegistry()))
    expect(restored.overlays.find((overlay) => overlay.id === 'a')).toMatchObject({ path: 'builtin:tilly' })
    expect(restored).not.toHaveProperty('restoreNotice')
  })

  it('opens a v0.4.2 project with an odd screen-recording canvas, undo and redo on the next even size', async () => {
    const { state, text } = await saved()
    const odd = (): object => ({ ...JSON.parse(text) as object, canvas: { width: 1365, height: 767, fps: 30, fit: 'contain' } })
    await writeFile(state, JSON.stringify({ ...odd(), history: [odd()], future: [odd()] }))
    const restored = project(await restoreSavedSession(state, new SessionPathRegistry()))
    expect(restored).not.toHaveProperty('restoreNotice')
    expect([restored, ...restored.history ?? [], ...restored.future ?? []].map((snapshot) => snapshot.canvas))
      .toEqual(Array(3).fill({ width: 1366, height: 768, fps: 30, fit: 'contain' }))
    expect(restored.segments).toEqual([{ id: 'v', sourceId: 's', sourceStart: 0, sourceEnd: 10 }])
    expect(restored.overlays).toHaveLength(1)
  })

  it('restores a complete project without a notice or copy', async () => {
    const { state } = await saved()
    const restored = project(await restoreSavedSession(state, new SessionPathRegistry()))
    expect(restored.overlays).toHaveLength(1)
    expect(restored).not.toHaveProperty('restoreNotice')
    expect(await readdir(directory)).not.toContainEqual(expect.stringMatching(/unrestored/))
  })
})
