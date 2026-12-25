import { beforeEach, describe, expect, it, vi } from 'vitest'
import { metadata, resetEditorStore } from '../../../../tests/editor-store-fixtures'
import { useEditorStore } from './store'
import { savedSession } from './store-session'
import { createSession } from './timeline'

vi.mock('./video-picker', () => ({ chooseVideo: () => window.otc.openVideo() }))

beforeEach(() => { resetEditorStore() })

describe('face preview cache lifecycle in the editor store', () => {
  it('retains previews when restoring a saved project', async () => {
    const session = createSession(metadata)
    vi.mocked(window.otc.loadSession).mockResolvedValue(savedSession(session))
    await useEditorStore.getState().initialize()
    await vi.waitFor(() => expect(useEditorStore.getState().session?.sources[0]?.waveform).toEqual([0.1, 0.8]))
    expect(window.otc.clearFaceCache).not.toHaveBeenCalled()
  })

  it('clears face cache after a new video is probed and before switching sessions', async () => {
    const previous = createSession({ ...metadata, path: '/previous.mp4', name: 'previous.mp4' })
    useEditorStore.setState({ session: previous, history: [], future: [] })
    const next = { ...metadata, path: '/next.mp4', name: 'next.mp4' }
    vi.mocked(window.otc.probe).mockResolvedValueOnce(next)
    vi.mocked(window.otc.clearFaceCache).mockImplementationOnce(() => {
      expect(useEditorStore.getState().session).toBe(previous)
      return Promise.resolve()
    })

    await useEditorStore.getState().loadVideo('/next.mp4')

    expect(window.otc.clearFaceCache).toHaveBeenCalledOnce()
    expect(useEditorStore.getState().session?.sources[0]?.metadata.path).toBe('/next.mp4')
  })

  it('does not clear face cache when opening is cancelled or probing fails', async () => {
    vi.mocked(window.otc.openVideo).mockResolvedValueOnce(null)
    await useEditorStore.getState().loadVideo()
    expect(window.otc.clearFaceCache).not.toHaveBeenCalled()

    vi.mocked(window.otc.probe).mockRejectedValueOnce(new Error('bad video'))
    await useEditorStore.getState().loadVideo('/bad.mp4')
    expect(window.otc.clearFaceCache).not.toHaveBeenCalled()
  })
})
