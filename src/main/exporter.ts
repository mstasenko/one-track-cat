import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { ExportRequest, SourceSegment } from '../types'
import { exportBitrateTarget, STRIP_METADATA_ARGS, withExportBitrate } from './export-bitrate'
import { exportEncoders, hardwareLabelForRenderNode, integratedDecodeDevice, probeVaapiSurfaceDecode, softwareEncoder } from './export-encoder'
import { buildHybridAudioOnlyFilterGraph, buildHybridVaapiFilterGraph, canUseHybridVaapiGraph, HYBRID_VAAPI_DECODE_ARGS } from './vaapi-filter-graph'
import { ensureDiskSpace, ensureFaceExportDiskSpace } from './export-space'
import { jobs } from './jobs'
import { addAudioOverlayFilters } from './audio-filters'
import { segmentOutputDuration, segmentPlaybackRate, timelineDuration } from '../segment-time'
import { encodeWithFaces } from './face-export'
import { tryReuseFacePreview } from './face-preview-cache'
import { restrictedIntelRenderNode } from './intel-device'
import { encodeWithPrivilegedGpu, encodeWithPrivilegedHybridGpu } from './privileged-export'
import { clippedFaceRequest, previewFilterGraph, type PreviewRange } from './preview-range'
import { applyPreviewSeek, prepareTimelineInputs, preparePreviewSeek, type PreviewSeekPlan } from './preview-seek'
import { addClipDissolveFilter, addVideoRangeTransitionFilters, clipFadeFilter } from './video-range-transition'
import { requireUpscalePack } from './upscale-pack'
import { encodeWithUpscale, type UpscaleExportContext } from './upscale-export'
import { isShortCanvas, shortFramePositionExpression } from '../short-frame'
import { upscalePlan, upscaleRenderRequest, flashSpatialSupportMessage, isFlashSpatialSupported } from '../upscale'
import { overlayInputArgs } from './export-inputs'
import { audioTempoFilter, segmentAudioEnvelope } from './segment-audio'
import { narrationCopyArgs } from './narration-copy'
import { ffmpegPath } from './binaries'
import { spinTransitionFilters } from '../spin-transition'
import { creativeTransitionFilters } from '../creative-transitions'
import { addFocusZoomFilters } from './focus-zoom'
import { prepareFfmpegArguments } from './ffmpeg-arguments'
import { addVisualFilters, type PreparedInput } from './visual-filters'
export { loopsInput } from './export-inputs'

export { prepareTimelineInputs } from './preview-seek'
export { estimatedExportBytes, ensureFaceExportDiskSpace } from './export-space'

type Encoder = Awaited<ReturnType<typeof exportEncoders>>[number]

function seconds(value: number): string {
  return Math.max(0, value).toFixed(6)
}

export function buildFilterGraph(request: ExportRequest, inputs: PreparedInput[]): {
  graph: string
  videoLabel: string
  audioLabel: string
} {
  const filters: string[] = []
  const { videoSegments, audioSegments } = addSegmentFilters(filters, request)
  addBaseFilters(filters, videoSegments, audioSegments, request)
  const dissolvedLabel = addClipDissolveFilter(filters, request, 'basev')
  const cameraLabel = addFocusZoomFilters(filters, request, dissolvedLabel)
  const transitionedLabel = addVideoRangeTransitionFilters(filters, request, cameraLabel)
  const videoLabel = addVisualFilters(filters, inputs, request, transitionedLabel)
  const duration = timelineDuration(request.segments)
  addAudioOverlayFilters(filters, inputs, duration)
  return { graph: filters.join(';'), videoLabel, audioLabel: 'aout' }
}

function addSegmentFilters(filters: string[], request: ExportRequest): {
  videoSegments: string[]
  audioSegments: string[]
} {
  const videoSegments: string[] = []
  const audioSegments: string[] = []
  let outputStart = 0
  request.segments.forEach((segment, index) => {
    addSegmentFilter(filters, request, segment, index, outputStart, videoSegments, audioSegments)
    outputStart += segmentOutputDuration(segment)
  })
  return { videoSegments, audioSegments }
}

function addSegmentFilter(filters: string[], request: ExportRequest, segment: SourceSegment, index: number, outputStart: number, videoSegments: string[], audioSegments: string[]): void {
    const { inputIndex, source } = exportSegmentSource(request, segment)
    const playbackRate = segmentPlaybackRate(segment)
    const segmentDuration = segmentOutputDuration(segment)
    // Continue source footage beneath the next clip; only pad if its source ends.
    // The extra video is consumed by xfade, so audio and timeline length stay unchanged.
    const next = request.segments[index + 1]
    const handle = next?.kind !== 'freeze' ? next?.transition?.duration ?? 0 : 0
    const videoDuration = segmentDuration + handle
    const { fps } = request.canvas
    const scaleAndCrop = exportScaleAndCrop(request, outputStart)
    if (segment.kind === 'freeze') {
      // Scale the still once before cloning it; for Shorts with reframing, clone first so output-time crop pans across the hold (M38).
      const freezeChain = isShortCanvas(request.canvas)
        ? `select='eq(n,0)',setsar=1,fps=${fps},tpad=stop_mode=clone:stop_duration=${seconds(videoDuration)},trim=duration=${seconds(videoDuration)},${scaleAndCrop}`
        : `select='eq(n,0)',${scaleAndCrop},setsar=1,fps=${fps},tpad=stop_mode=clone:stop_duration=${seconds(videoDuration)},trim=duration=${seconds(videoDuration)}`
      filters.push(`[${inputIndex}:v:0]trim=start=${seconds(segment.sourceTime)},setpts=PTS-STARTPTS,${freezeChain},settb=AVTB,format=yuv420p[vseg${index}]`)
      filters.push(`anullsrc=channel_layout=stereo:sample_rate=48000:d=${seconds(segment.duration)}[aseg${index}]`)
      videoSegments.push(`[vseg${index}]`)
      audioSegments.push(`[aseg${index}]`)
      return
    }
    filters.push(
      `[${inputIndex}:v:0]trim=start=${seconds(segment.sourceStart)}:end=${seconds(segment.sourceEnd + handle * playbackRate)},` +
      `setpts=(PTS-STARTPTS)/${playbackRate},${scaleAndCrop},setsar=1,fps=${fps},` +
      (handle > 0 ? `tpad=stop_mode=clone:stop_duration=${seconds(handle)},trim=duration=${seconds(videoDuration)},` : '') +
      `settb=AVTB,format=yuv420p[vseg${index}]`
    )
    videoSegments.push(`[vseg${index}]`)
    const fadeIn = index > 0
    const fadeOut = Boolean(next)
    const deClickFilters = segmentAudioEnvelope(segmentDuration, fadeIn, fadeOut)
    if (source.hasAudio) {
      filters.push(
        `[${inputIndex}:a:0]atrim=start=${seconds(segment.sourceStart)}:end=${seconds(segment.sourceEnd)},` +
        `asetpts=PTS-STARTPTS,${audioTempoFilter(playbackRate)},aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo` +
        `${deClickFilters}[aseg${index}]`
      )
    } else {
      filters.push(`anullsrc=channel_layout=stereo:sample_rate=48000:d=${seconds(segmentDuration)}[aseg${index}]`)
    }
    audioSegments.push(`[aseg${index}]`)
}

function exportSegmentSource(request: ExportRequest, segment: SourceSegment): { inputIndex: number; source: ExportRequest['sources'][number]['metadata'] } {
  const inputIndex = request.sources.findIndex((source) => source.id === segment.sourceId)
  const source = request.sources[inputIndex]?.metadata
  if (inputIndex < 0 || !source) throw new Error('A timeline video source is missing')
  return { inputIndex, source }
}

function exportScaleAndCrop(request: ExportRequest, outputStart: number): string {
  const { width, height, fit } = request.canvas
  if (isShortCanvas(request.canvas)) {
    const time = outputStart > 0 ? `(t+${seconds(outputStart)})` : 't'
    const position = shortFramePositionExpression(request.shortFramePoints ?? [], time, request.canvas.shortFramePosition)
    return `scale=${width}:${height}:force_original_aspect_ratio=increase,` +
      `crop=${width}:${height}:x='(iw-ow)*(${position})':y='(ih-oh)/2'`
  }
  return fit === 'cover'
    ? `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`
    : `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black`
}

function addBaseFilters(
  filters: string[],
  videoSegments: string[],
  audioSegments: string[],
  request: ExportRequest
): void {
  addVideoBaseFilters(filters, videoSegments, request)
  if (request.segments.length === 1) {
    filters.push(`${audioSegments[0]}anull[basea]`)
  } else {
    filters.push(`${audioSegments.join('')}concat=n=${request.segments.length}:v=0:a=1[basea]`)
  }
}

function addVideoBaseFilters(
  filters: string[],
  videoSegments: string[],
  request: ExportRequest
): void {
  let currentLabel = required(videoSegments[0], 'The timeline is empty')
  const firstSegment = required(request.segments[0], 'The timeline is empty')
  let outputDuration = segmentOutputDuration(firstSegment)

  for (let index = 1; index < request.segments.length; index += 1) {
    const segment = required(request.segments[index], 'A timeline video segment is missing')
    const nextLabel = required(videoSegments[index], 'A timeline video segment is missing')
    const joinedLabel = `[vjoin${index}]`
    if (segment.kind !== 'freeze' && segment.transition) {
      // Split the preceding clip's tail handle and the incoming clip's head so
      // the overlap transition consumes only the handle without shortening audio.
      const duration = segment.transition.duration
      const prefix = `vprefix${index}`
      const outgoing = `voutgoing${index}`
      const mixed = `[vmixed${index}]`
      const incomingHead = `vincoming${index}`
      const incomingRemainder = `vremainder${index}`
      const nextSegment = request.segments[index + 1]
      const nextHandle = nextSegment?.kind !== 'freeze' ? nextSegment?.transition?.duration ?? 0 : 0
      const hasRemainder = segmentOutputDuration(segment) + nextHandle > duration
      const resetTs = 'setpts=PTS-STARTPTS,settb=AVTB'

      filters.push(
        `${currentLabel}split=2[${prefix}][${outgoing}]`,
        `[${prefix}]trim=end=${seconds(outputDuration)},${resetTs}[${prefix}trimmed]`,
        `[${outgoing}]trim=start=${seconds(outputDuration)}:duration=${seconds(duration)},${resetTs},fps=${request.canvas.fps}[${outgoing}trimmed]`
      )
      if (hasRemainder) {
        filters.push(
          `${nextLabel}split=2[${incomingHead}][${incomingRemainder}]`,
          `[${incomingHead}]trim=duration=${seconds(duration)},${resetTs},fps=${request.canvas.fps}[${incomingHead}trimmed]`,
          `[${incomingRemainder}]trim=start=${seconds(duration)},${resetTs}[${incomingRemainder}trimmed]`
        )
      } else {
        filters.push(`${nextLabel}trim=duration=${seconds(duration)},${resetTs},fps=${request.canvas.fps}[${incomingHead}trimmed]`)
      }
      const creative = creativeTransitionFilters(
        segment.transition.effect, `[${outgoing}trimmed]`, `[${incomingHead}trimmed]`,
        outgoing, incomingHead, mixed, request.canvas.fps, duration, request.canvas.width, request.canvas.height
      )
      if (creative) filters.push(...creative)
      else if (segment.transition.effect === 'spin') filters.push(...spinTransitionFilters(`[${outgoing}trimmed]`,
        `[${incomingHead}trimmed]`, outgoing, incomingHead, mixed, request.canvas.fps, duration, request.canvas.width, request.canvas.height))
      else if (segment.transition.effect === 'fade' || segment.transition.effect === 'dissolve') filters.push(
        `[${outgoing}trimmed][${incomingHead}trimmed]${clipFadeFilter(`vfade${index}`, duration, request.canvas.fps, segment.transition.effect)}${mixed}`
      )
      else filters.push(
        `[${outgoing}trimmed][${incomingHead}trimmed]xfade=transition=${segment.transition.effect}:` +
        `duration=${seconds(duration)}:offset=0${mixed}`
      )
      const concatInputs = hasRemainder
        ? `[${prefix}trimmed]${mixed}[${incomingRemainder}trimmed]`
        : `[${prefix}trimmed]${mixed}`
      filters.push(`${concatInputs}concat=n=${hasRemainder ? 3 : 2}:v=1:a=0${joinedLabel}`)
    } else {
      filters.push(`${currentLabel}${nextLabel}concat=n=2:v=1:a=0${joinedLabel}`)
    }
    currentLabel = joinedLabel
    outputDuration += segmentOutputDuration(segment)
  }
  filters.push(`${currentLabel}null[basev]`)
}

function required<T>(value: T | undefined, message: string): T {
  if (value === undefined) throw new Error(message)
  return value
}

async function requiresArcAv1Export(): Promise<boolean> {
  const restrictedNode = await restrictedIntelRenderNode()
  if (restrictedNode && (await hardwareLabelForRenderNode(restrictedNode)) === 'dGPU') return true
  const encoders = await exportEncoders()
  return encoders.some((encoder) => encoder.hardwareLabel === 'dGPU' && encoder.codec === 'av1_vaapi')
}

export async function exportVideo(request: ExportRequest, range?: PreviewRange): Promise<void> {
  if (request.segments.length === 0) throw new Error('The timeline is empty')
  let upscaleContext: UpscaleExportContext | undefined
  if (request.upscale) {
    if (range) throw new Error('Upscaling applies to the whole export, not a preview range')
    const plan = upscalePlan(request.canvas, request.upscale.mode, request.focusZooms, request)
    if (!isFlashSpatialSupported(plan)) throw new Error(flashSpatialSupportMessage)
    const pack = await requireUpscalePack({ spatial: plan.spatial, ...(plan.spatial ? { mode: plan.mode } : {}) })
    upscaleContext = { plan, pack }
  }
  const outputDirectory = dirname(request.outputPath)
  await mkdir(outputDirectory, { recursive: true })
  await ensureDiskSpace(request)
  const temporaryDirectory = await mkdtemp(join(outputDirectory, '.otc-export-'))
  const temporaryOutput = join(temporaryDirectory, `.${randomUUID()}.otc.mp4`)
  try {
    const duration = range ? range[1] - range[0] : timelineDuration(request.segments)
    const jobId = randomUUID()
    let copy = range ? null : narrationCopyArgs(request, temporaryOutput)
    if (copy && await requiresArcAv1Export()) {
      copy = narrationCopyArgs(request, temporaryOutput, { requireAv1: true })
    }
    if (copy) await jobs.run(ffmpegPath(), await prepareFfmpegArguments(copy, temporaryDirectory), 'export', duration, jobId, 'Keeping original video; replacing narration', { phase: 'encoding', hardwareLabel: 'CPU' })
    const reused = copy ? true : range || request.upscale ? false : await tryReuseFacePreview(request, temporaryOutput, jobId, duration)
    if (!reused) {
      const workerRequest = clippedFaceRequest(request, range)
      if (request.upscale || workerRequest.faceBlurs?.length) await ensureFaceExportDiskSpace(request, temporaryDirectory)
      await encodeVideo(request, temporaryDirectory, temporaryOutput, duration, jobId, range, upscaleContext)
    }
    await rename(temporaryOutput, request.outputPath)
  } catch (error) {
    await rm(temporaryOutput, { force: true }).catch(() => undefined)
    throw error
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true }).catch(() => undefined)
  }
}

function isCancellation(error: unknown): boolean {
  return error instanceof Error && error.message.toLowerCase().includes('cancelled')
}

async function prepareOverlayArgs(overlays: ExportRequest['overlays'], directory: string): Promise<string[][]> {
  const args: string[][] = []
  for (const overlay of overlays) args.push(await overlayInputArgs(overlay, directory))
  return args
}

function validateSegmentSources(request: ExportRequest): void {
  for (const segment of request.segments) {
    if (!request.sources.some((source) => source.id === segment.sourceId)) {
      throw new Error('A timeline video source is missing')
    }
  }
}

function usedSourceMetadata(request: ExportRequest): ExportRequest['sources'][number]['metadata'][] {
  const usedIds = new Set(request.segments.map((segment) => segment.sourceId))
  return request.sources.filter((source) => usedIds.has(source.id)).map((source) => source.metadata)
}

async function prepareInputs(
  request: ExportRequest,
  directory: string,
  range?: PreviewRange,
  overlayArgs?: readonly string[][]
): Promise<{
  inputArgs: string[]
  preparedInputs: PreparedInput[]
  graphRequest: ExportRequest
  seek?: PreviewSeekPlan
}> {
  const inputArgs = ['-hide_banner', '-y']
  const { request: seekRequest, seek } = await preparePreviewSeek(request, range)
  const decodeDevice = await integratedDecodeDevice(usedSourceMetadata(seekRequest))
  const decoderInputArgs = decodeDevice ? ['-hwaccel', 'vaapi', '-hwaccel_device', decodeDevice] : []
  const graphRequest = prepareTimelineInputs(seekRequest, inputArgs, seek, decoderInputArgs)
  const preparedInputs: PreparedInput[] = []
  for (const [offset, overlay] of seekRequest.overlays.entries()) {
    inputArgs.push(...(overlayArgs?.[offset] ?? await overlayInputArgs(overlay, directory)))
    preparedInputs.push({ overlay, index: offset + graphRequest.sources.length })
  }
  return { inputArgs, preparedInputs, graphRequest, seek }
}


function encoderGraph(encoder: Encoder, softwareGraph: string, videoLabel: string): string {
  return encoder.filterSuffix
    ? `${softwareGraph};[${videoLabel}]${encoder.filterSuffix}`
    : softwareGraph
}

function canRetryEncoding(error: unknown, index: number, count: number): boolean {
  return !isCancellation(error) && index < count - 1
}

async function tryHybridVaapiEncode(
  encoders: readonly Encoder[], request: ExportRequest, overlayArgs: readonly string[][],
  directory: string, output: string, duration: number, jobId: string, bitrateTarget: number
): Promise<boolean> {
  if (!canUseHybridVaapiGraph(request)) return false
  const sources = usedSourceMetadata(request)
  for (const candidate of encoders) {
    if (!candidate.devicePath) continue
    if (!(await probeVaapiSurfaceDecode(candidate.executable, candidate.devicePath, sources))) continue
    const inputArgs = ['-hide_banner', '-y']
    const graphRequest = prepareTimelineInputs(request, inputArgs, undefined, HYBRID_VAAPI_DECODE_ARGS)
    const preparedInputs: PreparedInput[] = []
    for (const [offset, overlay] of request.overlays.entries()) {
      inputArgs.push(...(overlayArgs[offset] ?? await overlayInputArgs(overlay, directory)))
      preparedInputs.push({ overlay, index: offset + graphRequest.sources.length })
    }
    const hybridFilter = buildHybridVaapiFilterGraph(graphRequest, preparedInputs)
    const encoder = { ...withExportBitrate(candidate, bitrateTarget), filterSuffix: '', videoLabel: (l: string) => l }
    try {
      await jobs.run(
        encoder.executable,
        await prepareFfmpegArguments(encoderArgs(encoder, inputArgs, hybridFilter, hybridFilter.graph, duration, request.canvas.fps, output), directory),
        'export', duration, jobId, '', { phase: 'encoding', hardwareLabel: encoder.hardwareLabel }
      )
      return true
    } catch (error) {
      if (isCancellation(error)) throw error
      await rm(output, { force: true }).catch(() => undefined)
    }
  }
  return false
}

async function encodeVideo(
  request: ExportRequest,
  directory: string,
  output: string,
  duration: number,
  jobId: string,
  range?: PreviewRange,
  upscaleContext?: UpscaleExportContext
): Promise<void> {
  if (request.upscale && !upscaleContext) {
    throw new Error('Upscaling context is missing')
  }
  if (upscaleContext) request = upscaleRenderRequest(request, upscaleContext.plan)
  const workerRequest = clippedFaceRequest(request, range)
  const bitrateTarget = exportBitrateTarget(request)
  const restrictedNode = !upscaleContext && !workerRequest.faceBlurs?.length ? await restrictedIntelRenderNode() : undefined
  if (!upscaleContext && !workerRequest.faceBlurs?.length && !range && !restrictedNode) {
    validateSegmentSources(request)
    const overlayArgs = await prepareOverlayArgs(request.overlays, directory)
    const encoders = await exportEncoders()
    if (await tryHybridVaapiEncode(encoders, request, overlayArgs, directory, output, duration, jobId, bitrateTarget)) return
    const { inputArgs, preparedInputs, graphRequest, seek } = await prepareInputs(request, directory, range, overlayArgs)
    const filter = previewFilterGraph(applyPreviewSeek(buildFilterGraph(graphRequest, preparedInputs), seek), range)
    await runEncoderCandidates(encoders, inputArgs, filter, directory, output, duration, request.canvas.fps, jobId, bitrateTarget)
    return
  }
  const { inputArgs, preparedInputs, graphRequest, seek } = await prepareInputs(request, directory, range)
  const filter = previewFilterGraph(applyPreviewSeek(buildFilterGraph(graphRequest, preparedInputs), seek), range)
  if (upscaleContext) {
    await encodeWithUpscale(request, inputArgs, filter, directory, output, duration, jobId, upscaleContext)
    return
  }
  if (workerRequest.faceBlurs?.length) {
    const faceContext = { sourceRequest: request, frameOffset: Math.round((range?.[0] ?? 0) * request.canvas.fps), preparationStart: seek?.offset ?? 0 }
    await encodeWithFaces(workerRequest, inputArgs, filter, directory, output, duration, jobId, faceContext)
    return
  }
  if (restrictedNode) {
    await ensureFaceExportDiskSpace(request, directory)
    if (canUseHybridVaapiGraph(request)) {
      try {
        const hybridInputs = ['-hide_banner', '-y']
        const hybridGraphRequest = prepareTimelineInputs(request, hybridInputs, undefined, HYBRID_VAAPI_DECODE_ARGS)
        const hybridPrepared: PreparedInput[] = []
        for (const [offset, overlay] of request.overlays.entries()) {
          hybridInputs.push(...await overlayInputArgs(overlay, directory))
          hybridPrepared.push({ overlay, index: offset + hybridGraphRequest.sources.length })
        }
        const hybridFilter = buildHybridVaapiFilterGraph(hybridGraphRequest, hybridPrepared, { videoOnly: true })
        const audioFilter = buildHybridAudioOnlyFilterGraph(graphRequest, preparedInputs)
        await encodeWithPrivilegedHybridGpu(
          request, hybridInputs, hybridFilter, inputArgs, audioFilter, directory, output, duration, jobId, restrictedNode
        )
        return
      } catch (error) {
        if (isCancellation(error)) throw error
      }
    }
    try {
      await encodeWithPrivilegedGpu(request, inputArgs, filter, directory, output, duration, jobId, restrictedNode)
      return
    } catch (error) {
      if (isCancellation(error)) throw error
    }
    const encoder = withExportBitrate(softwareEncoder(), bitrateTarget)
    const graph = encoderGraph(encoder, filter.graph, filter.videoLabel)
    await jobs.run(
      encoder.executable, await prepareFfmpegArguments(encoderArgs(encoder, inputArgs, filter, graph, duration, request.canvas.fps, output), directory),
      'export', duration, jobId, 'GPU authorization or encoding unavailable; using CPU',
      { phase: 'encoding', hardwareLabel: 'CPU' }
    )
    return
  }
  await runEncoderCandidates(await exportEncoders(), inputArgs, filter, directory, output, duration, request.canvas.fps, jobId, bitrateTarget)
}

async function runEncoderCandidates(
  encoders: readonly Encoder[], inputArgs: string[], filter: ReturnType<typeof buildFilterGraph>,
  directory: string, output: string, duration: number, fps: number, jobId: string, bitrateTarget: number
): Promise<void> {
  for (const [index, candidate] of encoders.entries()) {
    const encoder = withExportBitrate(candidate, bitrateTarget)
    const graph = encoderGraph(encoder, filter.graph, filter.videoLabel)
    try {
      await jobs.run(
        encoder.executable, await prepareFfmpegArguments(encoderArgs(encoder, inputArgs, filter, graph, duration, fps, output), directory),
        'export', duration, jobId, '', { phase: 'encoding', hardwareLabel: encoder.hardwareLabel }
      )
      return
    } catch (error) {
      if (!canRetryEncoding(error, index, encoders.length)) throw error
      // The probe cannot predict every real filter graph or driver failure.
      await rm(output, { force: true }).catch(() => undefined)
    }
  }
}

function encoderArgs(
  encoder: Encoder,
  inputArgs: string[],
  filter: ReturnType<typeof buildFilterGraph>,
  graph: string,
  duration: number,
  fps: number,
  output: string
): string[] {
  return [
    ...encoder.input, ...inputArgs,
    '-filter_complex_threads', '4', '-filter_complex', graph,
    '-map', `[${encoder.videoLabel(filter.videoLabel)}]`, '-map', `[${filter.audioLabel}]`,
    '-r:v', String(fps), '-fps_mode:v', 'cfr',
    '-t', seconds(duration), ...encoder.output,
    '-c:a', 'aac', '-b:a', '256k',
    ...STRIP_METADATA_ARGS,
    '-movflags', '+faststart',
    '-progress', 'pipe:1', '-nostats', output
  ]
}
