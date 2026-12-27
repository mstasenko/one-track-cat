import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExportRequest, otcApi } from './types'
import type { VideoDirectory } from './video-picker'
import type { OnlineTemplate } from './online-templates'

const listeners = new Map<string, (...args: unknown[]) => void>()
const removeListener = vi.fn()
const send = vi.fn()
const invoke = vi.fn()
let exposedApi: otcApi
let exposedName = ''

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: (name: string, api: otcApi) => {
    exposedName = name
    exposedApi = api
  } },
  ipcRenderer: {
    invoke,
    on: vi.fn((channel: string, listener: (...args: unknown[]) => void) => listeners.set(channel, listener)),
    removeListener,
    send
  },
  webUtils: { getPathForFile: vi.fn() }
}))

beforeAll(async () => { await import('./preload') })
beforeEach(() => {
  send.mockClear()
  invoke.mockClear()
})

describe('close-time session saving', () => {
  it('exposes the OneTrackCat bridge name', () => {
    expect(exposedName).toBe('otc')
  })

  it('approves closing only after persistence succeeds', async () => {
    exposedApi.onSaveRequest(() => Promise.resolve())
    listeners.get('session:save-request')?.()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(send).toHaveBeenCalledWith('session:close-ready')
    expect(send).not.toHaveBeenCalledWith('session:close-failed', expect.anything())
  })

  it('does not approve closing when persistence fails', async () => {
    exposedApi.onSaveRequest(() => Promise.reject(new Error('disk full')))
    listeners.get('session:save-request')?.()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(send).not.toHaveBeenCalledWith('session:close-ready')
    expect(send).toHaveBeenCalledWith('session:close-failed', 'disk full')
  })
})

describe('transition frame bridge', () => {
  const frame = { effect: 'blinds', progress: 0.5, width: 2, height: 2, pictures: new Uint8Array(12) }

  it('returns drawn frames to the export under the request id', async () => {
    const drawn = new Uint8Array(6)
    exposedApi.onTransitionFrame(() => drawn)
    listeners.get('transition:frame')?.({}, 'frame-1', frame)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(send).toHaveBeenCalledWith('transition:frame-done', 'frame-1', drawn)
  })

  it('reports a frame the renderer could not draw', async () => {
    exposedApi.onTransitionFrame(() => { throw new Error('no WebGL2') })
    listeners.get('transition:frame')?.({}, 'frame-2', frame)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(send).toHaveBeenCalledWith('transition:frame-failed', 'frame-2', 'no WebGL2')
  })
})

describe('face preview restoration bridge', () => {
  it('invokes the read-only restoration channel', async () => {
    const request = {
      outputPath: '',
      canvas: { width: 320, height: 180, fps: 30, fit: 'contain' as const },
      sources: [], segments: [], overlays: [], focusZooms: [], faceBlurs: []
    } satisfies ExportRequest
    invoke.mockResolvedValueOnce([{ url: 'media://preview', start: 0, end: 10 }])
    await expect(exposedApi.restoreFacePreview(request)).resolves.toEqual([{
      url: 'media://preview', start: 0, end: 10
    }])
    expect(invoke).toHaveBeenCalledWith('faces:restore', request)
  })
})

describe('face cache bridge', () => {
  it('forwards cache cleanup requests to the main process', async () => {
    await exposedApi.clearFaceCache()
    expect(invoke).toHaveBeenCalledWith('face-cache:clear')
  })
})

describe('narration bridge', () => {
  it.each([false, true])('forwards translation-to-English=%s to narration analysis', async (translateToEnglish) => {
    const request = {
      outputPath: '',
      canvas: { width: 320, height: 180, fps: 30, fit: 'contain' as const },
      sources: [], segments: [], overlays: [], focusZooms: [], faceBlurs: []
    } satisfies ExportRequest
    const narration = exposedApi.narration
    if (!narration) throw new Error('Narration bridge is missing')
    invoke.mockResolvedValueOnce({})
    await narration.analyze(request, [0, 1], 'auto', translateToEnglish)
    expect(invoke).toHaveBeenCalledWith('narration:analyze', request, [0, 1], 'auto', translateToEnglish)
  })
  it('forwards optional recognition settings after translation', async () => {
    const request = {
      outputPath: '',
      canvas: { width: 320, height: 180, fps: 30, fit: 'contain' as const },
      sources: [], segments: [], overlays: [], focusZooms: [], faceBlurs: []
    } satisfies ExportRequest
    const narration = exposedApi.narration
    if (!narration) throw new Error('Narration bridge is missing')
    const recognition = { speechDetection: 'sensitive' as const }
    invoke.mockResolvedValueOnce({})
    await narration.analyze(request, [0, 1], 'auto', false, recognition)
    expect(invoke).toHaveBeenCalledWith('narration:analyze', request, [0, 1], 'auto', false, recognition)
  })
})

describe('AI model download bridge', () => {
  it.each([false, true])('forwards actual spatial readiness=%s to the existing IPC channel', async (spatial) => {
    invoke.mockResolvedValueOnce({ available: true, message: '' })
    await exposedApi.upscalePackStatus(spatial)
    expect(invoke).toHaveBeenCalledWith('upscale:pack-status', spatial)
  })
  it('forwards start and cancellation to the main process', async () => {
    invoke.mockResolvedValueOnce(undefined).mockResolvedValueOnce(true)
    await exposedApi.startModelDownload?.()
    await expect(exposedApi.cancelModelDownload?.()).resolves.toBe(true)
    expect(invoke).toHaveBeenNthCalledWith(1, 'upscale:model-download:start')
    expect(invoke).toHaveBeenNthCalledWith(2, 'upscale:model-download:cancel')
  })

  it('forwards the selected Flash mode to status and first-use download', async () => {
    await exposedApi.upscalePackStatus(true, 'base')
    await exposedApi.startModelDownload?.('base')
    expect(invoke).toHaveBeenNthCalledWith(1, 'upscale:pack-status', true, 'base')
    expect(invoke).toHaveBeenNthCalledWith(2, 'upscale:model-download:start', 'base')
  })
})

describe('video picker bridge', () => {
  it('forwards typed paths to the file-or-folder channel', async () => {
    invoke.mockResolvedValueOnce('/videos/clip.mp4')

    await expect(exposedApi.openVideoPath('/videos/clip.mp4')).resolves.toBe('/videos/clip.mp4')
    expect(invoke).toHaveBeenCalledWith('video:open-path', '/videos/clip.mp4')
    invoke.mockResolvedValueOnce('/launched.mp4')
    await expect(exposedApi.openReady()).resolves.toBe('/launched.mp4')
    expect(invoke).toHaveBeenLastCalledWith('app:open-ready')
  })

  it('forwards directory listing requests to the video channel', async () => {
    const directory: VideoDirectory = { path: '/videos', parent: null, entries: [], truncated: false }
    invoke.mockResolvedValueOnce(directory)

    await expect(exposedApi.listVideoDirectory('/videos')).resolves.toEqual(directory)
    expect(invoke).toHaveBeenCalledWith('video:list', '/videos')
  })

  it('forwards video authorization through the existing media channel', async () => {
    invoke.mockResolvedValueOnce('/videos/clip.mp4')

    await expect(exposedApi.authorizeVideo('/videos/clip.mp4')).resolves.toBe('/videos/clip.mp4')
    expect(invoke).toHaveBeenCalledWith('media:authorize-drop', '/videos/clip.mp4')
  })
})

describe('export path bridge', () => {
  it('preserves the native chooser call and forwards an optional direct path', async () => {
    invoke.mockResolvedValueOnce('/native/output.mp4')
    await expect(exposedApi.chooseExportPath('source-edited.mp4')).resolves.toBe('/native/output.mp4')
    expect(invoke).toHaveBeenCalledWith('dialog:export-path', 'source-edited.mp4')

    invoke.mockClear()
    invoke.mockResolvedValueOnce('/typed/output.mp4')
    await expect(exposedApi.chooseExportPath('source-edited.mp4', '/typed/output.mp4')).resolves.toBe('/typed/output.mp4')
    expect(invoke).toHaveBeenCalledWith('dialog:export-path', 'source-edited.mp4', '/typed/output.mp4')
  })
})

describe('online template bridge', () => {
  it('forwards template searches with source, category, and query', async () => {
    const templates: OnlineTemplate[] = [{ id: '123', source: 'imgflip', name: 'Cat', type: 'image', url: 'https://i.imgflip.com/123.png' }]
    invoke.mockResolvedValueOnce(templates)

    await expect(exposedApi.searchTemplates('imgflip', 'image', 'cat')).resolves.toEqual(templates)
    expect(invoke).toHaveBeenCalledWith('templates:search', 'imgflip', 'image', 'cat')
  })

  it('forwards template imports and page links to their channels', async () => {
    const asset = { type: 'image' as const, name: 'Cat', path: '/imported/cat.png' }
    invoke.mockResolvedValueOnce(asset)
    await expect(exposedApi.importTemplate('imgflip', '123')).resolves.toEqual(asset)
    expect(invoke).toHaveBeenCalledWith('templates:import', 'imgflip', '123')

    invoke.mockResolvedValueOnce(undefined)
    await exposedApi.openTemplatePage('imgflip', '123')
    expect(invoke).toHaveBeenCalledWith('templates:open-page', 'imgflip', '123')
  })
})

describe('main-process events', () => {
  type Subscribe = (callback: (value: unknown) => void) => () => void
  const api = (): Record<string, Subscribe> => ({
    'narration:progress': (callback) => exposedApi.narration?.progress(callback) ?? (() => undefined),
    'avatar:ai-download:progress': (callback) => exposedApi.avatar?.subscribeAiDownload?.(callback) ?? (() => undefined),
    'upscale:model-download:progress': (callback) => exposedApi.subscribeModelDownload?.(callback) ?? (() => undefined),
    'app:open-path': (callback) => exposedApi.onOpenPath(callback),
    'job:progress': (callback) => exposedApi.onJobProgress(callback)
  })
  it.each(['narration:progress', 'avatar:ai-download:progress', 'upscale:model-download:progress', 'app:open-path', 'job:progress'])(
    'passes %s payloads without the IPC event and unsubscribes the same listener', (channel) => {
    const callback = vi.fn()
    const unsubscribe = api()[channel]?.(callback)
    const listener = listeners.get(channel)
    listener?.({ sender: 'event' }, { value: 1 }, 'extra')
    expect(callback.mock.calls).toEqual([[{ value: 1 }]])
    unsubscribe?.()
    expect(removeListener).toHaveBeenLastCalledWith(channel, listener)
  })

  it('calls the reset callback without arguments', () => {
    const callback = vi.fn()
    exposedApi.onResetProject(callback)
    listeners.get('project:reset-request')?.({ sender: 'event' })
    expect(callback.mock.calls).toEqual([[]])
  })

  it('forwards avatar thumbnail saves with optional preset', async () => {
    const bytes = new Uint8Array([0x89, 0x50])
    invoke.mockResolvedValueOnce('/tmp/cat.png')
    await expect(exposedApi.avatar?.saveThumbnail?.(bytes, 'rage')).resolves.toBe('/tmp/cat.png')
    expect(invoke).toHaveBeenCalledWith('avatar:save-thumbnail', bytes, 'rage')
  })
})
