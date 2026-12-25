import {
  upscaleTargetFps,
  upscaleTargetLongEdge,
  type UpscaleMode,
  type UpscaleScope,
  type ExportRequest,
  type FocusZoomEffect,
  type ProjectCanvas
} from './types'
import { isShortCanvas } from './short-frame'
import { segmentOutputDuration, segmentPlaybackRate, timelineDuration } from './segment-time'

export interface FlashWorkingGeometry {
  visibleWidth: number
  visibleHeight: number
  workingWidth: number
  workingHeight: number
  spatialWindows: number
}

export interface UpscalePlan {
  canvas: ProjectCanvas
  spatial: boolean
  interpolate: boolean
  mode: UpscaleMode
  /** Absent means the whole video. Otherwise only these half-open intervals use Flash. */
  spatialRanges?: [number, number][]
  /** Repeated render-clock frames in lower-rate clips may need interpolation too. */
  interpolationRanges?: [number, number][]
  /** True only for non-UHD spatial ranges staying at the source canvas resolution. */
  clipResolutionFlash?: true
}

export const flashSpatialSupportMessage =
  'Whole-video FlashVSR+ supports 3840×2160 or 2160×3840 output. Close-up zooms can stay at even native sides (2–3840) whose 128-aligned padded area is at most 8,355,840 pixels.'

export const rifeGeometrySupportMessage =
  'AI frame interpolation (RIFE) requires each axis to be at least 18 pixels (even).'

const FLASH_WORKING_MAX_SIDE = 3840
const FLASH_WORKING_MAX_AREA = 2176 * 3840

/** Mirrors the pinned RIFE REFLECT Pad rule: (32 - d % 32) % 32 < d on each axis. */
export function isRifeAxisSupported(dim: number): boolean {
  if (!Number.isSafeInteger(dim) || dim < 2) return false
  return (32 - (dim % 32)) % 32 < dim
}

export function isRifeGeometrySupported(width: number, height: number): boolean {
  return isRifeAxisSupported(width) && isRifeAxisSupported(height)
}

/** Mirrors native makeFlashGeometry after clockwise portrait orientation. */
export function flashWorkingGeometry(width: number, height: number): FlashWorkingGeometry | undefined {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
      width < 2 || height < 2 || width > FLASH_WORKING_MAX_SIDE || height > FLASH_WORKING_MAX_SIDE ||
      width % 2 !== 0 || height % 2 !== 0)
    return undefined
  const visibleWidth = Math.max(width, height)
  const visibleHeight = Math.min(width, height)
  const workingWidth = Math.ceil(visibleWidth / 128) * 128
  const workingHeight = Math.ceil(visibleHeight / 128) * 128
  if (workingWidth > FLASH_WORKING_MAX_SIDE || workingHeight > FLASH_WORKING_MAX_SIDE ||
      workingWidth * workingHeight > FLASH_WORKING_MAX_AREA)
    return undefined
  return {
    visibleWidth,
    visibleHeight,
    workingWidth,
    workingHeight,
    spatialWindows: (workingHeight / 128) * (workingWidth / 128)
  }
}

/** Same half-open source-frame boundary as the native worker's duration ceiling. */
export function upscaleSourceFrame(time: number, fps: number): number {
  const value = time * fps
  return Math.max(0, Math.ceil(value - 8 * Number.EPSILON * Math.max(1, value)))
}

function collectSpatialRanges(
  focusZooms: FocusZoomEffect[],
  fps: number,
  maxDuration?: number
): [number, number][] {
  const maxFrames = maxDuration === undefined ? undefined : upscaleSourceFrame(maxDuration, fps)
  const closeups = focusZooms
    .filter((effect) => effect.mode !== 'circle' && effect.zoom > 1 && effect.duration > 0)
    .sort((a, b) => a.start - b.start)
  const spatialRanges: [number, number][] = []
  for (const effect of closeups) {
    const rawStart = maxDuration === undefined ? effect.start : Math.min(effect.start, maxDuration)
    const rawEnd = maxDuration === undefined ? effect.start + effect.duration : Math.min(effect.start + effect.duration, maxDuration)
    const first = maxFrames === undefined ? upscaleSourceFrame(rawStart, fps) : Math.min(maxFrames, upscaleSourceFrame(rawStart, fps))
    const stop = maxFrames === undefined ? upscaleSourceFrame(rawEnd, fps) : Math.min(maxFrames, upscaleSourceFrame(rawEnd, fps))
    if (stop <= first) continue
    const start = first / fps
    const end = stop / fps
    const previous = spatialRanges.at(-1)
    if (previous && start <= previous[1]) previous[1] = Math.max(previous[1], end)
    else spatialRanges.push([start, end])
  }
  return spatialRanges
}

function frameInterpolationPlan(canvas: ProjectCanvas,
  timeline?: Pick<ExportRequest, 'sources' | 'segments'>): Pick<UpscalePlan, 'interpolate' | 'interpolationRanges'> {
  if (!timeline?.segments.length) return { interpolate: canvas.fps <= 59 }
  const rates = new Map(timeline.sources.map((source) => [source.id, source.metadata.fps]))
  const ranges: [number, number][] = []
  let position = 0
  let interpolate = false
  for (const segment of timeline.segments) {
    const duration = segmentOutputDuration(segment)
    const rate = (rates.get(segment.sourceId) ?? canvas.fps) * segmentPlaybackRate(segment)
    if (segment.kind !== 'freeze' && duration > 0) {
      if (rate <= 59) {
        interpolate = true
        ranges.push([position, position + duration])
      }
    }
    position += duration
  }
  return { interpolate, ...(interpolate && ranges.length ? { interpolationRanges: ranges } : {}) }
}

/** Preserve source frames on the output clock; RIFE fills only duplicated slots.
 * Spatial inference keeps its source clock so Flash never enhances extra frames.
 */
export function upscaleRenderRequest(request: ExportRequest, plan: UpscalePlan): ExportRequest {
  return !plan.spatial && plan.interpolate && request.canvas.fps !== plan.canvas.fps
    ? { ...request, canvas: { ...request.canvas, fps: plan.canvas.fps } }
    : request
}

/** Derive independent work from the effective canvas; never shrink pixels or lower frame rate. */
export function upscalePlan(
  canvas: ProjectCanvas,
  mode: UpscaleMode = 'turbo',
  focusZooms: FocusZoomEffect[] = [],
  timeline?: Pick<ExportRequest, 'sources' | 'segments'>,
  scope: UpscaleScope = 'all'
): UpscalePlan {
  const interpolation = frameInterpolationPlan(canvas, timeline)
  if (scope === 'interpolate') {
    return {
      spatial: false,
      ...interpolation,
      mode,
      canvas: {
        ...canvas,
        fps: interpolation.interpolate ? Math.max(upscaleTargetFps, canvas.fps) : canvas.fps
      }
    }
  }
  const upscale = Math.max(canvas.width, canvas.height) < upscaleTargetLongEdge
  // Shorts use a fixed 1080x1920 editing canvas even for 4K footage. For a
  // timeline made entirely from 4K sources, reserve AI for close-ups instead
  // of treating that editing size as evidence of low-resolution source video.
  const highResolutionShort = isShortCanvas(canvas) && timeline !== undefined && timeline.segments.length > 0 &&
    timeline.segments.every((segment) => {
      const source = timeline.sources.find((item) => item.id === segment.sourceId)?.metadata
      return source !== undefined && Math.max(source.width, source.height) >= upscaleTargetLongEdge &&
        Math.min(source.width, source.height) >= 2160
    })
  const closeupsOnly = highResolutionShort || !upscale && Math.max(canvas.width, canvas.height) === upscaleTargetLongEdge
  // B5: clip zoom ranges to the authoritative timeline duration before deciding
  // scope, scaling, eligibility, or scratch requirements.
  const maxDuration = timeline?.segments.length ? timelineDuration(timeline.segments) : undefined
  // A 4K close-up (or explicit effects-only export) reserves Flash for zoom spans.
  const spatialRanges = scope === 'effects' || closeupsOnly ? collectSpatialRanges(focusZooms, canvas.fps, maxDuration) : []
  const spatial = scope === 'effects' ? spatialRanges.length > 0 : (upscale && !closeupsOnly || spatialRanges.length > 0)
  const scale = scope !== 'effects' && spatial && upscale ? upscaleTargetLongEdge / Math.max(canvas.width, canvas.height) : 1
  const width = spatial ? Math.max(2, Math.round(canvas.width * scale / 2) * 2) : canvas.width
  const height = spatial ? Math.max(2, Math.round(canvas.height * scale / 2) * 2) : canvas.height
  const exactUhd = Math.max(width, height) === 3840 && Math.min(width, height) === 2160
  const clipResolutionFlash =
    spatial && spatialRanges.length > 0 && !exactUhd &&
    width === canvas.width && height === canvas.height &&
    flashWorkingGeometry(width, height) !== undefined
  return {
    spatial,
    ...interpolation,
    mode,
    ...(spatialRanges.length ? { spatialRanges } : {}),
    ...(clipResolutionFlash ? { clipResolutionFlash: true as const } : {}),
    canvas: {
      ...canvas,
      width,
      height,
      fps: interpolation.interpolate ? Math.max(upscaleTargetFps, canvas.fps) : canvas.fps
    }
  }
}

/**
 * Interior edit and freeze boundaries on the source render grid so RIFE never replaces a lone
 * repeat across a low-contrast hard cut (`A A | B`).
 */
export function timelineCutFrames(
  timeline: Pick<ExportRequest, 'segments'> | undefined,
  duration: number,
  fps: number
): number[] {
  if (!timeline?.segments.length || !Number.isFinite(duration) || duration <= 0 || !Number.isFinite(fps) || fps <= 0) return []
  const totalFrames = upscaleSourceFrame(duration, fps)
  const cuts = new Set<number>()
  let cursor = 0
  for (let i = 0; i < timeline.segments.length - 1; i += 1) {
    const segment = timeline.segments[i]
    if (!segment) continue
    cursor += segmentOutputDuration(segment)
    if (cursor <= 1e-6 || cursor >= duration - 1e-6) continue
    const frame = upscaleSourceFrame(Math.min(cursor, duration), fps)
    if (frame > 0 && frame < totalFrames) cuts.add(frame)
  }
  return [...cuts].sort((a, b) => a - b)
}

/**
 * Exact UHD supports whole-video or ranged Flash in either orientation.
 * Non-UHD geometries require same-size spatial ranges within the padded-UHD
 * working-grid area bound. RIFE-only plans remain generic.
 */
export function isFlashSpatialSupported(plan: UpscalePlan): boolean {
  if (!plan.spatial) return true
  const longEdge = Math.max(plan.canvas.width, plan.canvas.height)
  const shortEdge = Math.min(plan.canvas.width, plan.canvas.height)
  if (longEdge === 3840 && shortEdge === 2160) return true
  return Boolean(
    plan.spatialRanges?.length &&
    plan.clipResolutionFlash &&
    flashWorkingGeometry(plan.canvas.width, plan.canvas.height)
  )
}
