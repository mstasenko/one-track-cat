import type { AvatarSettings } from '@shared/types'

/**
 * Wardrobe item the inspector's item picker is pointing at, drawn on the live avatar before it is chosen: on a turning
 * cat that PreviewOverlays keeps on the stage wherever the playhead is.
 *
 * It lives outside the editor store on purpose: a hovered item is no edit, so it must not create an undo entry,
 * mark the project dirty or reach the save file, and AvatarCanvas keys the applied-preview and disk caches with
 * the overlay's real settings only. Updates are coalesced to one per animation frame, so sweeping the pointer
 * across many items draws only the latest one.
 */
interface ItemPreview {
  overlayId: string
  patch: Partial<AvatarSettings>
}

let shown: ItemPreview | null = null
let pending: ItemPreview | null | undefined
let frame: number | null = null
const listeners = new Set<() => void>()

function flush(): void {
  frame = null
  if (pending === undefined) return
  shown = pending
  pending = undefined
  for (const listener of listeners) listener()
}

/** Shows `patch` on the overlay's live avatar from the next frame on; `null` restores the real settings. */
export function previewAvatarItem(overlayId: string, patch: Partial<AvatarSettings> | null): void {
  pending = patch ? { overlayId, patch } : null
  frame ??= requestAnimationFrame(flush)
}

export function avatarItemPreview(overlayId: string): Partial<AvatarSettings> | null {
  return shown?.overlayId === overlayId ? shown.patch : null
}

/** The overlay whose avatar shows a pointed-at item, if any. */
export function avatarItemPreviewOverlay(): string | null {
  return shown?.overlayId ?? null
}

export function subscribeAvatarItemPreview(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
