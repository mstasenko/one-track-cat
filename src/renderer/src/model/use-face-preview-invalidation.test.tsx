import { act, useLayoutEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EditSession, FacePreviewResult } from '@shared/types'
import { useFacePreview, type FacePreviewState } from './use-face-preview'
import * as exportRequest from './export-request'

const sourceSession: EditSession = {
  canvas: { width: 320, height: 180, fps: 30, fit: 'contain' },
  sources: [{
    id: 'source',
    metadata: {
      path: '/source.mp4', name: 'source.mp4', size: 1, modifiedAt: 1, duration: 10,
      width: 320, height: 180, fps: 30, videoCodec: 'h264', hasAudio: false
    },
    playbackPath: '/source.mp4', waveform: []
  }],
  segments: [{ id: 'segment', sourceId: 'source', sourceStart: 0, sourceEnd: 10 }],
  overlays: [], selectedOverlayId: null, playhead: 3, marks: [], focusZooms: [],
  faceBlurs: [{
    id: 'face', start: 2, duration: 4, sensitivity: 0.7, detail: 'standard',
    holdSeconds: 0.3, strength: 0.7, style: 'blur'
  }],
  videoTransitions: []
}

const transitionedSession: EditSession = {
  ...sourceSession,
  videoTransitions: [{
    id: 'range-transition', start: 0, duration: 1,
    into: { effect: 'fade', duration: 0.5 }
  }]
}

let root: Root | undefined
let container: HTMLDivElement | undefined
let currentState: FacePreviewState | undefined

function PreviewHarness({ session, onError = vi.fn() }: { session: EditSession; onError?: (message: string) => void }): React.JSX.Element {
  const state = useFacePreview(session, null, onError)
  useLayoutEffect(() => { currentState = state })
  return <output data-url={state.renderedPreview?.url ?? ''} />
}

function renderSession(currentSession: EditSession, onError?: (message: string) => void): void {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() => { root?.render(<PreviewHarness session={currentSession} onError={onError} />) })
}

function outputUrl(): string {
  return container?.querySelector('output')?.getAttribute('data-url') ?? ''
}

function deferredRestore(): { promise: Promise<FacePreviewResult[]>; resolve: (value: FacePreviewResult[]) => void } {
  let resolve!: (value: FacePreviewResult[]) => void
  const promise = new Promise<FacePreviewResult[]>((finish) => { resolve = finish })
  return { promise, resolve }
}

async function advanceRestoreTimer(): Promise<void> {
  await act(async () => { await vi.advanceTimersByTimeAsync(200) })
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.useFakeTimers()
  Object.defineProperty(window, 'otc', {
    configurable: true,
    value: {
      cancelJob: vi.fn().mockResolvedValue(true),
      previewFaces: vi.fn().mockResolvedValue('preview-url'),
      restoreFacePreview: vi.fn().mockResolvedValue([])
    }
  })
})

afterEach(() => {
  if (root) act(() => { root?.unmount() })
  container?.remove()
  root = undefined
  container = undefined
  currentState = undefined
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('useFacePreview transition invalidation', () => {
  it('clears and restores the cache when only video transitions change', async () => {
    const restoreFacePreview = vi.mocked(window.otc.restoreFacePreview)
    restoreFacePreview
      .mockResolvedValueOnce([{ url: 'old-preview-url', start: 0, end: 10 }])
      .mockResolvedValueOnce([{ url: 'new-preview-url', start: 0, end: 10 }])

    renderSession(sourceSession)
    await advanceRestoreTimer()
    expect(restoreFacePreview).toHaveBeenCalledTimes(1)
    expect(outputUrl()).toBe('old-preview-url')

    act(() => { root?.render(<PreviewHarness session={transitionedSession} />) })
    expect(outputUrl()).toBe('')
    await advanceRestoreTimer()
    expect(restoreFacePreview).toHaveBeenCalledTimes(2)
    expect(outputUrl()).toBe('new-preview-url')
    expect(restoreFacePreview).toHaveBeenNthCalledWith(2, expect.objectContaining({
      videoTransitions: transitionedSession.videoTransitions
    }))
  })

  it('ignores a pending restore from the old transition collection', async () => {
    const restoreFacePreview = vi.mocked(window.otc.restoreFacePreview)
    const oldRestore = deferredRestore()
    const newRestore = deferredRestore()
    restoreFacePreview.mockReturnValueOnce(oldRestore.promise).mockReturnValueOnce(newRestore.promise)

    renderSession(sourceSession)
    await advanceRestoreTimer()
    expect(restoreFacePreview).toHaveBeenCalledTimes(1)

    act(() => { root?.render(<PreviewHarness session={transitionedSession} />) })
    expect(outputUrl()).toBe('')
    await advanceRestoreTimer()
    expect(restoreFacePreview).toHaveBeenCalledTimes(2)

    oldRestore.resolve([{ url: 'stale-preview-url', start: 0, end: 10 }])
    await act(async () => { await oldRestore.promise; await Promise.resolve() })
    expect(outputUrl()).toBe('')

    newRestore.resolve([{ url: 'current-preview-url', start: 0, end: 10 }])
    await act(async () => { await newRestore.promise; await Promise.resolve() })
    expect(outputUrl()).toBe('current-preview-url')
  })

  it('aborts in-flight export preparation when invalidated before previewFaces starts', async () => {
    let observedSignal: AbortSignal | undefined
    let rejectPrepare!: (error: unknown) => void
    const prepareSpy = vi.spyOn(exportRequest, 'prepareExportRequestWithCleanup').mockImplementation((_session, _out, opts) => {
      observedSignal = opts?.signal
      return new Promise((_resolve, reject) => { rejectPrepare = reject })
    })
    const previewFaces = vi.fn().mockResolvedValue('preview-url')
    const showError = vi.fn()
    window.otc.previewFaces = previewFaces
    try {
      renderSession(sourceSession, showError)
      const start = currentState?.start
      const invalidate = currentState?.invalidate
      if (!start || !invalidate) throw new Error('preview state missing')
      let pending: Promise<void> | undefined
      act(() => { pending = start(sourceSession) })
      expect(observedSignal?.aborted).toBe(false)
      act(() => { invalidate() })
      expect(observedSignal?.aborted).toBe(true)
      rejectPrepare(new Error('Avatar rendering cancelled'))
      await act(async () => { await pending })
      expect(previewFaces).not.toHaveBeenCalled()
      expect(showError).not.toHaveBeenCalled()
    } finally {
      prepareSpy.mockRestore()
    }
  })
})
