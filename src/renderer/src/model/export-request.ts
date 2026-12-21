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
  newlyRenderedAvatars: string[],
  avatarOptions?: { onProgress?: (progress: AvatarRenderProgress) => void; signal?: AbortSignal }
): Promise<Overlay> {
  if (overlay.type === 'audio') return overlay
  if (overlay.type === 'avatar') {
    if (!materializeAvatars) return overlay
    const speechMode = overlay.avatar.speechMode ?? 'ai'
    const key = avatarRenderKey(avatarTimelineKey(session, overlay.start, overlay.duration, speechMode), overlay)
    const reused = getAppliedAvatarPreview(overlay.id, key)
    if (reused) return { ...overlay, renderedVideoPath: reused.path }
    const renderedPath = await renderAvatarToWebm(overlay, session, avatarOptions)
    newlyRenderedAvatars.push(renderedPath)
    return { ...overlay, renderedVideoPath: renderedPath }
  }
  if (overlay.type === 'text') {
    return {
      ...overlay,
      renderedTextBitmap: await renderTextBitmap(overlay, session.canvas.width, session.canvas.height)
    }
  }
  return isSvgImage(overlay)
    ? { ...overlay, renderedImageDataUrl: await renderSvg(overlay) }
    : overlay
}

export async function prepareExportRequest(
  session: EditSession,
  outputPath: string,
  options: {
    materializeAvatars?: boolean
    onAvatarProgress?: (progress: AvatarRenderProgress) => void
    signal?: AbortSignal
  } = {}
): Promise<ExportRequest> {
  const materializeAvatars = options.materializeAvatars ?? false
  const avatarOptions = options.onAvatarProgress || options.signal
    ? { onProgress: options.onAvatarProgress, signal: options.signal }
    : undefined
  const overlays: Overlay[] = []
  const newlyRenderedAvatars: string[] = []
  try {
    // Rasterize one overlay at a time to avoid keeping many full-size canvases live together.
    for (const overlay of session.overlays) {
      if (narrationSubtitleVisible(overlay, session.overlays)) {
        overlays.push(await prepareOverlay(overlay, session, materializeAvatars, newlyRenderedAvatars, avatarOptions))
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
