import type { AvatarOverlay, AvatarSpeechMode, EditSession } from '@shared/types'
import {
  avatarFullPreviewKey,
  avatarInputPaths,
  avatarRenderFps,
  compactCacheKey,
  getAppliedAvatarPreview,
  markPersistedAvatarPath,
  setAppliedAvatarPreview,
  type AppliedAvatarPreview
} from './avatar-preview-cache'

const pendingHydrations = new Map<string, Promise<AppliedAvatarPreview | null>>()
const latestOverlayKeys = new Map<string, string>()
let cacheGeneration = 0

export function currentAvatarCacheGeneration(): number {
  return cacheGeneration
}

export function bumpAvatarCacheGeneration(): void {
  cacheGeneration += 1
  pendingHydrations.clear()
  latestOverlayKeys.clear()
}

export function noteLatestOverlayKey(overlayId: string, fullKey: string): void {
  latestOverlayKeys.set(overlayId, fullKey)
}

export function isLatestOverlayKey(overlayId: string, fullKey: string, generation: number): boolean {
  return generation === cacheGeneration && latestOverlayKeys.get(overlayId) === fullKey
}

export async function canUseAiDiskCache(
  api: NonNullable<typeof window.otc.avatar>,
  speechMode: AvatarSpeechMode
): Promise<boolean> {
  if (speechMode !== 'ai' || !api.aiStatus) return true
  const status = await api.aiStatus().catch(() => undefined)
  return Boolean(status?.runtimeAvailable && status.modelsInstalled)
}

export async function hydratePreviewFromPath(
  overlayId: string,
  fullKey: string,
  path: string,
  fps: number,
  persisted: boolean,
  generation: number
): Promise<AppliedAvatarPreview | null> {
  const url = await window.otc.getPathUrl(path).catch(() => '')
  if (!url || !isLatestOverlayKey(overlayId, fullKey, generation)) return null
  // The caller pinned `path` for this entry. Another file applied for the key keeps its place (null: the caller unpins);
  // the same file applied meanwhile is replaced, which releases that entry's pin (setAppliedAvatarPreview).
  const existing = getAppliedAvatarPreview(overlayId, fullKey)
  if (existing && existing.path !== path) return null
  const applied: AppliedAvatarPreview = { path, url, key: fullKey, fps, persisted }
  setAppliedAvatarPreview(overlayId, applied)
  return applied
}

export function throwIfSignalAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new Error('Avatar rendering cancelled')
}

export async function pinAndHydratePreview(
  api: NonNullable<typeof window.otc.avatar>,
  overlayId: string,
  fullKey: string,
  path: string,
  fps: number,
  generation: number,
  signal?: AbortSignal
): Promise<void> {
  if (getAppliedAvatarPreview(overlayId, fullKey)) return
  const pinned = !api.pinPreview || await api.pinPreview(path).catch(() => false)
  if (!pinned) return
  noteLatestOverlayKey(overlayId, fullKey)
  const hydrated = signal?.aborted
    ? null
    : await hydratePreviewFromPath(overlayId, fullKey, path, fps, true, generation)
  if (!hydrated && api.pinPreview) await api.unpinPreview?.(path).catch(() => undefined)
}

export async function lookupCachedAvatarPath(
  api: NonNullable<typeof window.otc.avatar>,
  overlayId: string,
  fullKey: string,
  compactKey: string,
  speechMode: AvatarSpeechMode,
  fps: number,
  cacheOpts: { inputPaths: string[]; includeAiStamp: boolean; leaseId?: string },
  signal?: AbortSignal
): Promise<string | null> {
  if (!api.lookupCached) return getAppliedAvatarPreview(overlayId, fullKey)?.path ?? null
  if (!await canUseAiDiskCache(api, speechMode)) return null
  throwIfSignalAborted(signal)
  const generation = cacheGeneration
  const cachedPath = await api.lookupCached(compactKey, cacheOpts).catch(() => null)
  throwIfSignalAborted(signal)
  if (!cachedPath) return null
  markPersistedAvatarPath(cachedPath)
  await pinAndHydratePreview(api, overlayId, fullKey, cachedPath, fps, generation, signal)
  throwIfSignalAborted(signal)
  return cachedPath
}

export async function persistAvatarRender(
  api: NonNullable<typeof window.otc.avatar>,
  diskKey: string,
  tempPath: string,
  options: { inputPaths: string[]; leaseId?: string; includeAiStamp?: boolean }
): Promise<string> {
  if (!api.storeCached) return tempPath
  try {
    const stored = await api.storeCached(diskKey, tempPath, options)
    // Only mark persisted when actually copied into avatar-cache (oversized renders stay temporary).
    if (stored !== tempPath) markPersistedAvatarPath(stored)
    return stored
  } catch {
    return tempPath
  }
}

export function hydrateCachedAvatarPreview(
  overlay: AvatarOverlay,
  session: EditSession
): Promise<AppliedAvatarPreview | null> {
  const api = window.otc.avatar
  if (!api?.lookupCached) return Promise.resolve(null)
  const speechMode = overlay.avatar.speechMode ?? 'ai'
  const fullKey = avatarFullPreviewKey(session, overlay)
  noteLatestOverlayKey(overlay.id, fullKey)
  const existing = getAppliedAvatarPreview(overlay.id, fullKey)
  if (existing) return Promise.resolve(existing)
  const checkKey = `${overlay.id}:${fullKey}`
  const inflight = pendingHydrations.get(checkKey)
  if (inflight) return inflight
  const generation = cacheGeneration
  const fps = avatarRenderFps(session, overlay.duration)
  const stillCurrent = (): boolean =>
    isLatestOverlayKey(overlay.id, fullKey, generation) && !getAppliedAvatarPreview(overlay.id, fullKey)
  const task = (async (): Promise<AppliedAvatarPreview | null> => {
    if (!await canUseAiDiskCache(api, speechMode) || !stillCurrent()) return null
    const compactKey = await compactCacheKey(fullKey)
    if (!stillCurrent()) return null
    const cacheOpts = { inputPaths: avatarInputPaths(overlay, session), includeAiStamp: speechMode === 'ai' }
    const cachedPath = await api.lookupCached?.(compactKey, cacheOpts).catch(() => null)
    if (!cachedPath || !stillCurrent()) return null
    markPersistedAvatarPath(cachedPath)
    if (api.pinPreview && !(await api.pinPreview(cachedPath).catch(() => false))) return null
    if (!stillCurrent()) {
      await api.unpinPreview?.(cachedPath).catch(() => undefined)
      return null
    }
    const applied = await hydratePreviewFromPath(overlay.id, fullKey, cachedPath, fps, true, generation)
    if (!applied) await api.unpinPreview?.(cachedPath).catch(() => undefined)
    return applied
  })().finally(() => {
    if (pendingHydrations.get(checkKey) === task) pendingHydrations.delete(checkKey)
  })
  pendingHydrations.set(checkKey, task)
  return task
}
