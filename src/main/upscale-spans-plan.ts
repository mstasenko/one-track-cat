import { segmentOutputDuration, segmentPlaybackRate } from '../segment-time'
import type { ExportRequest, Overlay, SourceSegment } from '../types'
import { upscaleSourceFrame, type UpscalePlan } from '../upscale'
import { motionSettleTime } from './text-filters'
import { canUseHybridVaapiGraph } from './vaapi-filter-graph'

export interface UpscaleSpan {
  kind: 'ai' | 'vaapi'
  start: number
  end: number
  startFrame: number
  endFrame: number
  duration: number
  frameCount: number
  spatialFrameRanges?: [number, number][]
  interpolationFrameRanges?: [number, number][]
}

export interface ClippedSpanRequest {
  request: ExportRequest
  overlaySeeks: number[]
}

const MIN_UNTOUCHED_SECONDS = 10
const MIN_UNTOUCHED_RATIO = 0.2
const MERGE_GAP_SECONDS = 1

export function usedSourceMetadata(request: ExportRequest): ExportRequest['sources'][number]['metadata'][] {
  const used = new Set(request.segments.map((segment) => segment.sourceId))
  return request.sources.filter((source) => used.has(source.id)).map((source) => source.metadata)
}

function isHdrOrHighBitDepth(metadata: ExportRequest['sources'][number]['metadata']): boolean {
  if (typeof metadata.bitDepth === 'number' && metadata.bitDepth > 8) return true
  if (metadata.colorTransfer === 'smpte2084' || metadata.colorTransfer === 'arib-std-b67') return true
  return metadata.colorPrimaries === 'bt2020'
}

function mergeFrameIntervals(intervals: readonly [number, number][], fps: number, totalFrames: number): [number, number][] {
  const clamped = intervals
    .map(([first, last]): [number, number] => [Math.max(0, Math.min(totalFrames, first)), Math.max(0, Math.min(totalFrames, last))])
    .filter(([first, last]) => last > first)
    .sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const merged: [number, number][] = []
  const mergeGapFrames = MERGE_GAP_SECONDS * fps
  for (const range of clamped) {
    const prev = merged.at(-1)
    if (prev && range[0] - prev[1] < mergeGapFrames) prev[1] = Math.max(prev[1], range[1])
    else merged.push([range[0], range[1]])
  }
  return merged
}

/** Snap semantic ranges with the exact same upscaleSourceFrame grid used by upscale-command.ts (N2). */
function snapSemanticRanges(
  raw: readonly [number, number][] | undefined,
  duration: number,
  fps: number,
  totalFrames: number
): [number, number][] {
  if (!raw?.length) return []
  const snapped = raw
    .map(([s, e]): [number, number] => [
      Math.max(0, Math.min(totalFrames, upscaleSourceFrame(Math.min(s, duration), fps))),
      Math.max(0, Math.min(totalFrames, upscaleSourceFrame(Math.min(e, duration), fps)))
    ])
    .filter(([first, last]) => last > first)
    .sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const disjoint: [number, number][] = []
  let cursor = 0
  for (const [first, last] of snapped) {
    const a = Math.max(cursor, first)
    if (last > a) {
      disjoint.push([a, last])
      cursor = last
    }
  }
  return disjoint
}

function localFrameRanges(ranges: readonly [number, number][], spanStart: number, spanEnd: number): [number, number][] {
  const out: [number, number][] = []
  let cursor = 0
  for (const [first, last] of ranges) {
    const a = Math.max(spanStart, first) - spanStart
    const b = Math.min(spanEnd, last) - spanStart
    const clampedA = Math.max(cursor, a)
    if (b > clampedA) {
      out.push([clampedA, b])
      cursor = b
    }
  }
  return out
}

/** Seconds a pop, bounce or shake moves, by the original overlay's duration; 0 for other animations. */
function overlayMotion(overlay: Exclude<Overlay, { type: 'audio' | 'gif' }>): number {
  return motionSettleTime(overlay.animation, overlay.duration, { duration: overlay.animationDuration })
}

/** A pop, bounce or shake cut by a span: the part before the cut keeps the original timing (its default depends on the
 * duration), the part after it has come to rest. The planner never cuts while the overlay moves. */
function motionPatch(overlay: Exclude<Overlay, { type: 'audio' | 'gif' }>, trimmedIn: boolean): { animation?: 'none'; animationDuration?: number } {
  const motion = overlayMotion(overlay)
  if (motion <= 0) return {}
  return trimmedIn ? { animation: 'none' } : { animationDuration: motion }
}

function clipOverlay(overlay: Overlay, span: Pick<UpscaleSpan, 'start' | 'end' | 'duration'>): { overlay: Overlay; seek: number } | null {
  if (overlay.type === 'audio') return null
  const ovEnd = overlay.start + overlay.duration
  if (ovEnd <= span.start + 1e-6 || overlay.start >= span.end - 1e-6) return null
  const newStart = Math.max(0, overlay.start - span.start)
  const newEnd = Math.min(span.duration, ovEnd - span.start)
  const trimmedIn = overlay.start < span.start - 1e-6
  const trimmedOut = ovEnd > span.end + 1e-6
  const offset = trimmedIn ? span.start - overlay.start : 0
  const seek = overlay.type === 'avatar' ? offset : overlay.type === 'video' ? (trimmedIn ? overlay.sourceIn + offset : 0) : 0
  let fadePatch: { animationFadeIn?: number; animationFadeOut?: number } = {}
  if (overlay.type !== 'gif' && overlay.animation === 'fade') {
    // V8: resolve default ramps from the original overlay duration before clipping.
    const defaultRamp = Math.min(0.22, overlay.duration / 2)
    const origIn = Math.min(overlay.duration, overlay.animationFadeIn ?? defaultRamp)
    const origOut = Math.min(overlay.duration, overlay.animationFadeOut ?? defaultRamp)
    fadePatch = {
      animationFadeIn: trimmedIn ? 0 : origIn,
      animationFadeOut: trimmedOut ? 0 : origOut
    }
  }
  const motion = overlay.type !== 'gif' && (trimmedIn || trimmedOut) ? motionPatch(overlay, trimmedIn) : {}
  const base = { ...overlay, ...fadePatch, ...motion, start: newStart, duration: newEnd - newStart }
  const clipped: Overlay = overlay.type === 'video' && trimmedIn ? { ...base, sourceIn: 0 } as Overlay : base
  return { overlay: clipped, seek }
}

/** Clips timeline segments, focus zooms, and visual overlays cleanly onto [span.start, span.end]. */
export function clipRequestToSpan(
  request: ExportRequest,
  span: Pick<UpscaleSpan, 'start' | 'end' | 'duration'>
): ClippedSpanRequest {
  const segments: SourceSegment[] = []
  let cursor = 0
  for (const segment of request.segments) {
    const segDur = segmentOutputDuration(segment)
    const s0 = Math.max(cursor, span.start)
    const s1 = Math.min(cursor + segDur, span.end)
    if (s1 - s0 > 1e-6 && segment.kind !== 'freeze') {
      const localStart = s0 - cursor
      const localEnd = s1 - cursor
      const rate = segmentPlaybackRate(segment)
      const { transition: existingTransition, ...rest } = segment
      segments.push({
        ...rest,
        sourceStart: segment.sourceStart + localStart * rate,
        sourceEnd: segment.sourceStart + localEnd * rate,
        ...(localStart > 1e-6 || !existingTransition ? {} : { transition: existingTransition })
      })
    }
    cursor += segDur
  }
  const focusZooms = (request.focusZooms ?? [])
    .map((zoom) => {
      const start = Math.max(0, zoom.start - span.start)
      const end = Math.min(span.duration, zoom.start + zoom.duration - span.start)
      return end - start > 1e-6 ? { ...zoom, start, duration: end - start } : null
    })
    .filter((item): item is NonNullable<typeof item> => item !== null)
  const overlays: Overlay[] = []
  const overlaySeeks: number[] = []
  for (const overlay of request.overlays) {
    const clipped = clipOverlay(overlay, span)
    if (clipped) {
      overlays.push(clipped.overlay)
      overlaySeeks.push(clipped.seek)
    }
  }
  return { request: { ...request, segments, overlays, focusZooms }, overlaySeeks }
}

/** A cut inside a focus circle's time, an overlay's pop, bounce or shake, or an overlay's fade ramp would restart it. */
function animationBreaksAt(request: ExportRequest, boundaries: readonly number[]): boolean {
  const inside = (start: number, end: number, margin = 1e-6): boolean => boundaries.some((b) => b > start + margin && b < end - margin)
  if ((request.focusZooms ?? []).some((zoom) => zoom.mode === 'circle' && inside(zoom.start, zoom.start + zoom.duration))) return true
  return request.overlays.some((overlay) => {
    if (overlay.type === 'audio' || overlay.type === 'gif') return false
    if (inside(overlay.start, overlay.start + overlayMotion(overlay))) return true
    if (overlay.animation !== 'fade') return false
    const defaultRamp = Math.min(0.22, overlay.duration / 2)
    const fadeIn = Math.min(overlay.duration, overlay.animationFadeIn ?? defaultRamp)
    const fadeOut = Math.min(overlay.duration, overlay.animationFadeOut ?? defaultRamp)
    const ovEnd = overlay.start + overlay.duration
    return (fadeIn > 0 && inside(overlay.start, overlay.start + fadeIn)) || (fadeOut > 0 && inside(ovEnd - fadeOut, ovEnd))
  })
}

function boundaryBreaksInvariant(request: ExportRequest, boundaries: readonly number[]): boolean {
  let cursor = 0
  for (const segment of request.segments) {
    const segDur = segmentOutputDuration(segment)
    const segEnd = cursor + segDur
    if (segment.kind !== 'freeze' && segment.transition) {
      const end = cursor + segment.transition.duration
      if (boundaries.some((b) => b > cursor - 1e-6 && b < end + 1e-6)) return true
    }
    if (segment.kind !== 'freeze') {
      const source = request.sources.find((item) => item.id === segment.sourceId)?.metadata
      const rateMismatch = !source || !Number.isFinite(source.fps) || Math.abs(source.fps - request.canvas.fps) > 1e-3
      if ((segmentPlaybackRate(segment) !== 1 || rateMismatch) &&
          boundaries.some((b) => b > cursor + 1e-6 && b < segEnd - 1e-6)) return true
    }
    cursor = segEnd
  }
  return animationBreaksAt(request, boundaries)
}

function hasShortHybridTail(clipped: ExportRequest, isLastSpan = false): boolean {
  const tol = 0.5 / Math.max(1, clipped.canvas.fps)
  return clipped.segments.some((segment, index) => {
    if (segment.kind === 'freeze') return true
    const source = clipped.sources.find((item) => item.id === segment.sourceId)?.metadata
    const allowExactEnd = isLastSpan && index === clipped.segments.length - 1
    return !source || segment.sourceEnd > source.duration + (allowExactEnd ? tol : -tol)
  })
}

function hasUnsafeVideoOverlay(request: ExportRequest): boolean {
  const tol = 0.5 / Math.max(1, request.canvas.fps)
  return request.overlays.some((o) => {
    if (o.type !== 'video') return false
    if (o.loop) return true
    // S5: decline splitting on non-zero sourceIn or EOF holds where full vs resumed clocks diverge.
    if (o.sourceIn > 1e-6) return true
    return o.sourceIn + o.duration > o.sourceDuration + tol
  })
}

function isPlanEligible(request: ExportRequest, plan: UpscalePlan): boolean {
  if (plan.canvas.width !== request.canvas.width || plan.canvas.height !== request.canvas.height ||
      plan.canvas.fps !== request.canvas.fps) return false
  if (request.faceBlurs?.length || request.videoTransitions?.length) return false
  if (request.segments.some((segment) => segment.kind === 'freeze')) return false
  if (usedSourceMetadata(request).some(isHdrOrHighBitDepth)) return false
  if (request.overlays.some((o) => o.type === 'gif') || hasUnsafeVideoOverlay(request)) return false
  if (plan.spatial && !plan.spatialRanges?.length) return false
  if (plan.interpolate && !plan.interpolationRanges?.length) return false
  return (plan.spatialRanges?.length ?? 0) > 0 || (plan.interpolationRanges?.length ?? 0) > 0
}

/** Splits eligible selective AI exports into alternating VAAPI and AI spans on integer frame grids. */
export function planUpscaleSpans(request: ExportRequest, plan: UpscalePlan, duration: number): UpscaleSpan[] | null {
  if (!isPlanEligible(request, plan)) return null
  const fps = request.canvas.fps
  const totalFrames = upscaleSourceFrame(duration, fps)
  if (totalFrames <= 0) return null
  const spatialFrames = snapSemanticRanges(plan.spatialRanges, duration, fps, totalFrames)
  const interpFrames = snapSemanticRanges(plan.interpolationRanges, duration, fps, totalFrames)
  // Snap visual focus-zoom envelopes with floor/ceil so off-grid zooms never leave slivers on VAAPI spans.
  const zoomEnvelopes: [number, number][] = (request.focusZooms ?? [])
    .filter((z) => z.mode !== 'circle' && z.zoom > 1 && z.duration > 0)
    .map((z) => [Math.floor(z.start * fps), Math.ceil((z.start + z.duration) * fps)])
  const aiFrames = mergeFrameIntervals([...spatialFrames, ...interpFrames, ...zoomEnvelopes], fps, totalFrames)
  if (!aiFrames.length) return null

  const spans: UpscaleSpan[] = []
  const makeSpan = (kind: 'ai' | 'vaapi', startFrame: number, endFrame: number): UpscaleSpan => {
    const start = startFrame / fps
    const end = endFrame === totalFrames ? duration : endFrame / fps
    const sp = kind === 'ai' ? localFrameRanges(spatialFrames, startFrame, endFrame) : []
    const ip = kind === 'ai' ? localFrameRanges(interpFrames, startFrame, endFrame) : []
    return {
      kind, start, end, startFrame, endFrame, duration: Math.max(0, end - start), frameCount: endFrame - startFrame,
      ...(sp.length ? { spatialFrameRanges: sp } : {}),
      ...(ip.length ? { interpolationFrameRanges: ip } : {})
    }
  }
  let cursor = 0
  for (const [startFrame, endFrame] of aiFrames) {
    if (startFrame > cursor) spans.push(makeSpan('vaapi', cursor, startFrame))
    spans.push(makeSpan('ai', startFrame, endFrame))
    cursor = endFrame
  }
  if (cursor < totalFrames) spans.push(makeSpan('vaapi', cursor, totalFrames))

  const untouched = spans.filter((span) => span.kind === 'vaapi')
  const untouchedDuration = untouched.reduce((sum, span) => sum + span.duration, 0)
  if (!untouched.length || untouchedDuration < MIN_UNTOUCHED_SECONDS || untouchedDuration < duration * MIN_UNTOUCHED_RATIO) return null
  if (boundaryBreaksInvariant(request, spans.slice(1).map((span) => span.start))) return null
  const lastSpan = spans[spans.length - 1]
  if (untouched.some((span) => {
    const clipped = clipRequestToSpan(request, span).request
    return !canUseHybridVaapiGraph(clipped) || hasShortHybridTail(clipped, span === lastSpan)
  })) return null
  return spans
}
