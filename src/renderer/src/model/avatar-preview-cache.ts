import { avatarCanvasExpansion } from '@shared/avatar-types'
import { DRONE_MIN_SPAN_SECONDS, isDroneCompanion } from '../avatar/drone-event'
import type { AvatarOverlay, EditSession } from '@shared/types'

export interface AppliedAvatarPreview {
  path: string
  url: string
  key: string
  fps: number
}

export interface AvatarRenderProgress {
  phase: 'downloading' | 'analyzing' | 'rendering' | 'finalizing'
  fraction: number
  etaSeconds?: number
  message: string
}

const appliedByOverlayId = new Map<string, AppliedAvatarPreview>()
const listeners = new Set<() => void>()

function emitChange(): void {
  for (const listener of listeners) listener()
}

/** Stable render fingerprint excluding placement/opacity/animation so moving/resizing keeps 60 fps video intact. */
export function avatarRenderKey(
  timelineKey: string,
  overlay: Pick<AvatarOverlay, 'path' | 'avatar'> & Partial<Pick<AvatarOverlay, 'duration' | 'x' | 'y' | 'width' | 'height'>>
): string {
  const a = overlay.avatar
  const exp = avatarCanvasExpansion(a.neckwear)
  const includeRoamBox = (overlay.duration ?? 0) >= DRONE_MIN_SPAN_SECONDS && isDroneCompanion(a.hat)
  return JSON.stringify({
    timelineKey,
    path: overlay.path,
    hat: a.hat,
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
    droneSeed: a.droneSeed,
    droneFlightVersion: 2,
    ...(includeRoamBox ? { x: overlay.x, y: overlay.y, width: overlay.width, height: overlay.height } : {})
  })
}

export function getAppliedAvatarPreview(
  overlayId: string,
  renderKey: string
): AppliedAvatarPreview | null {
  const entry = appliedByOverlayId.get(overlayId)
  return entry?.key === renderKey ? entry : null
}

export function setAppliedAvatarPreview(
  overlayId: string,
  preview: AppliedAvatarPreview
): void {
  const previous = appliedByOverlayId.get(overlayId)
  appliedByOverlayId.set(overlayId, preview)
  emitChange()
  if (previous && previous.path !== preview.path) {
    void window.otc.avatar?.releaseRendered?.([previous.path]).catch(() => undefined)
  }
}

export function clearAppliedAvatarPreviews(): void {
  const paths = [...appliedByOverlayId.values()].map((item) => item.path)
  appliedByOverlayId.clear()
  emitChange()
  if (paths.length > 0) {
    void window.otc.avatar?.releaseRendered?.(paths).catch(() => undefined)
  }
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
