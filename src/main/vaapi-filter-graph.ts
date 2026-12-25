import type { ExportRequest, SourceSegment } from '../types'
import { bodyFrames, joinFootage, joinHandleFrames, segmentOutputDuration, segmentPlaybackRate, timelineDuration } from '../segment-time'
import { framingFilter } from './export-framing'
import { isShortCanvas } from '../short-frame'
import { addFocusZoomFilters } from './focus-zoom'
import { addWindowedFilters, frameWindow, mergeFrameWindows, VAAPI_READBACK } from './vaapi-window'
import { addAudioOverlayFilters } from './audio-filters'
import { addSegmentAudioFilter } from './segment-audio'
import { addVideoBaseFilters, renderedJoinInput, segmentHold } from './video-filter-graph'
import { addVideoRangeTransitionFilters } from './video-range-transition'
import { fitVideoRangeTransition } from '../video-range-transition'
import type { PreparedInput } from './visual-filters'
import { addHybridOverlayFilter } from './vaapi-overlays'

export const HYBRID_VAAPI_DECODE_ARGS = [
  '-hwaccel', 'vaapi', '-hwaccel_device', 'enc', '-hwaccel_output_format', 'vaapi'
] as const

function seconds(value: number): string {
  return Math.max(0, value).toFixed(6)
}

// Hardware frames skip FFmpeg's autorotation, which the CPU graph gets from its decoder inputs; these match it exactly.
const uprightFilters: Readonly<Record<number, string>> = {
  90: ',transpose_vaapi=dir=cclock', 180: ',transpose_vaapi=dir=reversal', 270: ',transpose_vaapi=dir=clock'
}

function segmentSource(request: ExportRequest, segment: SourceSegment): { inputIndex: number; source: ExportRequest['sources'][number]['metadata'] } {
  const inputIndex = request.sources.findIndex((source) => source.id === segment.sourceId)
  const source = request.sources[inputIndex]?.metadata
  if (inputIndex < 0 || !source) throw new Error('A timeline video source is missing')
  return { inputIndex, source }
}

/** Returns true when the timeline can keep video surfaces resident on the encoding VAAPI device. */
export function canUseHybridVaapiGraph(request: ExportRequest): boolean {
  if (request.segments.length === 0) return false
  for (const segment of request.segments) {
    const source = request.sources.find((item) => item.id === segment.sourceId)?.metadata
    if (!source || source.width <= 0 || source.height <= 0) return false
    if (source.rotation && !uprightFilters[source.rotation]) return false
  }
  // A caption is clipped to the canvas by its bitmap's size; without one it takes the CPU graph.
  return request.overlays.every((overlay) => overlay.type !== 'text' || Boolean(overlay.renderedTextBitmap?.width && overlay.renderedTextBitmap.height))
}

/** One timeline segment's video on hardware frames, up to its timebase. */
function hybridSegmentVideo(
  request: ExportRequest, segment: SourceSegment, source: ExportRequest['sources'][number]['metadata'], outputStart: number,
  next: SourceSegment | undefined, color: string
): string {
  const { fps } = request.canvas
  const handleFrames = joinHandleFrames(next, fps)
  const upright = uprightFilters[source.rotation ?? 0] ?? ''
  const duration = segmentOutputDuration(segment)
  const handle = handleFrames / fps
  const joined = handleFrames > 0 || joinHandleFrames(segment, fps) > 0
  const frames = joined ? bodyFrames(outputStart, duration, fps) + handleFrames : undefined
  // Ends in scale_vaapi to NV12 even at canvas size: 10-bit sources decode to P010, which the H.264 encoder rejects.
  const framing = framingFilter(request, source, outputStart, true, color)
  if (segment.kind === 'freeze') {
    // As on the CPU graph: the still is scaled once, but a Short clones it first so that its pan moves across the hold.
    const hold = `fps=${fps},${segmentHold(duration + handle, frames, fps)}`
    const still = isShortCanvas(request.canvas) ? `setsar=1,${hold},${framing}` : `${framing},setsar=1,${hold}`
    return `trim=start=${seconds(segment.sourceTime)},setpts=PTS-STARTPTS,select='eq(n,0)'${upright},${still}`
  }
  const playbackRate = segmentPlaybackRate(segment)
  return `trim=start=${seconds(segment.sourceStart)}:end=${seconds(segment.sourceEnd + joinFootage(next) * playbackRate)},` +
    `setpts=(PTS-STARTPTS)/${playbackRate}${upright},${framing},setsar=1,fps=${fps}` +
    (frames ? `,${segmentHold(handle, frames, fps)}` : '')
}

/** `timeOffset` is the timeline time of the graph's start, which a span export cuts from a longer timeline: a Short's
 * pan follows the whole timeline's clock, as on the CPU graph of the AI spans. */
function addHybridSegmentFilters(
  filters: string[],
  request: ExportRequest,
  includeVideo = true,
  includeAudio = true,
  normalizeColor = false,
  timeOffset = 0
): { videoSegments: string[]; audioSegments: string[] } {
  const videoSegments: string[] = []
  const audioSegments: string[] = []
  let outputStart = 0
  request.segments.forEach((segment, index) => {
    const { inputIndex, source } = segmentSource(request, segment)
    const segmentDuration = segmentOutputDuration(segment)
    const next = request.segments[index + 1]
    if (includeVideo) {
      const color = normalizeColor ? ':out_color_matrix=bt709:out_range=tv' : ''
      filters.push(`[${inputIndex}:v:0]${hybridSegmentVideo(request, segment, source, timeOffset + outputStart, next, color)},settb=AVTB[vseg${index}]`)
      videoSegments.push(`[vseg${index}]`)
    }
    if (includeAudio) {
      addSegmentAudioFilter(
        filters, inputIndex, source.hasAudio, segment, index, outputStart,
        segmentDuration, segmentPlaybackRate(segment), index > 0, Boolean(next), audioSegments
      )
    }
    outputStart += segmentDuration
  })
  return { videoSegments, audioSegments }
}

function addHybridVideoJoins(filters: string[], videoSegments: string[], request: ExportRequest): void {
  // Download only the short overlapping transition handles; clip bodies stay on VAAPI surfaces. A pre-rendered join
  // discards its handles, so they go to nullsink as surfaces.
  addVideoBaseFilters(filters, videoSegments, request, {
    handleReadback: (req, index) => renderedJoinInput(req, index) < 0 ? `,${VAAPI_READBACK}` : '',
    upload: 'format=nv12,hwupload',
    separateDissolve: true,
    normalizeEachJoin: false
  })
}

/** Intro and Outro edges: the frames around each are read back and run through the CPU graph's own range transitions,
 * on a timeline of their own that starts at the window's first frame, then uploaded again. */
function addHybridRangeTransitions(filters: string[], request: ExportRequest, input: string): string {
  const { fps } = request.canvas
  const effects = (request.videoTransitions ?? []).map(fitVideoRangeTransition)
  const edges = effects.flatMap((effect) => [
    ...(effect.into ? [frameWindow(effect.start, effect.into.duration, fps)] : []),
    ...(effect.out ? [frameWindow(effect.start + effect.duration - effect.out.duration, effect.out.duration, fps)] : [])
  ])
  if (edges.length === 0) return input
  const sourceId = request.segments[0]?.sourceId ?? ''
  addWindowedFilters(filters, request, input, mergeFrameWindows(edges), 'vranges', (label, tail, window, index) => {
    // The transitions keep their timeline times and the window passes its first frame: both graphs snap the same times.
    const island: ExportRequest = {
      ...request,
      segments: [{ id: 'range-window', sourceId, sourceStart: 0, sourceEnd: (window.end - window.first) / fps }],
      videoTransitions: effects.filter((effect) => effect.start < window.end / fps && effect.start + effect.duration > window.first / fps)
    }
    filters.push(`${label}setpts=PTS-STARTPTS,${VAAPI_READBACK}[vranges${index}cpu]`)
    const done = addVideoRangeTransitionFilters(filters, island, `vranges${index}cpu`, `w${index}`, window.first)
    filters.push(`[${done}]format=nv12,hwupload${tail}`)
  })
  return 'vranges'
}

/** Builds a hybrid filtergraph keeping timeline video and overlays on VAAPI surfaces except short transition handles. */
export function buildHybridVaapiFilterGraph(
  request: ExportRequest,
  inputs: PreparedInput[],
  options: { videoOnly?: boolean; normalizeColor?: boolean; timeOffset?: number } = {}
): { graph: string; videoLabel: string; audioLabel: string } {
  const filters: string[] = []
  const includeAudio = !options.videoOnly
  const { videoSegments, audioSegments } = addHybridSegmentFilters(
    filters, request, true, includeAudio, Boolean(options.normalizeColor), options.timeOffset
  )
  addHybridVideoJoins(filters, videoSegments, request)
  if (includeAudio) {
    if (request.segments.length === 1) filters.push(`${audioSegments[0]}anull[basea]`)
    else filters.push(`${audioSegments.join('')}concat=n=${request.segments.length}:v=0:a=1[basea]`)
  }

  let videoLabel = addHybridRangeTransitions(filters, request, addFocusZoomFilters(filters, request, 'basev', true))
  const visualInputs = inputs
    .filter(({ overlay }) => overlay.type !== 'audio')
    .sort((left, right) => left.overlay.zIndex - right.overlay.zIndex)
  visualInputs.forEach(({ overlay, index, trimOffset }, order) => {
    if (overlay.type === 'audio') return
    videoLabel = addHybridOverlayFilter(filters, overlay, index, order, videoLabel, request, trimOffset)
  })
  if (includeAudio) addAudioOverlayFilters(filters, inputs, timelineDuration(request.segments))
  return { graph: filters.join(';'), videoLabel, audioLabel: 'aout' }
}

/** Builds an audio-only filtergraph matching the hybrid timeline for unprivileged audio encoding. */
export function buildHybridAudioOnlyFilterGraph(
  request: ExportRequest,
  inputs: PreparedInput[]
): { graph: string; audioLabel: string } {
  const filters: string[] = []
  const { audioSegments } = addHybridSegmentFilters(filters, request, false, true)
  if (request.segments.length === 1) filters.push(`${audioSegments[0]}anull[basea]`)
  else filters.push(`${audioSegments.join('')}concat=n=${request.segments.length}:v=0:a=1[basea]`)
  addAudioOverlayFilters(filters, inputs, timelineDuration(request.segments))
  return { graph: filters.join(';'), audioLabel: 'aout' }
}
