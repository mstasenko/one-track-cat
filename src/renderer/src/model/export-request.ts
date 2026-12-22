import { avatarExpandedBox } from '@shared/avatar-types'
import type { EditSession, ExportRequest, ImageOverlay, Overlay } from '@shared/types'
import { renderTextBitmap } from './text-render'
import { fitVideoRangeTransition } from '@shared/video-range-transition'
import { narrationSubtitleVisible } from './narration-subtitles'
import {
  avatarRenderKey,
  avatarTimelineKey,
  getAppliedAvatarPreview,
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
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Canvas image renderer is unavailable')
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/png')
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
  avatarOptions?: { onProgress?: (progress: AvatarRenderProgress) => void; signal?: AbortSignal }
): Promise<Overlay[]> {
  if (overlay.type === 'audio') return [overlay]
  if (overlay.type === 'avatar') {
    if (!materializeAvatars) return [overlay]
    const speechMode = overlay.avatar.speechMode ?? 'ai'
    const key = avatarRenderKey(avatarTimelineKey(session, overlay.start, overlay.duration, speechMode), overlay)
    const reused = getAppliedAvatarPreview(overlay.id, key)
    const expanded = avatarExpandedBox(overlay, overlay.avatar.neckwear)
    let mainOverlay: Overlay
    if (reused) {
      mainOverlay = { ...overlay, ...expanded, renderedVideoPath: reused.path }
    } else {
      const renderedPath = await renderAvatarToWebm(overlay, session, avatarOptions)
      newlyRenderedAvatars.push(renderedPath)
      mainOverlay = { ...overlay, ...expanded, renderedVideoPath: renderedPath }
    }
    const roam = await renderDroneRoamToWebm(overlay, session, avatarOptions)
    if (!roam) return [mainOverlay]
    newlyRenderedAvatars.push(roam.path)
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
  const materializeAvatars = options.materializeAvatars ?? false
  const rasterizeVisuals = options.rasterizeVisuals ?? true
  const avatarOptions = options.onAvatarProgress || options.signal
    ? { onProgress: options.onAvatarProgress, signal: options.signal }
    : undefined
  const overlays: Overlay[] = []
  const newlyRenderedAvatars: string[] = []
  try {
    // Rasterize one overlay at a time to avoid keeping many full-size canvases live together.
    for (const overlay of session.overlays) {
      if (narrationSubtitleVisible(overlay, session.overlays) && overlayInPreviewRange(overlay, options.previewRange)) {
        overlays.push(...await prepareOverlay(overlay, session, materializeAvatars, rasterizeVisuals, newlyRenderedAvatars, avatarOptions))
      }
    }
  } catch (error) {
    // Release ONLY newly created export renders so pinned applied previews stay intact (H4).
    if (newlyRenderedAvatars.length > 0) {
      await window.otc.avatar?.releaseRendered?.(newlyRenderedAvatars).catch(() => undefined)
    }
    throw error
  }
  return {
    canvas: session.canvas,
    sources: session.sources.map(({ id, metadata }) => ({ id, metadata })),
    outputPath,
    segments: session.segments,
    overlays,
    focusZooms: session.focusZooms,
    shortFramePoints: session.shortFramePoints,
    videoTransitions: session.videoTransitions?.map(fitVideoRangeTransition),
    faceBlurs: session.faceBlurs
  }
}
