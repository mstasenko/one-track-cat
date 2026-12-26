import { dirname, join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { avatarSpeechModes, BUILTIN_TILLY_ID, isBuiltinAvatarPhoto, type AvatarModelDownloadProgress, type AvatarSpeechMode } from '../avatar-types'
import type { AvatarEncodeOptions, AvatarOverlay, ExportRequest } from '../types'
import { number, oneOf, record, text } from './validation-values'
import type { SessionPathRegistry } from './path-registry'
import { analyzeAvatarTimeline, clearAvatarAnalysisCache } from './avatar-analysis'
import { ensureAvatarAiModels, getAvatarAiStatus, avatarAiCacheStamp } from './avatar-models'
import {
  cancelAvatarEncode,
  clearAvatarTempDirectories,
  finishAvatarEncode,
  getAvatarRenderGeneration,
  hasActiveAvatarEncoders,
  isOwnedAvatarRender as isTempAvatarRender,
  pinAvatarRenderPath as pinTempAvatarRenderPath,
  releaseAvatarRenderPaths,
  shutdownAvatarEncoders as shutdownEncoders,
  startAvatarEncode,
  unpinAvatarRenderPath as unpinTempAvatarRenderPath,
  writeAvatarFrame
} from './avatar-encoder'
import {
  clearAvatarCache,
  currentAvatarCacheResetGeneration,
  fingerprintInputFiles,
  isCachedAvatarRender,
  lookupCachedAvatarRender,
  pinCachedAvatarRender,
  protectCachedAvatarPaths,
  releaseAvatarCacheLease,
  storeCachedAvatarRender,
  unpinCachedAvatarRender
} from './avatar-cache'
import { parseRawCacheOptions } from './avatar-cache-io'

export function isOwnedAvatarRender(path: string): boolean {
  return isTempAvatarRender(path) || isCachedAvatarRender(path)
}

export function pinAvatarRenderPath(path: string): boolean {
  if (isCachedAvatarRender(path)) return pinCachedAvatarRender(path)
  return pinTempAvatarRenderPath(path)
}

export {
  clearAvatarAnalysisCache,
  clearAvatarCache,
  clearAvatarTempDirectories,
  hasActiveAvatarEncoders,
  protectCachedAvatarPaths,
  releaseAvatarRenderPaths
}

const avatarImageExtensions = ['png', 'jpg', 'jpeg', 'webp']

export function defaultAvatarAssetPaths(): { photoPath: string; coatPath: string } {
  const base = app.isPackaged
    ? join(process.resourcesPath, 'resources')
    : join(__dirname, '../../assets')
  return {
    photoPath: join(base, 'tilly.jpg'),
    coatPath: join(base, 'coat.jpg')
  }
}

/** Resolve durable built-in portrait IDs to the running package's tilly.jpg. */
export async function resolveAvatarPortraitPath(path: string, paths: SessionPathRegistry): Promise<string> {
  if (isBuiltinAvatarPhoto(path)) return paths.allowRead(defaultAvatarAssetPaths().photoPath)
  return paths.assertReadable(path)
}

export function authorizeAvatarOverlay(overlay: AvatarOverlay, paths: SessionPathRegistry): AvatarOverlay {
  const path = isBuiltinAvatarPhoto(overlay.path) ? BUILTIN_TILLY_ID : paths.assertReadable(overlay.path)
  if (overlay.renderedVideoPath && !isOwnedAvatarRender(overlay.renderedVideoPath)) {
    throw new Error('Rendered avatar video was not produced by this session')
  }
  return {
    ...overlay,
    path,
    ...(overlay.renderedVideoPath ? { renderedVideoPath: paths.assertReadable(overlay.renderedVideoPath) } : {})
  }
}

export function collectRenderedAvatarPaths(overlays: readonly ExportRequest['overlays'][number][]): string[] {
  const paths: string[] = []
  for (const overlay of overlays) {
    if (overlay.type === 'avatar' && overlay.renderedVideoPath) paths.push(overlay.renderedVideoPath)
  }
  return paths
}

function parseEncodeOptions(value: unknown): AvatarEncodeOptions {
  const input = record(value, 'Avatar encode options')
  return {
    width: number(input.width, 'Avatar width', 64, 1024),
    height: number(input.height, 'Avatar height', 64, 1024),
    fps: number(input.fps, 'Avatar frame rate', 1, 120)
  }
}

function parseAnalysisRange(value: unknown): [number, number] {
  if (!Array.isArray(value) || value.length !== 2) throw new Error('Avatar analysis range must have start and end')
  const start = number(value[0], 'Avatar analysis start', 0, 1e8)
  const end = number(value[1], 'Avatar analysis end', 0, 1e8)
  if (end < start) throw new Error('Avatar analysis end must be after start')
  return [start, end]
}

let activeDownload: AbortController | null = null

export function cancelActiveAvatarAiDownload(): boolean {
  if (!activeDownload) return false
  activeDownload.abort()
  activeDownload = null
  return true
}

export async function shutdownAvatarEncoders(): Promise<void> {
  cancelActiveAvatarAiDownload()
  await shutdownEncoders()
}

function broadcastAiDownload(progress: AvatarModelDownloadProgress): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('avatar:ai-download:progress', progress)
  }
}

export function registerAvatarIpc(
  directories: { open: string; export: string; media: string },
  paths: SessionPathRegistry,
  trustedTimeline: (value: unknown, paths: SessionPathRegistry) => Promise<ExportRequest>
): void {
  ipcMain.handle('avatar:defaults', async () => {
    const raw = defaultAvatarAssetPaths()
    await paths.allowRead(raw.photoPath)
    const coatPath = await paths.allowRead(raw.coatPath)
    // Persist stable builtin ID in projects so AppImage mount path changes never break saved sessions.
    return { photoPath: BUILTIN_TILLY_ID, coatPath }
  })

  ipcMain.handle('avatar:pick-photo', async () => {
    const result = await dialog.showOpenDialog({
      title: 'Choose cat portrait photo',
      defaultPath: directories.media,
      properties: ['openFile'],
      filters: [{ name: 'Cat portrait image', extensions: avatarImageExtensions }]
    })
    const selected = result.filePaths[0]
    if (!selected) return null
    const authorized = await paths.allowRead(selected)
    directories.media = dirname(authorized)
    return authorized
  })

  ipcMain.handle('avatar:ai-status', () => getAvatarAiStatus())

  ipcMain.handle('avatar:ai-download:start', async () => {
    if (activeDownload) throw new Error('Avatar AI model download is already in progress')
    const controller = new AbortController()
    activeDownload = controller
    try {
      await ensureAvatarAiModels(controller.signal, broadcastAiDownload)
      clearAvatarAnalysisCache()
    } catch (error) {
      broadcastAiDownload({
        phase: 'error',
        percent: 0,
        message: error instanceof Error ? error.message : String(error)
      })
      throw error
    } finally {
      if (activeDownload === controller) activeDownload = null
    }
  })

  ipcMain.handle('avatar:ai-download:cancel', () => cancelActiveAvatarAiDownload())

  ipcMain.handle('avatar:analyze', async (_event, value: unknown) => {
    const input = record(value, 'Avatar analysis request')
    const range = parseAnalysisRange(input.range)
    const speechMode: AvatarSpeechMode = input.speechMode === undefined
      ? 'ai'
      : oneOf(input.speechMode, avatarSpeechModes, 'Avatar speech mode')
    const request = await trustedTimeline({
      canvas: input.canvas,
      sources: input.sources,
      segments: input.segments,
      overlays: Array.isArray(input.overlays) ? input.overlays : []
    }, paths)
    return analyzeAvatarTimeline(request, range, speechMode)
  })

  ipcMain.handle('avatar:encode:start', (_event, options: unknown) =>
    startAvatarEncode(parseEncodeOptions(options), currentAvatarCacheResetGeneration()))

  ipcMain.handle('avatar:encode:frame', (_event, id: unknown, rgba: unknown) => {
    const encodeId = text(id, 'Avatar encode ID', 128)
    if (!(rgba instanceof Uint8Array)) throw new Error('Avatar frame must be a Uint8Array')
    return writeAvatarFrame(encodeId, rgba)
  })

  ipcMain.handle('avatar:encode:finish', (_event, id: unknown) =>
    finishAvatarEncode(text(id, 'Avatar encode ID', 128), paths))

  ipcMain.handle('avatar:encode:cancel', (_event, id: unknown) =>
    cancelAvatarEncode(text(id, 'Avatar encode ID', 128)))

  ipcMain.handle('avatar:pin-preview', (_event, value: unknown) =>
    pinAvatarRenderPath(text(value, 'Avatar preview path', 4096)))

  ipcMain.handle('avatar:unpin-preview', (_event, value: unknown) => {
    if (typeof value !== 'string' || !value || value.length > 4096) return
    if (isTempAvatarRender(value)) {
      unpinTempAvatarRenderPath(value)
      return
    }
    return unpinCachedAvatarRender(value)
  })

  ipcMain.handle('avatar:release-rendered', (_event, values: unknown) => {
    if (!Array.isArray(values)) return
    const owned = values.filter((item): item is string => typeof item === 'string' && isTempAvatarRender(item))
    return releaseAvatarRenderPaths(owned, true)
  })

  const parseCacheOptions = async (value: unknown): Promise<{ inputStamp: string; leaseId?: string }> => {
    const raw = parseRawCacheOptions(value)
    const defaults = defaultAvatarAssetPaths()
    const customPaths = raw.inputPaths.filter((item) => !isBuiltinAvatarPhoto(item) && item !== defaults.photoPath)
    const extraStamp = raw.includeAiStamp ? await avatarAiCacheStamp() : ''
    const bundled = [
      { id: 'builtin:tilly', path: defaults.photoPath },
      { id: 'builtin:coat', path: defaults.coatPath }
    ]
    const inputStamp = await fingerprintInputFiles(customPaths, paths, bundled, extraStamp)
    return { inputStamp, ...(raw.leaseId ? { leaseId: raw.leaseId } : {}) }
  }

  ipcMain.handle('avatar:cache:lookup', async (_event, key: unknown, options?: unknown) => {
    const parsed = await parseCacheOptions(options)
    return lookupCachedAvatarRender(key, paths, parsed)
  })

  ipcMain.handle('avatar:cache:store', async (_event, key: unknown, renderedPath: unknown, options?: unknown) => {
    const source = text(renderedPath, 'Avatar rendered path', 4096)
    const parsed = await parseCacheOptions(options)
    const expectedResetGen = isTempAvatarRender(source) ? getAvatarRenderGeneration(source) : undefined
    const cached = await storeCachedAvatarRender(key, source, paths, {
      ...parsed,
      ...(expectedResetGen !== undefined ? { expectedResetGen } : {}),
      isOwnedSource: isOwnedAvatarRender
    })
    if (cached !== source && isTempAvatarRender(source)) {
      await releaseAvatarRenderPaths([source], true)
    }
    return cached
  })

  ipcMain.handle('avatar:cache:release-lease', (_event, leaseId: unknown) => {
    if (typeof leaseId !== 'string' || !leaseId || leaseId.length > 128) return
    return releaseAvatarCacheLease(leaseId)
  })
}
