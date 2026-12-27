import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type {
  AssetItem,
  AssetMetadata,
  otcApi,
  ExportRequest,
  FacePreviewResult,
  GpuDiagnostics,
  JobProgress,
  MediaMetadata,
  LoadedSession,
  SavedSession,
  TransitionFrameRequest,
  UpscaleModelDownloadProgress,
  UpscaleMode
} from './types'
import type { VideoDirectory } from './video-picker'
import type { OnlineTemplate, TemplateCategory, TemplateSource } from './online-templates'

/** Main-process events reach the renderer without the IPC event object; the returned function unsubscribes. */
function subscribe(channel: string, callback: (value: never) => void): () => void {
  // The channel's payload type is the callback's, as declared by otcApi.
  const listener = (_event: Electron.IpcRendererEvent, value: unknown): void => { callback(value as never) }
  ipcRenderer.on(channel, listener)
  return () => { ipcRenderer.removeListener(channel, listener) }
}

/** Omit trailing optional arguments so main's handlers see the same argument count as before they were added. */
function invokeDefined(channel: string, ...args: unknown[]): Promise<unknown> {
  while (args.length && args.at(-1) === undefined) args.pop()
  return ipcRenderer.invoke(channel, ...args)
}

const api: otcApi = {
  narration: {
    status: () => ipcRenderer.invoke('narration:status'),
    voices: () => ipcRenderer.invoke('narration:voices'),
    previewVoice: (options) => ipcRenderer.invoke('narration:preview-voice', options),
    analyze: (...args) => ipcRenderer.invoke('narration:analyze', ...args),
    load: (id) => ipcRenderer.invoke('narration:load', id),
    generate: (...args) => ipcRenderer.invoke('narration:generate', ...args),
    cancel: () => ipcRenderer.invoke('narration:cancel'),
    progress: (callback) => subscribe('narration:progress', callback)
  },
  avatar: {
    defaults: () => ipcRenderer.invoke('avatar:defaults'),
    pickPhoto: () => ipcRenderer.invoke('avatar:pick-photo'),
    aiStatus: () => ipcRenderer.invoke('avatar:ai-status'),
    startAiDownload: () => ipcRenderer.invoke('avatar:ai-download:start'),
    cancelAiDownload: () => ipcRenderer.invoke('avatar:ai-download:cancel'),
    subscribeAiDownload: (callback) => subscribe('avatar:ai-download:progress', callback),
    analyze: (request) => ipcRenderer.invoke('avatar:analyze', request),
    encodeStart: (options) => ipcRenderer.invoke('avatar:encode:start', options),
    encodeFrame: (encodeId, rgba) => ipcRenderer.invoke('avatar:encode:frame', encodeId, rgba),
    encodeFinish: (encodeId) => ipcRenderer.invoke('avatar:encode:finish', encodeId),
    encodeCancel: (encodeId) => ipcRenderer.invoke('avatar:encode:cancel', encodeId),
    pinPreview: (path) => ipcRenderer.invoke('avatar:pin-preview', path),
    unpinPreview: (path) => ipcRenderer.invoke('avatar:unpin-preview', path),
    releaseRendered: (paths) => ipcRenderer.invoke('avatar:release-rendered', paths),
    lookupCached: (key, options) => ipcRenderer.invoke('avatar:cache:lookup', key, options),
    storeCached: (key, renderedPath, options) => ipcRenderer.invoke('avatar:cache:store', key, renderedPath, options),
    releaseCacheLease: (leaseId) => ipcRenderer.invoke('avatar:cache:release-lease', leaseId),
    saveThumbnail: (png, preset) => invokeDefined('avatar:save-thumbnail', png, preset) as Promise<string | null>
  },
  openVideo: () => ipcRenderer.invoke('dialog:open-video') as Promise<string | null>,
  openVideoPath: (path: string) =>
    ipcRenderer.invoke('video:open-path', path) as Promise<string | VideoDirectory>,
  listVideoDirectory: (directory?: string) =>
    ipcRenderer.invoke('video:list', directory) as Promise<VideoDirectory>,
  authorizeVideo: (path: string) =>
    ipcRenderer.invoke('media:authorize-drop', path) as Promise<string>,
  searchTemplates: (source: TemplateSource, category: TemplateCategory, query: string) =>
    ipcRenderer.invoke('templates:search', source, category, query) as Promise<OnlineTemplate[]>,
  importTemplate: (source: TemplateSource, id: string) =>
    ipcRenderer.invoke('templates:import', source, id) as Promise<AssetItem>,
  openTemplatePage: (source: TemplateSource, id: string) =>
    ipcRenderer.invoke('templates:open-page', source, id) as Promise<void>,
  openMedia: () => ipcRenderer.invoke('dialog:open-media') as Promise<AssetItem | null>,
  probe: (path: string) => ipcRenderer.invoke('media:probe', path) as Promise<MediaMetadata>,
  probeAsset: (path: string) => ipcRenderer.invoke('media:probe-asset', path) as Promise<AssetMetadata>,
  waveform: (path: string) => ipcRenderer.invoke('media:waveform', path) as Promise<number[]>,
  scanAssets: () => ipcRenderer.invoke('assets:scan') as Promise<AssetItem[]>,
  facePackStatus: () => ipcRenderer.invoke('faces:pack-status') as Promise<{ available: boolean; message: string }>,
  upscalePackStatus: (spatial?: boolean, mode?: UpscaleMode) =>
    invokeDefined('upscale:pack-status', spatial, mode) as ReturnType<otcApi['upscalePackStatus']>,
  startModelDownload: (mode?: UpscaleMode) => invokeDefined('upscale:model-download:start', mode) as Promise<void>,
  cancelModelDownload: () => ipcRenderer.invoke('upscale:model-download:cancel') as Promise<boolean>,
  subscribeModelDownload: (callback: (progress: UpscaleModelDownloadProgress) => void) => subscribe('upscale:model-download:progress', callback),
  previewFaces: (request: ExportRequest) => ipcRenderer.invoke('faces:preview', request) as Promise<string>,
  restoreFacePreview: (request: ExportRequest) =>
    ipcRenderer.invoke('faces:restore', request) as Promise<FacePreviewResult[]>,
  chooseExportPath: (defaultName: string, path?: string) => invokeDefined('dialog:export-path', defaultName, path) as Promise<string | null>,
  exportVideo: (request: ExportRequest) =>
    ipcRenderer.invoke('export:start', request) as Promise<void>,
  loadSession: () => ipcRenderer.invoke('session:load') as Promise<LoadedSession | null>,
  saveSession: (session: SavedSession) => ipcRenderer.invoke('session:save', session) as Promise<void>,
  resetSession: () => ipcRenderer.invoke('session:reset') as Promise<void>,
  clearFaceCache: () => ipcRenderer.invoke('face-cache:clear') as Promise<void>,
  cancelJob: (id: string) => ipcRenderer.invoke('job:cancel', id) as Promise<boolean>,
  getGpuDiagnostics: () => ipcRenderer.invoke('gpu:diagnostics') as Promise<GpuDiagnostics>,
  getPathUrl: (path: string) => ipcRenderer.invoke('media:url', path) as Promise<string>,
  getSvgDataUrl: (path: string) => ipcRenderer.invoke('media:svg-data', path) as Promise<string>,
  getDroppedPath: (file: File) => {
    const path = webUtils.getPathForFile(file)
    return ipcRenderer.invoke('media:authorize-drop', path) as Promise<string>
  },
  onOpenPath: (callback: (path: string) => void) => subscribe('app:open-path', callback),
  openReady: () => ipcRenderer.invoke('app:open-ready') as Promise<string | null>,
  onResetProject: (callback: () => void) => subscribe('project:reset-request', () => { callback() }),
  onJobProgress: (callback: (progress: JobProgress) => void) => subscribe('job:progress', callback),
  // Two payload values and a reply, so not subscribe().
  onTransitionFrame: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, id: string, frame: TransitionFrameRequest): void => {
      Promise.resolve().then(() => callback(frame))
        .then((data) => ipcRenderer.send('transition:frame-done', id, data))
        .catch((error: unknown) => ipcRenderer.send('transition:frame-failed', id, error instanceof Error ? error.message : String(error)))
    }
    ipcRenderer.on('transition:frame', listener)
    return () => ipcRenderer.removeListener('transition:frame', listener)
  },
  onSaveRequest: (callback: () => Promise<void>) => {
    const listener = (): void => {
      void callback()
        .then(() => ipcRenderer.send('session:close-ready'))
        .catch((error: unknown) => ipcRenderer.send(
          'session:close-failed',
          error instanceof Error ? error.message : String(error)
        ))
    }
    ipcRenderer.on('session:save-request', listener)
    return () => ipcRenderer.removeListener('session:save-request', listener)
  }
}

contextBridge.exposeInMainWorld('otc', api)
