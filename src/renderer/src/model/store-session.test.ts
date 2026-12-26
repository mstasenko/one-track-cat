import { describe, expect, it, vi } from 'vitest'
import type { MediaMetadata, SourceSegment } from '@shared/types'
import { defaultTextOverlay, createSession, timelineDuration } from './timeline'
import { transitionPreviewAtOutputTime } from './transitions'
import { useEditorStore } from './store'
import { patchedOverlaySession, restoredEditorState, savedSession } from './store-session'

const metadata: MediaMetadata = {
  path: '/source.mp4', name: 'source.mp4', size: 100, modifiedAt: 1, duration: 10,
  width: 1280, height: 720, fps: 30, videoCodec: 'h264', hasAudio: true
}

function sessionWithOverlays() {
  const session = createSession(metadata)
  session.overlays = [defaultTextOverlay(0, 1), defaultTextOverlay(4, 2)]
  return session
}

describe('overlay session patches', () => {
  it('returns the existing session for clamped no-ops and missing IDs', () => {
    const session = sessionWithOverlays()
    const target = session.overlays[0]
    if (target?.type !== 'text') throw new Error('test text overlay missing')

    expect(patchedOverlaySession(session, target.id, { start: -1 })).toBe(session)
    expect(patchedOverlaySession(session, 'missing-overlay', { text: 'ignored' })).toBe(session)
  })

  it('keeps generated subtitles unselectable and immutable through ordinary editing', () => {
    const session = sessionWithOverlays()
    const caption = { ...defaultTextOverlay(0, 3), narrationId: 'draft-1' }
    session.overlays.push(caption)
    session.selectedOverlayId = session.overlays[0]?.id ?? null
    useEditorStore.setState({ session, history: [], future: [] })
    useEditorStore.getState().selectOverlay(caption.id)
    expect(useEditorStore.getState().session?.selectedOverlayId).toBe(session.selectedOverlayId)
    expect(patchedOverlaySession(session, caption.id, { text: 'Changed', start: 2 })).toBe(session)
  })

  it('clears saved subtitle selections in the project and Undo/Redo snapshots', async () => {
    const session = sessionWithOverlays()
    const caption = { ...defaultTextOverlay(0, 3), narrationId: 'draft-1' }
    session.overlays.push(caption)
    session.selectedOverlayId = caption.id
    Object.defineProperty(window, 'otc', { configurable: true,
      value: { getPathUrl: (path: string) => Promise.resolve(`media:${path}`) } })
    const restored = await restoredEditorState(savedSession(session, [session], [session]))
    expect([restored.session, ...restored.history, ...restored.future].map((snapshot) => snapshot.selectedOverlayId))
      .toEqual([null, null, null])
    expect(restored.session.overlays).toContainEqual(caption)
  })

  it('copies only the edited overlay and retains unrelated identity', () => {
    const session = sessionWithOverlays()
    const target = session.overlays[0]
    const unrelated = session.overlays[1]
    if (target?.type !== 'text' || unrelated?.type !== 'text') {
      throw new Error('test text overlays missing')
    }

    const patched = patchedOverlaySession(session, target.id, { text: 'Edited' })

    expect(patched).not.toBe(session)
    expect(patched.overlays).not.toBe(session.overlays)
    expect(patched.overlays[0]).not.toBe(target)
    const patchedTarget = patched.overlays[0]
    if (patchedTarget?.type !== 'text') throw new Error('patched text overlay missing')
    expect(patchedTarget.text).toBe('Edited')
    expect(patched.overlays[1]).toBe(unrelated)
    expect(session.overlays[0]).toBe(target)
    expect(target.text).toBe('Your text')
  })
})

describe('saved project reload', () => {
  async function reopened(segments: (sourceId: string) => SourceSegment[], playhead = 0) {
    const session = createSession(metadata)
    const inserted = { ...metadata, path: '/inserted.mp4', name: 'inserted.mp4', duration: 2 }
    session.sources.push({ id: 'inserted', metadata: inserted, playbackPath: inserted.path, waveform: [] })
    session.segments = segments(session.sources[0]?.id ?? 'source')
    session.playhead = playhead
    Object.defineProperty(window, 'otc', { configurable: true, value: { getPathUrl: vi.fn((path: string) => Promise.resolve(path)) } })
    const restored = await restoredEditorState(savedSession(session, [session], [session]))
    return [restored.session, ...restored.history, ...restored.future]
  }

  it('keeps explicit hard cuts in the project and its Undo and Redo snapshots without adding fades', async () => {
    const snapshots = await reopened((sourceId) => [
      { id: 'left', sourceId, sourceStart: 0, sourceEnd: 3 },
      { id: 'right', sourceId, sourceStart: 5, sourceEnd: 10 }
    ])
    for (const item of snapshots) {
      expect(timelineDuration(item.segments)).toBe(8)
      expect(item.segments[1]).not.toHaveProperty('transition')
      for (const time of [0, 3.25, 7.9]) expect(transitionPreviewAtOutputTime(item, time)).toBeNull()
    }
  })

  it('does not shorten a clip whose fade asks for footage past its source end, nor move the playhead', async () => {
    const snapshots = await reopened((sourceId) => [
      { id: 'source-segment', sourceId, sourceStart: 0, sourceEnd: 10 },
      { id: 'inserted-segment', sourceId: 'inserted', sourceStart: 0, sourceEnd: 2, transition: { effect: 'fade', duration: 1 } }
    ], 10.5)
    for (const item of snapshots) {
      expect(item.segments[0]).toMatchObject({ sourceEnd: 10 })
      expect(item.playhead).toBe(10.5)
    }
  })

  it('commits edits that add an optional property omitted on a restored session', async () => {
    const base = createSession(metadata)
    const saved = savedSession(base)
    delete saved.faceBlurs
    Object.defineProperty(window, 'otc', { configurable: true, value: { getPathUrl: vi.fn((path: string) => Promise.resolve(path)) } })
    const restored = await restoredEditorState(saved)
    expect('faceBlurs' in restored.session).toBe(false)

    useEditorStore.setState({ session: restored.session, history: [], future: [] })
    useEditorStore.getState().applyFaceBlur({
      sensitivity: 0.5, detail: 'standard', holdSeconds: 0.3, strength: 0.7, style: 'pixelate'
    })
    const updated = useEditorStore.getState()
    expect(updated.session?.faceBlurs).toHaveLength(1)
    expect(updated.history).toHaveLength(1)
  })
})
