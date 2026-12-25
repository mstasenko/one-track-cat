import type { ExportRequest, Overlay } from '../types'
import { prerollTrim, stillFrameFilter } from './export-inputs'
import { frameAlphaFilter } from './frame-alpha'
import { animatedTextParts, motionSettleTime, textAnimationFilterExpressions } from './text-filters'
import { fillsFrame, visualAnimationFilter, visualGeometry, visualScaleFilter } from './visual-filters'
import { addWindowedFilters, frameWindow } from './vaapi-window'

// Overlays on the hybrid VAAPI graph: bitmaps are prepared on the CPU, uploaded as rarely as their changes allow, and
// composited with overlay_vaapi, which takes one fixed position per stream.

function seconds(value: number): string {
  return Math.max(0, value).toFixed(6)
}

// Repeats the last frame of a still branch for exactly `duration` seconds.
function clonedFor(duration: string): string {
  return `tpad=stop_mode=clone:stop_duration=${duration},trim=duration=${duration}`
}

/** overlay_vaapi has no timeline support: it renders a copy of every main frame, overlay or not, so dense captions cost
 * captions x frames copies. Only the frames around the overlay's own time go through it. */
function addVaapiComposite(
  filters: string[], request: ExportRequest, main: string, overlay: string, position: string, start: number, duration: number, output: string
): void {
  // overlay_vaapi drops an overlay after the timestamp of its last frame, so that frame would vanish one output frame
  // early, or more with a slower overlay stream. On the output grid each output frame of the span gets the latest overlay
  // frame at the main frame's exact time, as on the CPU graph, from the first output frame at or after its start up to the
  // first at or after its end, cut in whole ticks: a stream that starts earlier, such as a clip after its pop, loses its
  // frames before the span. The 10 us before fps keep exact grid times from rounding up a frame.
  const { fps } = request.canvas
  const gridded = `[${output}grid]`
  const [first, end] = [start, start + duration].map((time) => Math.ceil(time * fps - 1e-6))
  filters.push(`${overlay}setpts=PTS-10,fps=${fps}:round=up,trim=start_pts=${first}:end_pts=${end},settb=AVTB${gridded}`)
  addWindowedFilters(filters, request, main, [frameWindow(start, duration, fps)], output, (label, tail) => {
    filters.push(`${label}${gridded}overlay_vaapi=${position}:eof_action=pass:repeatlast=0${tail}`)
  })
}

function addHybridStaticOrFadedFilter(
  filters: string[],
  input: string,
  prep: string,
  overlay: Extract<Overlay, { type: 'text' | 'image' }>,
  order: number,
  fps: number,
  isFade: boolean
): void {
  const dur = seconds(overlay.duration)
  const start = seconds(overlay.start)
  const timing = { duration: overlay.animationDuration, fadeIn: overlay.animationFadeIn, fadeOut: overlay.animationFadeOut }
  const defaultRamp = Math.min(0.22, overlay.duration / 2)
  const fadeIn = Math.min(overlay.duration, timing.fadeIn ?? defaultRamp)
  const fadeOut = Math.min(overlay.duration, timing.fadeOut ?? defaultRamp)
  if (!isFade || (fadeIn === 0 && fadeOut === 0)) {
    const alpha = frameAlphaFilter(`halpha${order}`, overlay.opacity, '1')
    filters.push(
      `${input}${prep},${alpha},settb=AVTB,hwupload,${clonedFor(dur)},setpts=PTS-STARTPTS+${start}/TB[ov${order}]`
    )
    return
  }
  const inDur = fadeIn > 0 ? Math.ceil(fadeIn * fps) / fps : 0
  const outDur = fadeOut > 0 ? Math.ceil(fadeOut * fps) / fps : 0
  const holdDur = overlay.duration - inDur - outDur
  if (overlay.duration <= fadeIn + fadeOut + 0.5 || holdDur <= 0.25) {
    const expr = textAnimationFilterExpressions('fade', overlay.duration, 'T', timing)
    const alpha = frameAlphaFilter(`halpha${order}`, overlay.opacity, expr.opacity)
    filters.push(
      `${input}${prep},${clonedFor(dur)},settb=AVTB,setpts=PTS-STARTPTS,${alpha},setpts=PTS-STARTPTS+${start}/TB,hwupload[ov${order}]`
    )
    return
  }
  // Upload only the short fade ramps per frame; the constant middle hold clones 1 GPU surface.
  const branches: string[] = []
  const splitLabels: string[] = []
  if (inDur > 0) splitLabels.push(`[hin${order}]`)
  splitLabels.push(`[hhold${order}]`)
  if (outDur > 0) splitLabels.push(`[hout${order}]`)
  filters.push(`${input}${prep},split=${splitLabels.length}${splitLabels.join('')}`)
  if (inDur > 0) {
    const expr = textAnimationFilterExpressions('fade', overlay.duration, 'T', timing)
    const alpha = frameAlphaFilter(`hin_alpha${order}`, overlay.opacity, expr.opacity)
    const len = seconds(inDur)
    filters.push(`[hin${order}]${clonedFor(len)},settb=AVTB,setpts=PTS-STARTPTS,${alpha},hwupload[hovin${order}]`)
    branches.push(`[hovin${order}]`)
  }
  const holdAlpha = frameAlphaFilter(`hhold_alpha${order}`, overlay.opacity, '1')
  const holdLen = seconds(holdDur)
  filters.push(`[hhold${order}]${holdAlpha},settb=AVTB,hwupload,${clonedFor(holdLen)},setpts=PTS-STARTPTS[hovhold${order}]`)
  branches.push(`[hovhold${order}]`)
  if (outDur > 0) {
    const holdEnd = inDur + holdDur
    const expr = textAnimationFilterExpressions('fade', overlay.duration, `(T+${seconds(holdEnd)})`, timing)
    const alpha = frameAlphaFilter(`hout_alpha${order}`, overlay.opacity, expr.opacity)
    const len = seconds(outDur)
    filters.push(`[hout${order}]${clonedFor(len)},settb=AVTB,setpts=PTS-STARTPTS,${alpha},hwupload[hovout${order}]`)
    branches.push(`[hovout${order}]`)
  }
  filters.push(`${branches.join('')}concat=n=${branches.length}:v=1:a=0,setpts=PTS-STARTPTS+${start}/TB[ov${order}]`)
}

type StillOverlay = Extract<Overlay, { type: 'text' | 'image' }>
type MediaOverlay = Extract<Overlay, { type: 'video' | 'avatar' | 'gif' }>
type MovingOverlay = Exclude<Overlay, { type: 'audio' | 'gif' }>
interface Motion { chain: string; position: string }
interface Rect { x: number; y: number; width: number; height: number }
interface Placement { x: number; y: number; prep: string }
interface Composited { label: string; input: string; moved: number }
/** A span export seeks a clip's input up to 2 s early: its frames start `offset` s in and are resampled to `fps` first. */
interface Preroll { offset: number; fps: number }

function overlayBounds(overlay: Exclude<Overlay, { type: 'audio' | 'text' }>, canvas: ExportRequest['canvas']): Rect {
  if (overlay.type !== 'avatar' && fillsFrame(overlay)) return { x: 0, y: 0, width: canvas.width, height: canvas.height }
  return visualGeometry(overlay, canvas.width, canvas.height)
}

/** Intel iHD overlay_vaapi fails (VA_STATUS_ERROR_INVALID_PARAMETER) on a surface that overhangs the canvas, so the
 * scaled bitmap is cropped to its visible part; undefined when no part is visible. */
function clippedPlacement(bounds: Rect, canvas: ExportRequest['canvas'], scale: string): Placement | undefined {
  const left = Math.max(0, bounds.x)
  const top = Math.max(0, bounds.y)
  const width = Math.min(canvas.width, bounds.x + bounds.width) - left
  const height = Math.min(canvas.height, bounds.y + bounds.height) - top
  if (width <= 0 || height <= 0) return undefined
  const cropped = width < bounds.width || height < bounds.height
  return { x: left, y: top, prep: cropped ? `${scale},crop=${width}:${height}:${left - bounds.x}:${top - bounds.y}` : scale }
}

/** A caption is clipped by its bitmap's measured size; without one it goes at a clamped origin, skipped past the canvas. */
function stillPlacement(overlay: StillOverlay, canvas: ExportRequest['canvas'], scale: string): Placement | undefined {
  if (overlay.type !== 'text') return clippedPlacement(overlayBounds(overlay, canvas), canvas, scale)
  const x = Math.round(overlay.renderedTextBitmap?.x ?? 0)
  const y = Math.round(overlay.renderedTextBitmap?.y ?? 0)
  const width = overlay.renderedTextBitmap?.width
  const height = overlay.renderedTextBitmap?.height
  if (width !== undefined && height !== undefined) return clippedPlacement({ x, y, width, height }, canvas, scale)
  return x >= canvas.width || y >= canvas.height ? undefined : { x: Math.max(0, x), y: Math.max(0, y), prep: scale }
}

/** Output frames whose time lies in [start, start + duration). */
function overlayFrameCount(start: number, duration: number, fps: number): number {
  return Math.max(0, Math.ceil((start + duration) * fps - 1e-6) - Math.ceil(start * fps - 1e-6))
}

/** Pop, bounce and shake: overlay_vaapi has no per-frame position, so while the overlay moves, the CPU graph's own animated
 * picture is composited onto a transparent canvas and uploaded frame by frame. Then the overlay goes on at its final
 * place. Returns the label after the motion, the input left for the rest and the seconds the motion covered. */
function addHybridMotionFilters(
  filters: string[], overlay: MovingOverlay, motion: Motion, settle: number, input: string, order: number, inputLabel: string, request: ExportRequest
): Composited {
  const { canvas } = request
  const moving = Math.min(overlay.duration, Math.ceil(settle * canvas.fps) / canvas.fps)
  const rest = overlay.duration - moving
  const label = `hmotion${order}`
  // The canvas starts on the first output frame of the overlay, `lead` after its start, where the CPU graph samples it.
  const lead = motionLead(overlay.start, canvas.fps)
  filters.push(
    rest > 0 ? `${input}split=2[hmove${order}][hstill${order}]` : `${input}null[hmove${order}]`,
    // In a timebase of whole frames the overlay below would round the moving frames' times to the nearest frame, and the
    // offset after it would round down to one: both count in AVTB, as on the CPU graph.
    `color=c=black@0.0:s=${canvas.width}x${canvas.height}:r=${canvas.fps}:d=${seconds(moving)},format=rgba,settb=AVTB[hcanvas${order}]`,
    `[hmove${order}]${motion.chain}${lead > 0 ? `,setpts=PTS-${seconds(lead)}/TB` : ''}[hmoving${order}]`,
    // Over alpha 0 libavfilter's RGB overlay keeps the overlay's straight colour and alpha, so the composite is the bitmap.
    `[hcanvas${order}][hmoving${order}]overlay=${motion.position}:format=rgb:eof_action=pass,` +
      `hwupload,setpts=PTS-STARTPTS+${seconds(overlay.start + lead)}/TB[hmoveov${order}]`
  )
  addVaapiComposite(filters, request, inputLabel, `[hmoveov${order}]`, 'x=0:y=0', overlay.start, moving, label)
  return { label, input: rest > 0 ? `[hstill${order}]` : input, moved: moving }
}

/** Seconds from `start` to the first frame time at or after it; 0 on the frame grid. */
function motionLead(start: number, fps: number): number {
  const lead = Math.ceil(start * fps - 1e-6) / fps - start
  return lead > 1e-6 ? lead : 0
}

/** The CPU graph's animation on a stream of its own that starts at 0, placed on a canvas that starts `lead` later;
 * a caption moves only through its rendered bitmap. */
function motionParts(overlay: MovingOverlay, order: number, canvas: ExportRequest['canvas'], prep: string, preroll?: Preroll): Motion | undefined {
  const lead = motionLead(overlay.start, canvas.fps)
  if (overlay.type === 'text') {
    const time = lead > 0 ? `(t+${seconds(lead)})` : 't'
    return overlay.renderedTextBitmap && animatedTextParts({ ...overlay, renderedTextBitmap: overlay.renderedTextBitmap }, order, canvas, time)
  }
  const bounds = overlayBounds(overlay, canvas)
  const frames = overlay.type === 'image' ? `${stillFrameFilter(overlay.duration)},` : ''
  return {
    chain: `${frames}${mediaTrim(overlay, preroll)},settb=AVTB,setpts=PTS-STARTPTS,${prep},${visualAnimationFilter(overlay, bounds, order, 0).filter}`,
    position: visualAnimationFilter(overlay, bounds, order, -lead).position
  }
}

/** The overlay's own frames. */
function mediaTrim(overlay: Exclude<Overlay, { type: 'audio' | 'text' }>, preroll?: Preroll): string {
  if (preroll) return prerollTrim(preroll.offset, overlay.duration, preroll.fps)
  return 'sourceIn' in overlay
    ? `trim=start=${seconds(overlay.sourceIn)}:end=${seconds(overlay.sourceIn + overlay.duration)}`
    : `trim=duration=${seconds(overlay.duration)}`
}

/** The motion window of a popping, bouncing or shaking overlay, if it has one. The motion is composited on a canvas-sized
 * CPU frame, which needs no clipping, so an overlay never visible at its final place (`placed` false) moves for its whole time. */
function addHybridMotion(
  filters: string[], overlay: Exclude<Overlay, { type: 'audio' }>, prep: string, inputIndex: number, order: number, inputLabel: string,
  request: ExportRequest, placed: boolean, preroll?: Preroll
): Composited {
  const unmoved = { label: inputLabel, input: `[${inputIndex}:v:0]`, moved: 0 }
  if (overlay.type === 'gif') return unmoved
  const timing = { duration: overlay.animationDuration, fadeIn: overlay.animationFadeIn, fadeOut: overlay.animationFadeOut }
  const settle = motionSettleTime(overlay.animation, overlay.duration, timing)
  const motion = settle > 0 ? motionParts(overlay, order, request.canvas, prep, preroll) : undefined
  return motion
    ? addHybridMotionFilters(filters, overlay, motion, placed ? settle : overlay.duration, unmoved.input, order, inputLabel, request)
    : unmoved
}

function addHybridStillFilters(
  filters: string[], overlay: StillOverlay, inputIndex: number, order: number, inputLabel: string, request: ExportRequest
): string {
  const { canvas } = request
  const scale = overlay.type === 'text' ? 'format=rgba' : visualScaleFilter(overlay, overlayBounds(overlay, canvas), canvas)
  const place = stillPlacement(overlay, canvas, scale)
  const current = addHybridMotion(filters, overlay, scale, inputIndex, order, inputLabel, request, Boolean(place))
  if (!place || current.moved >= overlay.duration) return current.label
  // The still at its place for the overlay's whole time; after a motion the composite starts it where the motion ends.
  const { moved } = current
  addHybridStaticOrFadedFilter(filters, current.input, place.prep, overlay, order, canvas.fps, overlay.animation === 'fade')
  addVaapiComposite(filters, request, current.label, `[ov${order}]`, `x=${place.x}:y=${place.y}`,
    overlay.start + moved, overlay.duration - moved, `vout${order}`)
  return `vout${order}`
}

/** Video, avatar and GIF frames, decoded on the CPU, scaled and uploaded one by one; after a motion window only the rest. */
function addHybridMediaFilters(
  filters: string[], overlay: MediaOverlay, inputIndex: number, order: number, inputLabel: string, request: ExportRequest, preroll?: Preroll
): string {
  const { canvas } = request
  const bounds = overlayBounds(overlay, canvas)
  const scale = visualScaleFilter(overlay, bounds, canvas)
  const place = clippedPlacement(bounds, canvas, scale)
  const current = addHybridMotion(filters, overlay, scale, inputIndex, order, inputLabel, request, Boolean(place), preroll)
  if (!place || current.moved >= overlay.duration) return current.label
  const dur = seconds(overlay.duration)
  const timing = overlay.type === 'gif' ? {} : { duration: overlay.animationDuration, fadeIn: overlay.animationFadeIn, fadeOut: overlay.animationFadeOut }
  const expr = overlay.type !== 'gif' && overlay.animation === 'fade'
    ? textAnimationFilterExpressions('fade', overlay.duration, `(T-${seconds(overlay.start)})`, timing)
    : null
  const alpha = frameAlphaFilter(`halpha${order}`, overlay.opacity, expr ? expr.opacity : '1')
  const frames = overlayFrameCount(overlay.start, overlay.duration, canvas.fps)
  // The whole clip, timed from its first frame and held at its end as on the CPU graph; after a motion the composite
  // starts it where the motion ends. A prerolled clip is at the canvas rate after mediaTrim, so it ends by frame count;
  // any other comes at its own rate and ends by time, and the composite resamples it to the canvas grid.
  const timed = `settb=AVTB,setpts=PTS-STARTPTS+${seconds(overlay.start)}/TB`
  const end = preroll ? `trim=end_frame=${frames}` : `trim=duration=${dur}`
  filters.push(preroll && (!expr || expr.opacity === '1')
    // At constant alpha a prerolled clip uploads at its own rate; the GPU then resamples it to the canvas rate.
    ? `${current.input}trim=end=${seconds(preroll.offset + overlay.duration + 1)},${place.prep},${alpha},hwupload,` +
      `${mediaTrim(overlay, preroll)},setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop=${frames},${end},${timed}[ov${order}]`
    : `${current.input}${mediaTrim(overlay, preroll)},setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=${dur},` +
      `${end},${timed},${place.prep},${alpha},hwupload[ov${order}]`)
  const { moved } = current
  addVaapiComposite(filters, request, current.label, `[ov${order}]`, `x=${place.x}:y=${place.y}`,
    overlay.start + moved, overlay.duration - moved, `vout${order}`)
  return `vout${order}`
}

export function addHybridOverlayFilter(
  filters: string[],
  overlay: Exclude<Overlay, { type: 'audio' }>,
  inputIndex: number,
  order: number,
  inputLabel: string,
  request: ExportRequest,
  trimOffset?: number
): string {
  const frameCount = overlayFrameCount(overlay.start, overlay.duration, request.canvas.fps)
  if (overlay.opacity <= 0 || frameCount <= 0) return inputLabel
  if (overlay.type === 'text' || overlay.type === 'image') return addHybridStillFilters(filters, overlay, inputIndex, order, inputLabel, request)
  const preroll = trimOffset !== undefined && trimOffset > 0 && (overlay.type === 'avatar' || overlay.type === 'video')
    ? { offset: trimOffset, fps: request.canvas.fps }
    : undefined
  return addHybridMediaFilters(filters, overlay, inputIndex, order, inputLabel, request, preroll)
}
