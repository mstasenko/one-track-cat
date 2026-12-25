import { beforeEach, describe, expect, it, vi } from 'vitest'
import { metadata, resetEditorStore } from '../../../../tests/editor-store-fixtures'
import { useEditorStore } from './store'
import { createSession } from './timeline'

vi.mock('./video-picker', () => ({ chooseVideo: () => window.otc.openVideo() }))

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child)
  }
  return value
}


function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => { resolve = res })
  return { promise, resolve }
}

beforeEach(() => { resetEditorStore() })

describe('editor history immutability', () => {
  it('shares waveform storage across many edits and preserves frozen snapshots', () => {
    const session = createSession(metadata)
    const waveform = Array.from({ length: 50_000 }, (_, index) => index / 50_000)
    const source = session.sources[0]
    if (!source) throw new Error('source missing')
    source.waveform = waveform
    deepFreeze(session)
    useEditorStore.setState({ session, history: [], future: [] })

    for (let index = 0; index < 50; index += 1) useEditorStore.getState().addText()
    const current = useEditorStore.getState().session
    if (!current) throw new Error('session missing after edits')
    const snapshots = [...useEditorStore.getState().history, current]
    snapshots.forEach(deepFreeze)
    expect(useEditorStore.getState().history).toHaveLength(50)
    expect(new Set(snapshots.map((snapshot) => snapshot.sources[0]?.waveform)).size).toBe(1)

    const beforeUndo = current
    const undoTarget = useEditorStore.getState().history.at(-1)
    if (!undoTarget) throw new Error('undo target missing')
    useEditorStore.getState().undo()
    expect(useEditorStore.getState().session).toBe(undoTarget)
    expect(useEditorStore.getState().future[0]).toBe(beforeUndo)
    useEditorStore.getState().redo()
    expect(useEditorStore.getState().session).toBe(beforeUndo)

    const overlay = beforeUndo.overlays[0]
    if (!overlay || overlay.type === 'audio') throw new Error('visual overlay missing')
    const beforeGesture = useEditorStore.getState().session
    if (!beforeGesture) throw new Error('gesture session missing')
    useEditorStore.getState().beginOverlayGesture()
    expect(useEditorStore.getState().gesture).toBe(beforeGesture)
    useEditorStore.getState().updateOverlayGesture(overlay.id, { x: 0.4 })
    expect(useEditorStore.getState().session).not.toBe(beforeGesture)
    useEditorStore.getState().cancelOverlayGesture()
    expect(useEditorStore.getState().session).toBe(beforeGesture)
    useEditorStore.getState().beginOverlayGesture()
    useEditorStore.getState().updateOverlayGesture(overlay.id, { x: 0.4 })
    useEditorStore.getState().commitOverlayGesture()
    expect(useEditorStore.getState().history.at(-1)).toBe(beforeGesture)
  })

  it('undo during a drag cancels the drag and keeps later moves out of the session', () => {
    useEditorStore.setState({ session: createSession(metadata), history: [], future: [] })
    const store = useEditorStore.getState
    store().addText()
    const beforeEdit = store().session
    const id = beforeEdit?.overlays[0]?.id ?? ''
    store().updateOverlay(id, { x: 0.2 })
    const edited = store().session
    store().beginOverlayGesture()
    store().updateOverlayGesture(id, { start: 4 })
    store().undo()
    expect(store().session).toBe(edited)
    store().updateOverlayGesture(id, { start: 6 })
    store().commitOverlayGesture()
    expect(store().session).toBe(edited)
    store().undo()
    expect(store().session).toBe(beforeEdit)
  })

  it('deleting an item while dragging it records one Undo step from before the drag', () => {
    useEditorStore.setState({ session: createSession(metadata), history: [], future: [] })
    const store = useEditorStore.getState
    const empty = store().session
    store().addText()
    const beforeDrag = store().session
    const id = beforeDrag?.overlays[0]?.id ?? ''
    store().beginOverlayGesture()
    store().updateOverlayGesture(id, { start: 5 })
    store().removeSelectedOverlay()
    store().updateOverlayGesture(id, { start: 6 })
    store().commitOverlayGesture()
    expect(store().session?.overlays).toEqual([])
    store().undo()
    expect(store().session).toBe(beforeDrag)
    store().undo()
    expect(store().session).toBe(empty)
  })

  it('does not add an Undo entry for a normalized no-op', () => {
    const session = createSession(metadata)
    useEditorStore.setState({ session, history: [], future: [] })
    useEditorStore.getState().addText()
    const overlay = useEditorStore.getState().session?.overlays[0]
    if (!overlay || overlay.type === 'audio') throw new Error('visual overlay missing')
    const historyLength = useEditorStore.getState().history.length
    useEditorStore.getState().updateOverlay(overlay.id, { x: overlay.x })
    expect(useEditorStore.getState().history).toHaveLength(historyLength)
  })

  it('serializes only changed session fields during mutation comparison', () => {
    const session = createSession(metadata)
    useEditorStore.setState({ session, history: [], future: [] })
    useEditorStore.getState().addText()
    const current = useEditorStore.getState().session
    if (!current) throw new Error('session missing')
    const sourceArray = current.sources
    const source = current.sources[0]
    if (!source) throw new Error('source missing')
    const stringify = vi.spyOn(JSON, 'stringify')

    const overlay = current.overlays[0]
    if (!overlay || overlay.type === 'audio') throw new Error('visual overlay missing')
    useEditorStore.getState().updateOverlay(overlay.id, { x: 0.4 })
    useEditorStore.getState().setPlayhead(2)
    useEditorStore.getState().addMark()

    expect(stringify.mock.calls.some(([value]) => value === sourceArray || value === source)).toBe(false)
    stringify.mockRestore()
  })

  it('keeps timeline edits safe when their current session is frozen', () => {
    const selectedRange = (): ReturnType<typeof createSession> => {
      const session = createSession(metadata)
      session.marks = [2, 4]
      session.playhead = 3
      return session
    }
    const exercise = (edit: () => void): void => {
      const session = selectedRange()
      deepFreeze(session)
      useEditorStore.setState({ session, history: [], future: [] })
      edit()
      expect(useEditorStore.getState().history).toHaveLength(1)
      expect(useEditorStore.getState().session).not.toBe(session)
    }

    const pointSession = createSession(metadata)
    pointSession.playhead = 2
    deepFreeze(pointSession)
    useEditorStore.setState({ session: pointSession, history: [], future: [] })
    useEditorStore.getState().addMark()
    expect(useEditorStore.getState().history).toHaveLength(1)
    exercise(() => useEditorStore.getState().removeMarked())
    exercise(() => useEditorStore.getState().setSpeed(0.5))
    exercise(() => useEditorStore.getState().addFocusZoom(1.5, 0.5, 0.5))
    exercise(() => useEditorStore.getState().insertFreeze(1))
    exercise(() => useEditorStore.getState().insertReplay())
  })

  it('keeps an earlier Undo snapshot isolated from a delayed waveform patch', async () => {
    const waveform = deferred<number[]>()
    vi.mocked(window.otc.waveform).mockReturnValue(waveform.promise)
    const loading = useEditorStore.getState().loadVideo('/source.mp4')
    await vi.waitFor(() => expect(useEditorStore.getState().session).not.toBeNull())
    useEditorStore.getState().addText()
    const previous = useEditorStore.getState().history.at(-1)
    if (!previous) throw new Error('history snapshot missing')
    deepFreeze(previous)

    waveform.resolve([0.1, 0.8])
    await loading
    await vi.waitFor(() => expect(useEditorStore.getState().session?.sources[0]?.waveform).toEqual([0.1, 0.8]))
    expect(previous.sources[0]?.waveform).toEqual([])
    expect(useEditorStore.getState().session?.sources[0]).not.toBe(previous.sources[0])
  })

})
