import {
  circleDrawDuration,
  focusCircleGeometry,
  focusZoomTransitionDuration,
  smoothstepExpression
} from '../focus-zoom'
import { timelineDuration } from '../segment-time'
import type { ExportRequest, FocusZoomEffect } from '../types'
import { VAAPI_READBACK } from './vaapi-window'

function seconds(value: number): string {
  return Math.max(0, value).toFixed(6)
}

/** Escape commas inside an FFmpeg expression argument. */
function expression(value: string): string {
  return value.replaceAll(',', '\\,')
}

/** On the hybrid VAAPI graph only the zoomed frames visit the CPU; split, trim and concat work on hardware frames. */
function onCpu(chain: string, vaapi: boolean): string {
  return vaapi ? `${VAAPI_READBACK},${chain},format=nv12,hwupload` : chain
}

function focusZoomExpression(effects: readonly FocusZoomEffect[], fps: number, timeOffset = 0): { zoom: string; x: string; y: string } | null {
  if (effects.length === 0) return null
  const time = timeOffset > 0 ? `((on/${fps})+${seconds(timeOffset)})` : `on/${fps}`
  let zoom = '1'
  let x = '0'
  let y = '0'
  for (const effect of [...effects].reverse()) {
    const end = effect.start + effect.duration
    const ramp = focusZoomTransitionDuration(effect)
    const local = `((${time})-${seconds(effect.start)})`
    const easedIn = smoothstepExpression(`${local}/${seconds(ramp)}`)
    const easedOut = smoothstepExpression(`(${local}-${seconds(effect.duration - ramp)})/${seconds(ramp)}`)
    const activeZoom = `(1+${effect.zoom - 1}*${easedIn}*(1-${easedOut}))`
    const active = `between(${time},${seconds(effect.start)},${seconds(end)})`
    zoom = `if(${active},${activeZoom},${zoom})`
    x = `if(${active},max(0,min(iw-iw/zoom,${effect.focusX}*iw-iw/(2*zoom))),${x})`
    y = `if(${active},max(0,min(ih-ih/zoom,${effect.focusY}*ih-ih/(2*zoom))),${y})`
  }
  return { zoom, x, y }
}

interface ZoomInterval {
  startFrame: number
  endFrame: number
  effects: FocusZoomEffect[]
}

function mergeZoomIntervals(effects: readonly FocusZoomEffect[], totalFrames: number, fps: number): ZoomInterval[] {
  const sorted = [...effects].sort((left, right) => left.start - right.start)
  const merged: ZoomInterval[] = []
  for (const effect of sorted) {
    const startFrame = Math.max(0, Math.min(totalFrames, Math.floor(effect.start * fps)))
    const endFrame = Math.max(startFrame, Math.min(totalFrames, Math.ceil((effect.start + effect.duration) * fps)))
    if (endFrame <= startFrame) continue
    const last = merged[merged.length - 1]
    if (last && startFrame <= last.endFrame) {
      last.endFrame = Math.max(last.endFrame, endFrame)
      last.effects.push(effect)
    } else {
      merged.push({ startFrame, endFrame, effects: [effect] })
    }
  }
  return merged
}

function addSparseFocusZoomFilters(
  filters: string[], input: string, effects: readonly FocusZoomEffect[], request: ExportRequest, vaapi: boolean
): string {
  const { width, height, fps } = request.canvas
  const totalDuration = timelineDuration(request.segments)
  const totalFrames = Math.max(1, Math.round(totalDuration * fps))
  const intervals = mergeZoomIntervals(effects, totalFrames, fps)
  if (intervals.length === 0) return input
  const first = intervals[0]
  if (intervals.length === 1 && first?.startFrame === 0 && first.endFrame >= totalFrames) {
    const expr = focusZoomExpression(first.effects, fps)
    if (!expr) return input
    filters.push(`[${input}]${onCpu(`zoompan=z='${expr.zoom}':x='${expr.x}':y='${expr.y}':d=1:s=${width}x${height}:fps=${fps}`, vaapi)}[camera]`)
    return 'camera'
  }
  const pieces: { startFrame: number; endFrame?: number; effects?: FocusZoomEffect[] }[] = []
  let cursor = 0
  for (const interval of intervals) {
    if (interval.startFrame > cursor) pieces.push({ startFrame: cursor, endFrame: interval.startFrame })
    pieces.push(interval)
    cursor = interval.endFrame
  }
  if (cursor < totalFrames) pieces.push({ startFrame: cursor })
  const splitLabels = pieces.map((_, i) => `[zsplit${i}]`)
  filters.push(`[${input}]split=${pieces.length}${splitLabels.join('')}`)
  const concatLabels = pieces.map((piece, i) => {
    const trim = piece.endFrame === undefined
      ? `trim=start_frame=${piece.startFrame}`
      : `trim=start_frame=${piece.startFrame}:end_frame=${piece.endFrame}`
    const out = `[zseg${i}]`
    if (!piece.effects) {
      filters.push(`[zsplit${i}]${trim},setpts=PTS-STARTPTS,settb=AVTB${out}`)
      return out
    }
    const expr = focusZoomExpression(piece.effects, fps, piece.startFrame / fps)
    if (!expr) {
      filters.push(`[zsplit${i}]${trim},setpts=PTS-STARTPTS,settb=AVTB${out}`)
      return out
    }
    const zoom = onCpu(`zoompan=z='${expr.zoom}':x='${expr.x}':y='${expr.y}':d=1:s=${width}x${height}:fps=${fps}`, vaapi)
    filters.push(`[zsplit${i}]${trim},setpts=PTS-STARTPTS,${zoom},setpts=PTS-STARTPTS,settb=AVTB${out}`)
    return out
  })
  filters.push(`${concatLabels.join('')}concat=n=${pieces.length}:v=1:a=0[camera]`)
  return 'camera'
}

function focusZoomOpacityExpression(effect: Pick<FocusZoomEffect, 'start' | 'duration' | 'transitionDuration'>): string {
  const ramp = focusZoomTransitionDuration(effect)
  const local = `(T-${seconds(effect.start)})`
  const easedIn = smoothstepExpression(`${local}/${seconds(ramp)}`)
  const easedOut = smoothstepExpression(`(${local}-${seconds(effect.duration - ramp)})/${seconds(ramp)}`)
  const active = `between(T,${seconds(effect.start)},${seconds(effect.start + effect.duration)})`
  return `if(${active},${easedIn}*(1-${easedOut}),0)`
}

function circleRingFilter(effect: FocusZoomEffect, request: ExportRequest): {
  ring: string
  x: number
  y: number
} {
  const geometry = focusCircleGeometry(effect, request.canvas)
  const size = Math.max(2, Math.round(geometry.size))
  const x = Math.max(0, Math.min(request.canvas.width - size, Math.round(geometry.x)))
  const y = Math.max(0, Math.min(request.canvas.height - size, Math.round(geometry.y)))

  const centerX = '(W-1)/2'
  const centerY = '(H-1)/2'
  const radius = '(W-1)/2'
  const distanceSquared = `(X-${centerX})*(X-${centerX})+(Y-${centerY})*(Y-${centerY})`
  const redWidth = Math.max(2, geometry.borderWidth)
  const blackEdge = Math.max(1, redWidth * 0.3)
  // Keep the black under-stroke inside the output boundary and center the red stroke
  // inside it, matching the preview's butt-capped SVG strokes.
  const redOuterRadius = `${radius}-${blackEdge}`
  const redInnerRadius = `${radius}-${blackEdge}-${redWidth}`
  const blackInnerRadius = `${radius}-${redWidth}-${2 * blackEdge}`
  const redRing = `lte(${distanceSquared},(${redOuterRadius})*(${redOuterRadius}))*gte(${distanceSquared},(${redInnerRadius})*(${redInnerRadius}))`
  const blackRing = `lte(${distanceSquared},${radius}*${radius})*gte(${distanceSquared},(${blackInnerRadius})*(${blackInnerRadius}))`
  const rawAngle = `atan2(X-${centerX},${centerY}-Y)`
  const angle = `if(lt(${rawAngle},0),${rawAngle}+2*PI,${rawAngle})`
  const drawProgress = smoothstepExpression(`(T-${seconds(effect.start)})/${seconds(circleDrawDuration(effect))}`)
  const arc = `lte(${angle},${drawProgress}*2*PI)`
  const active = `between(T,${seconds(effect.start)},${seconds(effect.start + effect.duration)})`
  const opacity = focusZoomOpacityExpression(effect)
  // Guard the expensive atan2/smoothstep/opacity work behind ring membership.
  const ringAlpha = `if(${redRing}+${blackRing},if(${active}*${arc},255*${opacity},0),0)`

  // The overlay contains only the animated outline. Its interior and exterior stay transparent,
  // so circle mode never crops, magnifies, or replaces the original footage.
  const red = `if(${redRing},if(${active}*${arc},255,0),0)`
  const geq = `format=rgba,geq=r='${expression(red)}':g='0':b='0':a='${expression(ringAlpha)}'`
  const ringDuration = seconds(effect.duration)
  return {
    ring: `color=c=black@0.0:s=${size}x${size}:r=${request.canvas.fps}:d=${ringDuration},setpts=PTS+${seconds(effect.start)}/TB,${geq}`,
    x,
    y
  }
}

function addCircleFocusZoomFilter(
  filters: string[], inputLabel: string, effect: FocusZoomEffect, request: ExportRequest, index: number, vaapi: boolean
): string {
  const ring = circleRingFilter(effect, request)
  const output = `focusCircle${index}`
  if (vaapi) {
    // The ring stream exists only while the effect runs; overlay_vaapi passes the other frames through.
    filters.push(`${ring.ring},hwupload[focusRing${index}]`,
      `[${inputLabel}][focusRing${index}]overlay_vaapi=x=${ring.x}:y=${ring.y}:eof_action=pass:repeatlast=0[${output}]`)
    return output
  }
  const enable = expression(`between(t,${seconds(effect.start)},${seconds(effect.start + effect.duration)})`)
  filters.push(
    `${ring.ring}[focusRing${index}]`,
    `[${inputLabel}][focusRing${index}]overlay=x=${ring.x}:y=${ring.y}:eof_action=pass:repeatlast=1:format=rgb:enable='${enable}'[${output}]`
  )
  return output
}

export function addFocusZoomFilters(filters: string[], request: ExportRequest, input = 'basev', vaapi = false): string {
  const frameEffects = (request.focusZooms ?? []).filter((effect) => effect.mode !== 'circle')
  let current = frameEffects.length > 0 ? addSparseFocusZoomFilters(filters, input, frameEffects, request, vaapi) : input
  for (const [index, effect] of (request.focusZooms ?? []).entries()) {
    if (effect.mode !== 'circle') continue
    current = addCircleFocusZoomFilter(filters, current, effect, request, index, vaapi)
  }
  return current
}
