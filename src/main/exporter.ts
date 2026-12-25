import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { ExportRequest, SourceSegment } from '../types'
import { exportBitrateTarget, STRIP_METADATA_ARGS, withExportBitrate } from './export-bitrate'
import { exportEncoders, hardwareLabelForRenderNode, integratedDecodeDevice, probeVaapiSurfaceDecode, softwareEncoder } from './export-encoder'
import { buildHybridAudioOnlyFilterGraph, buildHybridVaapiFilterGraph, canUseHybridVaapiGraph, HYBRID_VAAPI_DECODE_ARGS } from './vaapi-filter-graph'
import { ensureDiskSpace, ensureFaceExportDiskSpace } from './export-space'
import { jobs } from './jobs'
import { cancelLatches } from './cancel-latch'
import { addAudioOverlayFilters } from './audio-filters'
import { segmentOutputDuration, segmentPlaybackRate, timelineDuration } from '../segment-time'
import { FaceAuthorizationError } from './face-process'
import { encodeWithFaces } from './face-export'
import { tryReuseFacePreview } from './face-preview-cache'
import { restrictedIntelRenderNode } from './intel-device'
import { encodeWithPrivilegedGpu, encodeWithPrivilegedHybridGpu } from './privileged-export'
import { clippedFaceRequest, previewFilterGraph, type PreviewRange } from './preview-range'
import { applyPreviewSeek, prepareTimelineInputs, preparePreviewSeek, type PreviewSeekPlan } from './preview-seek'
import { addClipDissolveFilter, addVideoRangeTransitionFilters } from './video-range-transition'
import { requireUpscalePack } from './upscale-pack'
import { encodeWithUpscale, type UpscaleExportContext } from './upscale-export'
import {
  upscalePlan, upscaleRenderRequest, flashSpatialSupportMessage, isFlashSpatialSupported,
  isRifeGeometrySupported, rifeGeometrySupportMessage
} from '../upscale'
import { overlayInputArgs } from './export-inputs'
import { addSegmentAudioFilter } from './segment-audio'
import { narrationCopyArgs } from './narration-copy'
import { ffmpegPath } from './binaries'
import { addFocusZoomFilters } from './focus-zoom'
import { renderRunnerTransitions } from './transition-render'
import { prepareFfmpegArguments } from './ffmpeg-arguments'
import { addVisualFilters, type PreparedInput } from './visual-filters'
import { addVideoBaseFilters, addVideoSegmentFilter, exportSegmentSource } from './video-filter-graph'
export { loopsInput } from './export-inputs'
export { buildVideoOnlyFilterGraph } from './video-filter-graph'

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
  addVideoSegmentFilter(filters, request, segment, index, outputStart, videoSegments)
  const { inputIndex, source } = exportSegmentSource(request, segment)
  addSegmentAudioFilter(
    filters, inputIndex, source.hasAudio, segment, index, outputStart,
    segmentOutputDuration(segment), segmentPlaybackRate(segment),
    index > 0, Boolean(request.segments[index + 1]), audioSegments
  )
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
    const plan = upscalePlan(request.canvas, request.upscale.mode, request.focusZooms, request, request.upscale.scope)
    const noOpUpscale = !plan.spatial && !plan.interpolate &&
      plan.canvas.width === request.canvas.width && plan.canvas.height === request.canvas.height &&
      plan.canvas.fps === request.canvas.fps
    if (!noOpUpscale) {
      if (!isFlashSpatialSupported(plan)) throw new Error(flashSpatialSupportMessage)
      if (plan.interpolate && !isRifeGeometrySupported(plan.canvas.width, plan.canvas.height)) {
        throw new Error(rifeGeometrySupportMessage)
      }
      const pack = await requireUpscalePack({
        spatial: plan.spatial,
        ...(plan.spatial ? { mode: plan.mode } : {}),
        ...(plan.clipResolutionFlash ? { nativeResolution: true } : {})
      })
      upscaleContext = { plan, pack }
    } else {
      const withoutUpscale = { ...request }
      delete withoutUpscale.upscale
      request = withoutUpscale
    }
  }
  const outputDirectory = dirname(request.outputPath)
  await mkdir(outputDirectory, { recursive: true })
  const duration = range ? range[1] - range[0] : timelineDuration(request.segments)
  await ensureDiskSpace(request, duration)
  const temporaryDirectory = await mkdtemp(join(outputDirectory, '.otc-export-'))
  const temporaryOutput = join(temporaryDirectory, `.${randomUUID()}.otc.mp4`)
  const jobId = randomUUID()
  // Keeps a Cancel that lands between two attempts (probes, model preparation, encoder fallbacks).
  cancelLatches.register(jobId)
  try {
    let copy = range ? null : narrationCopyArgs(request, temporaryOutput)
    if (copy && await requiresArcAv1Export()) {
      copy = narrationCopyArgs(request, temporaryOutput, { requireAv1: true })
    }
    if (copy) await jobs.run(ffmpegPath(), await prepareFfmpegArguments(copy, temporaryDirectory), 'export', duration, jobId, 'Keeping original video; replacing narration', { phase: 'encoding', hardwareLabel: 'CPU' })
    const reused = copy ? true : range || request.upscale ? false : await tryReuseFacePreview(request, temporaryOutput, jobId, duration)
    if (!reused) {
      const workerRequest = clippedFaceRequest(request, range)
      if (request.upscale || workerRequest.faceBlurs?.length) {
        await ensureFaceExportDiskSpace(request, temporaryDirectory, {
          duration,
          ...(upscaleContext ? { nativeResolution: upscaleContext.pack.nativeResolution } : {})
        })
      }
      await encodeVideo(request, temporaryDirectory, temporaryOutput, duration, jobId, range, upscaleContext)
    }
    await rename(temporaryOutput, request.outputPath)
  } catch (error) {
    await rm(temporaryOutput, { force: true }).catch(() => undefined)
    throw error
  } finally {
    cancelLatches.clear(jobId)
    await rm(temporaryDirectory, { recursive: true, force: true }).catch(() => undefined)
  }
}

// Every cancel path throws exactly this text; a declined GPU prompt also says "cancelled" but must fall back to the CPU.
function isCancellation(error: unknown): boolean {
  return error instanceof Error && error.message === 'Job cancelled'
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
  const renderedTransitions = await renderRunnerTransitions(request, directory, jobId, range)
  if (renderedTransitions.length) request = { ...request, renderedTransitions }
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
    await ensureFaceExportDiskSpace(request, directory, { duration })
    let authDenied = false
    if (!range && canUseHybridVaapiGraph(request)) {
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
        if (error instanceof FaceAuthorizationError) authDenied = true
      }
    }
    if (!authDenied) {
      try {
        await encodeWithPrivilegedGpu(request, inputArgs, filter, directory, output, duration, jobId, restrictedNode)
        return
      } catch (error) {
        if (isCancellation(error)) throw error
      }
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
