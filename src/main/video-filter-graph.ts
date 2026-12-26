import type { ExportRequest, SourceSegment } from '../types'
import { bodyFrames, joinFootage, joinFrames, joinHandleFrames, segmentOutputDuration, segmentPlaybackRate } from '../segment-time'
import { isShortCanvas } from '../short-frame'
import { framingFilter } from './export-framing'
import { spinTransitionFilters } from '../spin-transition'
import { creativeTransitionFilters } from '../creative-transitions'
import { addFocusZoomFilters } from './focus-zoom'
import { addClipDissolveFilter, addVideoRangeTransitionFilters, clipDissolveFilter, clipFadeFilter } from './video-range-transition'
import { addVisualFilters, type PreparedInput } from './visual-filters'
import { isRunnerTransition } from '../transitions/registry'
import { renderedTransitionSourceId } from './preview-seek'

function seconds(value: number): string {
  return Math.max(0, value).toFixed(6)
}

function required<T>(value: T | undefined, message: string): T {
  if (value === undefined) throw new Error(message)
  return value
}

export function exportSegmentSource(
  request: ExportRequest,
  segment: SourceSegment
): { inputIndex: number; source: ExportRequest['sources'][number]['metadata'] } {
  const inputIndex = request.sources.findIndex((source) => source.id === segment.sourceId)
  const source = request.sources[inputIndex]?.metadata
  if (inputIndex < 0 || !source) throw new Error('A timeline video source is missing')
  return { inputIndex, source }
}

/** Video of one timeline segment as `[vsegN]`, extended by the next join's handle; also used to pre-render that join. */
export function segmentVideoFilter(request: ExportRequest, segment: SourceSegment, index: number, outputStart: number): string {
  const { inputIndex, source } = exportSegmentSource(request, segment)
  const playbackRate = segmentPlaybackRate(segment)
  const segmentDuration = segmentOutputDuration(segment)
  const { fps } = request.canvas
  const handleFrames = joinHandleFrames(request.segments[index + 1], fps)
  const handle = handleFrames / fps
  // A segment on either side of a join ends on its planned count, the last one too: a 24 fps clip gave a frame less.
  const joined = handleFrames > 0 || joinHandleFrames(segment, fps) > 0
  const frames = joined ? bodyFrames(outputStart, segmentDuration, fps) + handleFrames : undefined
  const scaleAndCrop = framingFilter(request, source, outputStart)
  if (segment.kind === 'freeze') {
    const hold = segmentHold(segmentDuration + handle, frames, fps)
    const freezeChain = isShortCanvas(request.canvas)
      ? `select='eq(n,0)',setsar=1,fps=${fps},${hold},${scaleAndCrop}`
      : `select='eq(n,0)',${scaleAndCrop},setsar=1,fps=${fps},${hold}`
    return `[${inputIndex}:v:0]trim=start=${seconds(segment.sourceTime)},setpts=PTS-STARTPTS,${freezeChain},settb=AVTB,format=yuv420p[vseg${index}]`
  }
  const footageEnd = segment.sourceEnd + joinFootage(request.segments[index + 1]) * playbackRate
  return `[${inputIndex}:v:0]trim=start=${seconds(segment.sourceStart)}:end=${seconds(footageEnd)},` +
    `setpts=(PTS-STARTPTS)/${playbackRate},${scaleAndCrop},setsar=1,fps=${fps},` +
    (frames ? `${segmentHold(handle, frames, fps)},` : '') + `settb=AVTB,format=yuv420p[vseg${index}]`
}

/**
 * Clones the last picture for `pad` seconds and ends the segment. One that carries the next join's handle ends on exactly
 * `frames`, the count the joins plan with (joinFrames): trimmed in seconds, FFmpeg gave a frame less on some starts,
 * which cut the next mix short.
 */
export function segmentHold(pad: number, frames: number | undefined, fps: number): string {
  if (frames === undefined) return `tpad=stop_mode=clone:stop_duration=${seconds(pad)},trim=duration=${seconds(pad)}`
  return `tpad=stop_mode=clone:stop_duration=${seconds(pad + 1 / fps)},trim=end_frame=${frames}`
}

export function addVideoSegmentFilter(
  filters: string[],
  request: ExportRequest,
  segment: SourceSegment,
  index: number,
  outputStart: number,
  videoSegments: string[]
): void {
  filters.push(segmentVideoFilter(request, segment, index, outputStart))
  videoSegments.push(`[vseg${index}]`)
}

/** Input index of the pre-rendered clip of the join at segment `index`, or -1 when the graph mixes that join itself. */
export function renderedJoinInput(request: ExportRequest, index: number): number {
  const segment = request.segments[index]
  return segment ? request.sources.findIndex((source) => source.id === renderedTransitionSourceId(segment.id)) : -1
}

/**
 * The mix of a runner join: its rendered frames replace both handles. The rendered clip has exactly
 * the frames the handles had, so concat timing is as with a filter-graph transition. A join outside a preview range is
 * not rendered; a crossfade of the snapped `duration` fills it, and the range trim drops those frames. Undefined for
 * filter-graph effects.
 */
export function runnerJoinFilters(
  request: ExportRequest, index: number, outgoing: string, incoming: string, mixed: string, duration: number,
  input = renderedJoinInput(request, index)
): string[] | undefined {
  const segment = request.segments[index]
  const transition = segment?.kind === 'freeze' ? undefined : segment?.transition
  if (!segment || !transition || !isRunnerTransition(transition.effect)) return undefined
  if (input < 0) return [`${outgoing}${incoming}${clipFadeFilter(`vrunner${index}`, duration, request.canvas.fps)}${mixed}`]
  return [`[${input}:v:0]setpts=PTS-STARTPTS,settb=AVTB,fps=${request.canvas.fps},format=yuv420p${mixed}`]
}

export interface VideoJoinBackend {
  handleReadback?: (request: ExportRequest, index: number) => string
  upload?: string
  separateDissolve?: boolean
  normalizeEachJoin?: boolean
}

/** Shared join planner, handle splits, trims and concat for CPU and hybrid VAAPI export graphs. */
export function addVideoBaseFilters(
  filters: string[],
  videoSegments: string[],
  request: ExportRequest,
  backend: VideoJoinBackend = {}
): void {
  const fps = request.canvas.fps
  const normalizeClock = `settb=AVTB,setpts=round(N*1000000/${fps}),fps=${fps},settb=AVTB`
  const normalizeEach = backend.normalizeEachJoin ?? true
  let currentLabel = required(videoSegments[0], 'The timeline is empty')
  const firstSegment = required(request.segments[0], 'The timeline is empty')
  let outputDuration = segmentOutputDuration(firstSegment)

  for (let index = 1; index < request.segments.length; index += 1) {
    const segment = required(request.segments[index], 'A timeline video segment is missing')
    const nextLabel = required(videoSegments[index], 'A timeline video segment is missing')
    const isLast = index === request.segments.length - 1
    const joinedLabel = `[vjoin${index}]`
    const rawJoined = normalizeEach && !isLast ? `[vjoinraw${index}]` : joinedLabel
    const plan = joinFrames(request.segments, index, outputDuration, fps)
    if (segment.kind !== 'freeze' && segment.transition && plan) {
      const { first: prefixFrames, frames: transFrames, incoming: incomingFrames } = plan
      const duration = transFrames / fps
      const prefix = `vprefix${index}`
      const outgoing = `voutgoing${index}`
      const mixed = `[vmixed${index}]`
      const mixedOut = backend.upload ? `[vmixedraw${index}]` : mixed
      const incomingHead = `vincoming${index}`
      const incomingRemainder = `vremainder${index}`
      const hasRemainder = incomingFrames > transFrames
      const resetTs = 'setpts=PTS-STARTPTS,settb=AVTB'
      const rendered = renderedJoinInput(request, index)
      const runner = runnerJoinFilters(
        request, index, `[${outgoing}trimmed]`, `[${incomingHead}trimmed]`, mixedOut, duration, rendered
      )
      const trimPrefix = `trim=end_frame=${prefixFrames},${resetTs}[${prefix}trimmed]`
      const trimRemainder = `trim=start_frame=${transFrames}:end_frame=${incomingFrames},${resetTs}[${incomingRemainder}trimmed]`

      if (runner && rendered >= 0) {
        // A nullsink on a split handle can pull the entire joined prefix ahead of the output.
        // Only a wholly replaced incoming segment needs a sink, with no split to buffer its frames.
        filters.push(`${currentLabel}${trimPrefix}`, `${nextLabel}${hasRemainder ? trimRemainder : 'nullsink'}`)
      } else {
        const readback = backend.handleReadback ? backend.handleReadback(request, index) : ''
        filters.push(
          `${currentLabel}split=2[${prefix}][${outgoing}]`,
          `[${prefix}]${trimPrefix}`,
          `[${outgoing}]trim=start_frame=${prefixFrames}:end_frame=${prefixFrames + transFrames},${resetTs},fps=${fps}${readback}[${outgoing}trimmed]`
        )
        if (hasRemainder) {
          filters.push(
            `${nextLabel}split=2[${incomingHead}][${incomingRemainder}]`,
            `[${incomingHead}]trim=end_frame=${transFrames},${resetTs},fps=${fps}${readback}[${incomingHead}trimmed]`,
            `[${incomingRemainder}]${trimRemainder}`
          )
        } else {
          filters.push(`${nextLabel}trim=end_frame=${transFrames},${resetTs},fps=${fps}${readback}[${incomingHead}trimmed]`)
        }
      }
      const creative = runner ?? creativeTransitionFilters(
        segment.transition.effect, `[${outgoing}trimmed]`, `[${incomingHead}trimmed]`,
        outgoing, incomingHead, mixedOut, fps, duration, request.canvas.width, request.canvas.height
      )
      if (creative) filters.push(...creative)
      else if (segment.transition.effect === 'spin') filters.push(...spinTransitionFilters(`[${outgoing}trimmed]`,
        `[${incomingHead}trimmed]`, outgoing, incomingHead, mixedOut, fps, duration, request.canvas.width, request.canvas.height))
      else if (segment.transition.effect === 'dissolve' && backend.separateDissolve) {
        const fade = clipFadeFilter(`vfade${index}`, duration, fps, 'dissolve')
        filters.push(`[${outgoing}trimmed][${incomingHead}trimmed]${fade},${clipDissolveFilter(`vdissolve${index}`, duration, fps)}${mixedOut}`)
      } else if (segment.transition.effect === 'fade' || segment.transition.effect === 'dissolve') filters.push(
        `[${outgoing}trimmed][${incomingHead}trimmed]${clipFadeFilter(`vfade${index}`, duration, fps, segment.transition.effect)}${mixedOut}`
      )
      else filters.push(
        `[${outgoing}trimmed][${incomingHead}trimmed]xfade=transition=${segment.transition.effect}:` +
        `duration=${seconds(duration)}:offset=0${mixedOut}`
      )
      if (backend.upload) filters.push(`${mixedOut}${backend.upload}${mixed}`)
      const concatInputs = hasRemainder
        ? `[${prefix}trimmed]${mixed}[${incomingRemainder}trimmed]`
        : `[${prefix}trimmed]${mixed}`
      filters.push(`${concatInputs}concat=n=${hasRemainder ? 3 : 2}:v=1:a=0${rawJoined}`)
    } else {
      filters.push(`${currentLabel}${nextLabel}concat=n=2:v=1:a=0${rawJoined}`)
    }
    if (normalizeEach && !isLast) filters.push(`${rawJoined}${normalizeClock}${joinedLabel}`)
    currentLabel = joinedLabel
    outputDuration += segmentOutputDuration(segment)
  }
  filters.push(`${currentLabel}${normalizeClock}[basev]`)
}

/** Builds a video-only graph reusing the exact segment, transition, Short crop, zoom, and overlay logic. */
export function buildVideoOnlyFilterGraph(
  request: ExportRequest,
  inputs: PreparedInput[],
  globalTimeOffset = 0
): { graph: string; videoLabel: string } {
  const filters: string[] = []
  const videoSegments: string[] = []
  let outputStart = globalTimeOffset
  request.segments.forEach((segment, index) => {
    addVideoSegmentFilter(filters, request, segment, index, outputStart, videoSegments)
    outputStart += segmentOutputDuration(segment)
  })
  addVideoBaseFilters(filters, videoSegments, request)
  const dissolvedLabel = addClipDissolveFilter(filters, request, 'basev')
  const cameraLabel = addFocusZoomFilters(filters, request, dissolvedLabel)
  const transitionedLabel = addVideoRangeTransitionFilters(filters, request, cameraLabel)
  const videoLabel = addVisualFilters(filters, inputs, request, transitionedLabel)
  return { graph: filters.join(';'), videoLabel }
}
