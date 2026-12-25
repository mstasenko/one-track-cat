import type { ExportRequest, Overlay, ProjectCanvas, VisualOverlayBase } from '../types'
import { overlayFit } from '../overlay-fit'
import { frameAlphaFilter } from './frame-alpha'
import { prerollTrim, stillFrameFilter } from './export-inputs'
import { addTextOverlayFilters, overlaySpanEnable, textAnimationFilterExpressions } from './text-filters'

export interface PreparedInput {
  overlay: Overlay
  index: number
  trimOffset?: number
}

function seconds(value: number): string {
  return Math.max(0, value).toFixed(6)
}

/** Seconds on `clock` since `start`, which is negative when the stream starts after the overlay's time 0. */
function since(clock: 't' | 'T', start: number): string {
  return start < 0 ? `(${clock}+${seconds(-start)})` : `(${clock}-${seconds(start)})`
}

export function visualGeometry(overlay: VisualOverlayBase, width: number, height: number): {
  width: number
  height: number
  x: number
  y: number
} {
  return {
    width: Math.max(2, Math.round(width * overlay.width / 2) * 2),
    height: Math.max(2, Math.round(height * overlay.height / 2) * 2),
    x: Math.round(width * overlay.x),
    y: Math.round(height * overlay.y)
  }
}

export function fillsFrame(overlay: VisualOverlayBase): boolean {
  return overlay.width >= 0.999 && overlay.height >= 0.999
}

export function visualScaleFilter(
  overlay: Exclude<Overlay, { type: 'audio' | 'text' }>,
  bounds: { width: number; height: number },
  canvas: ProjectCanvas
): string {
  return overlayFit(overlay, canvas) === 'cover'
    ? `scale=${canvas.width}:${canvas.height}:force_original_aspect_ratio=increase,crop=${canvas.width}:${canvas.height},format=rgba,setsar=1`
    : `scale=${bounds.width}:${bounds.height}:force_original_aspect_ratio=decrease,format=rgba,pad=${bounds.width}:${bounds.height}:(ow-iw)/2:(oh-ih)/2:color=black@0`
}

/** Alpha and size per frame for the overlay's animation, and its overlay position; `start` is when the overlay's own
 * time is 0 on its stream (the hybrid graph renders the motion on a stream of its own that starts at 0, and places it
 * on a canvas that starts later, at a negative `start`). */
export function visualAnimationFilter(
  overlay: Exclude<Overlay, { type: 'audio' | 'text' }>,
  bounds: { x: number; y: number; width: number; height: number },
  order: number,
  start = overlay.start
): { filter: string; position: string } {
  const unchanged = { filter: frameAlphaFilter(`visualalpha${order}`, overlay.opacity, '1'), position: `x=${bounds.x}:y=${bounds.y}` }
  if (overlay.type === 'gif' || !overlay.animation || overlay.animation === 'none') return unchanged
  const timing = { duration: overlay.animationDuration, fadeIn: overlay.animationFadeIn, fadeOut: overlay.animationFadeOut }
  const frame = textAnimationFilterExpressions(overlay.animation, overlay.duration, since('t', start), timing)
  const alpha = textAnimationFilterExpressions(overlay.animation, overlay.duration, since('T', start), timing)
  const resize = frame.scale === '1' ? '' : `,scale=w='max(2,2*round(iw*(${frame.scale})/2))':h='max(2,2*round(ih*(${frame.scale})/2))':eval=frame`
  return {
    filter: `${frameAlphaFilter(`visualalpha${order}`, overlay.opacity, alpha.opacity)}${resize}`,
    position: `x='${bounds.x}+${bounds.width}/2-overlay_w/2+(${frame.x})*${bounds.width}':y='${bounds.y}+${bounds.height}/2-overlay_h/2+(${frame.y})*${bounds.height}':eval=frame`
  }
}

function visualFilter(
  filters: string[],
  overlay: Exclude<Overlay, { type: 'audio' }>,
  index: number,
  order: number,
  inputLabel: string,
  request: ExportRequest,
  trimOffset?: number
): string {
  const outputLabel = `vout${order}`
  if (overlay.opacity <= 0) return inputLabel
  if (overlay.type === 'text') {
    return addTextOverlayFilters(filters, overlay, index, order, inputLabel, request.canvas)
  }
  const { canvas } = request
  const fullScreen = overlay.type !== 'avatar' && fillsFrame(overlay)
  const geometry = visualGeometry(overlay, canvas.width, canvas.height)
  const bounds = fullScreen ? { x: 0, y: 0, width: canvas.width, height: canvas.height } : geometry
  const scale = visualScaleFilter(overlay, bounds, canvas)
  const animation = visualAnimationFilter(overlay, bounds, order)
  const usePreroll = trimOffset !== undefined && trimOffset > 0 && (overlay.type === 'avatar' || overlay.type === 'video')
  const trim = usePreroll
    ? prerollTrim(trimOffset, overlay.duration, canvas.fps)
    : 'sourceIn' in overlay
      ? `trim=start=${seconds(overlay.sourceIn)}:end=${seconds(overlay.sourceIn + overlay.duration)}`
      : `trim=duration=${seconds(overlay.duration)}`
  const still = overlay.type === 'image' ? `${stillFrameFilter(overlay.duration)},` : ''
  const staticImage = overlay.type === 'image' && (!overlay.animation || overlay.animation === 'none')
  // Coarse source timebases otherwise round fractional starts and drop the last overlay frame.
  // Static images scale and apply alpha once before tpad clones the single frame.
  const chain = staticImage
    ? `${scale},${animation.filter},${still}${trim},settb=AVTB,setpts=PTS-STARTPTS+${seconds(overlay.start)}/TB`
    : `${still}${trim},settb=AVTB,setpts=PTS-STARTPTS+${seconds(overlay.start)}/TB,${scale},${animation.filter}`
  filters.push(
    `[${index}:v:0]${chain}[ov${order}]`,
    `[${inputLabel}][ov${order}]overlay=${animation.position}:` +
    `eof_action=repeat:repeatlast=1:${overlaySpanEnable(overlay.start, overlay.duration)}` +
    `[${outputLabel}]`
  )
  return outputLabel
}

export function addVisualFilters(filters: string[], inputs: PreparedInput[], request: ExportRequest, inputLabel = 'basev'): string {
  let videoLabel = inputLabel
  const visualInputs = inputs
    .filter(({ overlay }) => overlay.type !== 'audio')
    .sort((left, right) => left.overlay.zIndex - right.overlay.zIndex)
  visualInputs.forEach(({ overlay, index, trimOffset }, order) => {
    if (overlay.type === 'audio') return
    videoLabel = visualFilter(filters, overlay, index, order, videoLabel, request, trimOffset)
  })
  return videoLabel
}
