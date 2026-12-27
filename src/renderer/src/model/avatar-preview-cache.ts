import { avatarCanvasExpansion, avatarExpandedSize } from '@shared/avatar-types'
import { avatarRenderRevision } from '@shared/cache-revisions'
import { segmentOutputDuration, segmentPlaybackRate } from '@shared/segment-time'
import { DRONE_MIN_SPAN_SECONDS, roamsScreen } from '../avatar/drone-event'
import type { AvatarOverlay, AvatarSpeechMode, EditSession } from '@shared/types'

const IPC_KEY_HASH_THRESHOLD = 12_000
const MAX_INPUT_PATHS = 64

export interface AppliedAvatarPreview {
  path: string
  url: string
  key: string
  fps: number
  persisted?: boolean
}

export interface AvatarRenderProgress {
  phase: 'downloading' | 'analyzing' | 'rendering' | 'finalizing'
  fraction: number
  etaSeconds?: number
  message: string
}

const appliedByOverlayId = new Map<string, AppliedAvatarPreview>()
const persistedPaths = new Set<string>()
const listeners = new Set<() => void>()

function emitChange(): void {
  for (const listener of listeners) listener()
}

export function markPersistedAvatarPath(path: string): void {
  persistedPaths.add(path)
}

export function isPersistedAvatarPath(path: string): boolean {
  return persistedPaths.has(path)
}

export function clearPersistedAvatarPaths(): void {
  persistedPaths.clear()
}

export function avatarTimelineKey(
  session: EditSession,
  start: number,
  duration: number,
  speechMode: AvatarSpeechMode = 'ai'
): string {
  const end = start + duration
  const sourceById = new Map(session.sources.map((s) => [s.id, `${s.metadata.path}:${s.metadata.modifiedAt}`]))
  // Clip segments and narrations to [start, end] with exact microsecond resolution and relative offsets (H5).
  let cursor = 0
  const clippedSegments: string[] = []
  for (const seg of session.segments) {
    const segDur = segmentOutputDuration(seg)
    const localStart = Math.max(0, start - cursor)
    const localEnd = Math.min(segDur, end - cursor)
    if (localEnd - localStart > 1e-6) {
      const src = sourceById.get(seg.sourceId) ?? seg.sourceId
      if (seg.kind === 'freeze') {
        clippedSegments.push(`f:${src}:${seg.sourceTime.toFixed(6)}:${(localEnd - localStart).toFixed(6)}`)
      } else {
        const rate = segmentPlaybackRate(seg)
        const s0 = seg.sourceStart + localStart * rate
        const s1 = seg.sourceStart + localEnd * rate
        clippedSegments.push(`v:${src}:${s0.toFixed(6)}:${s1.toFixed(6)}:${rate}`)
      }
    }
    cursor += segDur
  }
  const narrations = session.overlays
    .filter((o): o is Extract<EditSession['overlays'][number], { type: 'audio' }> =>
      o.type === 'audio' && Boolean(o.narration?.enabled) && o.start + o.duration > start + 1e-6 && o.start < end - 1e-6)
    .map((o) => {
      return `${o.id}:${o.path}:${String(o.start - start)}:${String(o.duration)}:${String(o.sourceIn)}:${o.narration?.draftId ?? ''}`
    })
    .join('|')
  return `${clippedSegments.join('|')}#${narrations}#${speechMode}#${String(duration)}`
}

export function avatarInputPaths(
  overlay: Pick<AvatarOverlay, 'path' | 'start' | 'duration'>,
  session: EditSession
): string[] {
  const start = overlay.start
  const end = start + overlay.duration
  const paths = new Set<string>()
  if (overlay.path) paths.add(overlay.path)
  let cursor = 0
  const sourceById = new Map(session.sources.map((s) => [s.id, s.metadata.path]))
  for (const seg of session.segments) {
    const segDur = segmentOutputDuration(seg)
    if (Math.min(segDur, end - cursor) - Math.max(0, start - cursor) > 1e-6) {
      const src = sourceById.get(seg.sourceId)
      if (src) paths.add(src)
    }
    cursor += segDur
  }
  for (const item of session.overlays) {
    if (item.type === 'audio' && item.narration?.enabled &&
        item.start + item.duration > start + 1e-6 && item.start < end - 1e-6 && item.path) {
      paths.add(item.path)
    }
  }
  return [...paths].slice(0, MAX_INPUT_PATHS)
}

/** Stable render fingerprint excluding placement/opacity/animation so moving/resizing keeps 60 fps video intact. */
export function avatarRenderKey(
  timelineKey: string,
  overlay: Pick<AvatarOverlay, 'path' | 'avatar'> & Partial<Pick<AvatarOverlay, 'duration' | 'x' | 'y' | 'width' | 'height'>>
): string {
  const a = overlay.avatar
  const exp = avatarCanvasExpansion(a.neckwear)
  const includeRoamBox = (overlay.duration ?? 0) >= DRONE_MIN_SPAN_SECONDS && roamsScreen(a.pet)
  return JSON.stringify({
    timelineKey,
    path: overlay.path,
    hat: a.hat,
    // Only a worn pet joins the key, so a look without one keeps the key (and the cached render) it had before pets
    // had a slot of their own.
    ...(a.pet === 'none' ? {} : { pet: a.pet }),
    glasses: a.glasses,
    neckwear: a.neckwear,
    xPad: exp.xPad,
    topPad: exp.topPad,
    desk: a.desk,
    lighting: a.lighting,
    expressionStrength: a.expressionStrength,
    headMotion: a.headMotion,
    pawReactivity: a.pawReactivity,
    fluffiness: a.fluffiness,
    speechMode: a.speechMode ?? 'ai',
    ...(a.presence && a.presence !== 'steady' ? { presence: a.presence } : {}),
    droneSeed: a.droneSeed,
    ...(includeRoamBox ? { x: overlay.x, y: overlay.y, width: overlay.width, height: overlay.height } : {})
  })
}

export function avatarDiskCacheKey(
  timelineKey: string,
  overlay: Pick<AvatarOverlay, 'path' | 'avatar'> & Partial<Pick<AvatarOverlay, 'duration' | 'x' | 'y' | 'width' | 'height'>>,
  width: number,
  height: number,
  fps: number,
  detail: number
): string {
  return JSON.stringify({
    v: avatarRenderRevision,
    kind: 'avatar',
    renderKey: avatarRenderKey(timelineKey, overlay),
    width,
    height,
    fps,
    detail
  })
}

export function avatarFullPreviewKey(session: EditSession, overlay: AvatarOverlay): string {
  const speechMode = overlay.avatar.speechMode ?? 'ai'
  const timelineKey = avatarTimelineKey(session, overlay.start, overlay.duration, speechMode)
  const { width, height } = avatarExpandedSize(overlay.avatar.neckwear, 512)
  const fps = avatarRenderFps(session, overlay.duration)
  const detail = avatarRenderDetail(overlay.duration)
  return avatarDiskCacheKey(timelineKey, overlay, width, height, fps, detail)
}

export function droneRoamDiskCacheKey(
  timelineKey: string,
  overlay: Pick<AvatarOverlay, 'path' | 'avatar' | 'duration' | 'x' | 'y' | 'width' | 'height'>,
  bbox: { x: number; y: number; width: number; height: number; pixelWidth: number; pixelHeight: number },
  canvas: { width: number; height: number },
  fps: number,
  roamStart: number,
  roamDuration: number
): string {
  return JSON.stringify({
    v: avatarRenderRevision,
    kind: 'drone-roam',
    timelineKey,
    path: overlay.path,
    pet: overlay.avatar.pet,
    lighting: overlay.avatar.lighting,
    droneSeed: overlay.avatar.droneSeed,
    duration: String(overlay.duration),
    overlayX: overlay.x,
    overlayY: overlay.y,
    overlayWidth: overlay.width,
    overlayHeight: overlay.height,
    canvasWidth: canvas.width,
    canvasHeight: canvas.height,
    bbox,
    fps,
    roamStart,
    roamDuration
  })
}

export async function compactCacheKey(raw: string): Promise<string> {
  if (raw.length <= IPC_KEY_HASH_THRESHOLD) return raw
  const bytes = new TextEncoder().encode(raw)
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes)
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
  return `sha256:${hex}`
}

export function getAppliedAvatarPreview(
  overlayId: string,
  renderKey: string
): AppliedAvatarPreview | null {
  const entry = appliedByOverlayId.get(overlayId)
  return entry?.key === renderKey ? entry : null
}

const pinsCache = (entry: AppliedAvatarPreview): boolean => Boolean(entry.persisted) || persistedPaths.has(entry.path)

function releaseEntry(entry: AppliedAvatarPreview): void {
  if (pinsCache(entry)) {
    void window.otc.avatar?.unpinPreview?.(entry.path).catch(() => undefined)
    return
  }
  void window.otc.avatar?.releaseRendered?.([entry.path]).catch(() => undefined)
}

export function setAppliedAvatarPreview(
  overlayId: string,
  preview: AppliedAvatarPreview
): void {
  const previous = appliedByOverlayId.get(overlayId)
  appliedByOverlayId.set(overlayId, preview)
  emitChange()
  // Every applied entry holds a pin of its own. Cached files count their pins, so a new entry for the same cached file
  // drops the old entry's pin; a temp render path is released only once no entry shows it.
  if (previous && previous !== preview && (previous.path !== preview.path || pinsCache(previous))) releaseEntry(previous)
}

export function clearAppliedAvatarPreview(overlayId: string): void {
  const entry = appliedByOverlayId.get(overlayId)
  if (!entry) return
  appliedByOverlayId.delete(overlayId)
  emitChange()
  releaseEntry(entry)
}

export function clearAppliedAvatarPreviews(): void {
  const entries = [...appliedByOverlayId.values()]
  appliedByOverlayId.clear()
  emitChange()
  for (const entry of entries) releaseEntry(entry)
}

export function subscribeAvatarPreviews(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function avatarRenderFps(session: EditSession, duration = 0): number {
  const cap = duration > 120 ? 15 : 24
  return Math.max(12, Math.min(cap, Math.round(session.canvas.fps || cap)))
}

export function avatarRenderDetail(duration: number): number {
  return duration > 120 ? 0.35 : 0.42
}
