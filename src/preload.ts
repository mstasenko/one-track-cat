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
  SavedSession,
  UpscaleModelDownloadProgress,
  UpscaleMode
} from './types'
import type { VideoDirectory } from './video-picker'
import type { OnlineTemplate, TemplateCategory, TemplateSource } from './online-templates'

const api: otcApi = {
  narration: {
    status: () => ipcRenderer.invoke('narration:status'),
    voices: () => ipcRenderer.invoke('narration:voices'),
    previewVoice: (options) => ipcRenderer.invoke('narration:preview-voice', options),
    analyze: (...args) => ipcRenderer.invoke('narration:analyze', ...args),
    load: (id) => ipcRenderer.invoke('narration:load', id),
    generate: (...args) => ipcRenderer.invoke('narration:generate', ...args),
    cancel: () => ipcRenderer.invoke('narration:cancel'),
    progress: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, value: import('./narration-api').NarrationProgress): void => callback(value)
      ipcRenderer.on('narration:progress', listener)
      return () => ipcRenderer.removeListener('narration:progress', listener)
    }
  },
  avatar: {
    defaults: () => ipcRenderer.invoke('avatar:defaults'),
    pickPhoto: () => ipcRenderer.invoke('avatar:pick-photo'),
    aiStatus: () => ipcRenderer.invoke('avatar:ai-status'),
    startAiDownload: () => ipcRenderer.invoke('avatar:ai-download:start'),
    cancelAiDownload: () => ipcRenderer.invoke('avatar:ai-download:cancel'),
    subscribeAiDownload: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, value: import('./avatar-types').AvatarModelDownloadProgress): void => callback(value)
      ipcRenderer.on('avatar:ai-download:progress', listener)
      return () => ipcRenderer.removeListener('avatar:ai-download:progress', listener)
    },
    analyze: (request) => ipcRenderer.invoke('avatar:analyze', request),
    encodeStart: (options) => ipcRenderer.invoke('avatar:encode:start', options),
    encodeFrame: (encodeId, rgba) => ipcRenderer.invoke('avatar:encode:frame', encodeId, rgba),
    encodeFinish: (encodeId) => ipcRenderer.invoke('avatar:encode:finish', encodeId),
    encodeCancel: (encodeId) => ipcRenderer.invoke('avatar:encode:cancel', encodeId),
    pinPreview: (path) => ipcRenderer.invoke('avatar:pin-preview', path),
    releaseRendered: (paths) => ipcRenderer.invoke('avatar:release-rendered', paths)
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
    (mode === undefined ? ipcRenderer.invoke('upscale:pack-status', spatial)
      : ipcRenderer.invoke('upscale:pack-status', spatial, mode)) as ReturnType<otcApi['upscalePackStatus']>,
  startModelDownload: (mode?: UpscaleMode) =>
    (mode === undefined ? ipcRenderer.invoke('upscale:model-download:start')
      : ipcRenderer.invoke('upscale:model-download:start', mode)) as Promise<void>,
  cancelModelDownload: () => ipcRenderer.invoke('upscale:model-download:cancel') as Promise<boolean>,
  subscribeModelDownload: (callback: (progress: UpscaleModelDownloadProgress) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: UpscaleModelDownloadProgress): void => callback(progress)
    ipcRenderer.on('upscale:model-download:progress', listener)
    return () => ipcRenderer.removeListener('upscale:model-download:progress', listener)
  },
  previewFaces: (request: ExportRequest) => ipcRenderer.invoke('faces:preview', request) as Promise<string>,
  restoreFacePreview: (request: ExportRequest) =>
    ipcRenderer.invoke('faces:restore', request) as Promise<FacePreviewResult[]>,
  chooseExportPath: (defaultName: string, path?: string) =>
    (path === undefined
      ? ipcRenderer.invoke('dialog:export-path', defaultName)
      : ipcRenderer.invoke('dialog:export-path', defaultName, path)) as Promise<string | null>,
  exportVideo: (request: ExportRequest) =>
    ipcRenderer.invoke('export:start', request) as Promise<void>,
  loadSession: () => ipcRenderer.invoke('session:load') as Promise<SavedSession | null>,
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
  onOpenPath: (callback: (path: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, path: string): void => callback(path)
    ipcRenderer.on('app:open-path', listener)
    return () => ipcRenderer.removeListener('app:open-path', listener)
  },
  onResetProject: (callback: () => void) => {
    const listener = (): void => callback()
    ipcRenderer.on('project:reset-request', listener)
    return () => ipcRenderer.removeListener('project:reset-request', listener)
  },
  onJobProgress: (callback: (progress: JobProgress) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: JobProgress): void => callback(progress)
    ipcRenderer.on('job:progress', listener)
    return () => ipcRenderer.removeListener('job:progress', listener)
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
