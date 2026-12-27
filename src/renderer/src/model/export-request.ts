import { avatarExpandedBox } from '@shared/avatar-types'
import type { EditSession, ExportRequest, ImageOverlay, Overlay } from '@shared/types'
import { renderTextBitmap } from './text-render'
import { fitVideoRangeTransition } from '@shared/video-range-transition'
import { narrationSubtitleVisible } from './narration-subtitles'
import {
  avatarFullPreviewKey,
  getAppliedAvatarPreview,
  isPersistedAvatarPath,
  renderAvatarToWebm,
  type AvatarRenderProgress
} from './avatar-overlay'
import { renderDroneRoamToWebm } from './drone-roam-export'

function loadedImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('The SVG image could not be loaded'))
    image.src = url
  })
}

async function renderSvg(overlay: ImageOverlay): Promise<string> {
  const image = await loadedImage(await window.otc.getSvgDataUrl(overlay.path))
  const naturalWidth = Math.max(1, image.naturalWidth)
  const naturalHeight = Math.max(1, image.naturalHeight)
  const scale = Math.min(1, 4096 / naturalWidth, 4096 / naturalHeight)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(naturalHeight * scale))
  try {
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Canvas image renderer is unavailable')
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/png')
  } finally {
    canvas.width = 0
    canvas.height = 0
  }
}

function isSvgImage(overlay: Overlay): overlay is ImageOverlay {
  return overlay.type === 'image' && overlay.path.toLowerCase().endsWith('.svg')
}

async function prepareOverlay(
  overlay: Overlay,
  session: EditSession,
  materializeAvatars: boolean,
  rasterizeVisuals: boolean,
  newlyRenderedAvatars: string[],
  avatarOptions?: { onProgress?: (progress: AvatarRenderProgress) => void; signal?: AbortSignal; leaseId?: string }
): Promise<Overlay[]> {
  if (overlay.type === 'audio') return [overlay]
  if (overlay.type === 'avatar') {
    if (!materializeAvatars) return [overlay]
    const key = avatarFullPreviewKey(session, overlay)
    const reused = window.otc.avatar?.lookupCached ? null : getAppliedAvatarPreview(overlay.id, key)
    const expanded = avatarExpandedBox(overlay, overlay.avatar.neckwear)
    let mainOverlay: Overlay
    if (reused) {
      mainOverlay = { ...overlay, ...expanded, renderedVideoPath: reused.path }
    } else {
      const renderedPath = await renderAvatarToWebm(overlay, session, avatarOptions)
      if (!isPersistedAvatarPath(renderedPath)) newlyRenderedAvatars.push(renderedPath)
      mainOverlay = { ...overlay, ...expanded, renderedVideoPath: renderedPath }
    }
    const roam = await renderDroneRoamToWebm(overlay, session, avatarOptions)
    if (!roam) return [mainOverlay]
    if (!isPersistedAvatarPath(roam.path)) newlyRenderedAvatars.push(roam.path)
    return [mainOverlay, {
      ...overlay,
      id: `${overlay.id}-drone`,
      name: `${overlay.name} Drone`,
      avatar: { ...overlay.avatar, neckwear: 'none' },
      start: roam.start,
      duration: roam.duration,
      x: roam.x,
      y: roam.y,
      width: roam.width,
      height: roam.height,
      zIndex: overlay.zIndex + 1,
      animation: 'none',
      renderedVideoPath: roam.path
    }]
  }
  if (!rasterizeVisuals) return [overlay]
  if (overlay.type === 'text') {
    return [{
      ...overlay,
      renderedTextBitmap: await renderTextBitmap(overlay, session.canvas.width, session.canvas.height)
    }]
  }
  return [isSvgImage(overlay)
    ? { ...overlay, renderedImageDataUrl: await renderSvg(overlay) }
    : overlay]
}

function overlayInPreviewRange(overlay: Overlay, previewRange: readonly [number, number] | undefined): boolean {
  if (!previewRange || overlay.type === 'audio') return true
  return overlay.start + overlay.duration > previewRange[0] && overlay.start < previewRange[1]
}

export interface PreparedExportRequest {
  request: ExportRequest
  dispose: () => Promise<void>
}

export async function prepareExportRequestWithCleanup(
  session: EditSession,
  outputPath: string,
  options: {
    materializeAvatars?: boolean
    rasterizeVisuals?: boolean
    previewRange?: readonly [number, number]
    onAvatarProgress?: (progress: AvatarRenderProgress) => void
    signal?: AbortSignal
  } = {}
): Promise<PreparedExportRequest> {
  const materializeAvatars = options.materializeAvatars ?? false
  const rasterizeVisuals = options.rasterizeVisuals ?? true
  const leaseId = materializeAvatars ? globalThis.crypto.randomUUID() : undefined
  const avatarOptions = options.onAvatarProgress || options.signal || leaseId
    ? { onProgress: options.onAvatarProgress, signal: options.signal, leaseId }
    : undefined
  const overlays: Overlay[] = []
  const newlyRenderedAvatars: string[] = []
  let disposed = false
  const dispose = async (): Promise<void> => {
    if (disposed) return
    disposed = true
    if (newlyRenderedAvatars.length > 0) {
      await window.otc.avatar?.releaseRendered?.(newlyRenderedAvatars).catch(() => undefined)
    }
    if (leaseId) {
      await window.otc.avatar?.releaseCacheLease?.(leaseId).catch(() => undefined)
    }
  }
  try {
    // Rasterize one overlay at a time to avoid keeping many full-size canvases live together.
    for (const overlay of session.overlays) {
      if (narrationSubtitleVisible(overlay, session.overlays) && overlayInPreviewRange(overlay, options.previewRange)) {
        overlays.push(...await prepareOverlay(overlay, session, materializeAvatars, rasterizeVisuals, newlyRenderedAvatars, avatarOptions))
      }
    }
  } catch (error) {
    await dispose()
    throw error
  }
  return {
    request: {
      canvas: session.canvas,
      sources: session.sources.map(({ id, metadata }) => ({ id, metadata })),
      outputPath,
      segments: session.segments,
      overlays,
      focusZooms: session.focusZooms,
      shortFramePoints: session.shortFramePoints,
      videoTransitions: session.videoTransitions?.map(fitVideoRangeTransition),
      faceBlurs: session.faceBlurs
    },
    dispose
  }
}

export async function prepareExportRequest(
  session: EditSession,
  outputPath: string,
  options: {
    materializeAvatars?: boolean
    rasterizeVisuals?: boolean
    previewRange?: readonly [number, number]
    onAvatarProgress?: (progress: AvatarRenderProgress) => void
    signal?: AbortSignal
  } = {}
): Promise<ExportRequest> {
  const { request } = await prepareExportRequestWithCleanup(session, outputPath, options)
  return request
}
