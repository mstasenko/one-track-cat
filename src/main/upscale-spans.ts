import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ExportRequest } from '../types'
import { timelineCutFrames, upscaleSourceFrame, type UpscalePlan } from '../upscale'
import { ffmpegPath } from './binaries'
import { exportBitrateTarget, muxStallLimitMs, muxVideoAudioArgs, withExportBitrate } from './export-bitrate'
import {
  exportEncoders, hardwareLabelForRenderNode, probeVaapiSurfaceDecode,
  SDR_BT709_COLOR_TAGS, SDR_RGB_TO_NV12_FILTER, vaapiCodecOutput, type ExportEncoder
} from './export-encoder'
import { overlayInputArgs, overlayPrerollSeek } from './export-inputs'
import { rawVideoEncoderCommand } from './face-export'
import { FaceAuthorizationError, runFacePipeline } from './face-process'
import { prepareFfmpegArguments } from './ffmpeg-arguments'
import { jobs } from './jobs'
import { prepareTimelineInputs } from './preview-seek'
import { obuVideoRemuxCommand, privilegedSpanObuCommand, vaapiFfmpegPath, type PrivilegedSpanEntry } from './privileged-export'
import { upscaleWorkerCommand } from './upscale-command'
import type { UpscalePack } from './upscale-pack'
import { buildSpanProgressSegments, UpscaleProgressTracker } from './upscale-progress'
import { clipRequestToSpan, planUpscaleSpans, usedSourceMetadata, type ClippedSpanRequest, type UpscaleSpan } from './upscale-spans-plan'
import { buildHybridAudioOnlyFilterGraph, buildHybridVaapiFilterGraph, HYBRID_VAAPI_DECODE_ARGS } from './vaapi-filter-graph'
import { buildVideoOnlyFilterGraph } from './video-filter-graph'
import type { PreparedInput } from './visual-filters'

export { clipRequestToSpan, planUpscaleSpans, type ClippedSpanRequest, type UpscaleSpan } from './upscale-spans-plan'

export interface UpscaleSpansContext {
  plan: UpscalePlan
  pack: UpscalePack
}

export type UpscaleSpansResult =
  | { status: 'completed' }
  | { status: 'ineligible' }
  | { status: 'authorization_failed'; error: Error }
  | { status: 'failed'; error: Error }

const MAX_INLINE_GRAPH_BYTES = 32 * 1024

function sec(value: number): string { return Math.max(0, value).toFixed(6) }

function trackFilterScripts(args: readonly string[], tempPaths: string[]): void {
  for (let i = 1; i < args.length; i += 1) {
    if (args[i - 1] === '-filter_complex_script' && args[i]) tempPaths.push(args[i] ?? '')
  }
}

function isCancellation(error: unknown): boolean {
  return error instanceof Error && error.message === 'Job cancelled'
}

function checkCancelled(jobId: string): void {
  if (jobs.isCancelled(jobId)) throw new Error('Job cancelled')
}


async function prepareSpanInputs(
  clipped: ClippedSpanRequest,
  directory: string,
  decodeArgs: readonly string[]
): Promise<{ inputArgs: string[]; graphRequest: ExportRequest; preparedInputs: PreparedInput[] }> {
  const inputArgs = ['-hide_banner', '-y']
  const graphRequest = prepareTimelineInputs(clipped.request, inputArgs, undefined, decodeArgs)
  const preparedInputs: PreparedInput[] = []
  for (const [offset, overlay] of clipped.request.overlays.entries()) {
    const seek = clipped.overlaySeeks[offset] ?? 0
    const { trimOffset } = overlayPrerollSeek(seek)
    inputArgs.push(...await overlayInputArgs(overlay, directory, seek))
    preparedInputs.push({ overlay, index: offset + graphRequest.sources.length, ...(trimOffset > 0 ? { trimOffset } : {}) })
  }
  return { inputArgs, graphRequest, preparedInputs }
}

/** The hybrid graph of one VAAPI span, ending in `[vapad]`. Its timeline starts at the span's start: the Short pan runs on
 * from there, and the graph is padded and capped to the span's exact frames so a slightly misaligned seek never ends a
 * frame short. */
export async function vaapiSpanGraph(
  clipped: ClippedSpanRequest, span: UpscaleSpan, directory: string
): Promise<{ inputArgs: string[]; graph: string }> {
  const { inputArgs, graphRequest, preparedInputs } = await prepareSpanInputs(clipped, directory, HYBRID_VAAPI_DECODE_ARGS)
  const hybrid = buildHybridVaapiFilterGraph(graphRequest, preparedInputs, { videoOnly: true, normalizeColor: true, timeOffset: span.start })
  const pad = `[${hybrid.videoLabel}]tpad=stop_mode=clone:stop=${span.frameCount},trim=end_frame=${span.frameCount}[vapad]`
  return { inputArgs, graph: `${hybrid.graph};${pad}` }
}

/** The CPU graph of one AI span, ending in `[upscaleinput]`, the frames the upscaler gets. */
export async function aiSpanGraph(clipped: ClippedSpanRequest, span: UpscaleSpan, directory: string): Promise<{ inputArgs: string[]; graph: string }> {
  const { inputArgs, graphRequest, preparedInputs } = await prepareSpanInputs(clipped, directory, [])
  const filter = buildVideoOnlyFilterGraph(graphRequest, preparedInputs, span.start)
  return { inputArgs, graph: `${filter.graph};[${filter.videoLabel}]tpad=stop_mode=clone:stop=${span.frameCount}[upscaleinput]` }
}

async function buildAiSpanDecoderArgs(
  clipped: ClippedSpanRequest,
  span: UpscaleSpan,
  directory: string,
  tempPaths: string[],
  inlineOnly = false
): Promise<string[] | null> {
  const { inputArgs, graph } = await aiSpanGraph(clipped, span, directory)
  if (inlineOnly && Buffer.byteLength(graph, 'utf8') >= MAX_INLINE_GRAPH_BYTES) return null
  const rawArgs = [
    ...inputArgs, '-filter_complex_threads', '4', '-filter_complex', graph,
    '-map', '[upscaleinput]', '-an', '-frames:v', String(span.frameCount), '-fps_mode', 'passthrough',
    '-pix_fmt', 'rgb24', '-threads', '2', '-f', 'rawvideo', 'pipe:1'
  ]
  if (inlineOnly) return rawArgs
  const args = await prepareFfmpegArguments(rawArgs, directory)
  trackFilterScripts(args, tempPaths)
  return args
}

async function extractFullAudio(
  request: ExportRequest,
  directory: string,
  audioPath: string,
  duration: number,
  jobId: string,
  tempPaths: string[]
): Promise<void> {
  checkCancelled(jobId)
  const audioOverlays = request.overlays.filter((o) => o.type === 'audio' || (o.type === 'video' && o.audioEnabled))
  const inputArgs = ['-hide_banner', '-y']
  const graphRequest = prepareTimelineInputs({ ...request, overlays: audioOverlays }, inputArgs)
  const preparedInputs: PreparedInput[] = []
  for (const [offset, overlay] of audioOverlays.entries()) {
    inputArgs.push(...await overlayInputArgs(overlay, directory))
    preparedInputs.push({ overlay, index: offset + graphRequest.sources.length })
  }
  const filter = buildHybridAudioOnlyFilterGraph(graphRequest, preparedInputs)
  const args = await prepareFfmpegArguments([
    ...inputArgs, '-filter_complex_threads', '4', '-filter_complex', filter.graph,
    '-map', `[${filter.audioLabel}]`, '-t', sec(duration), '-vn', '-c:a', 'aac', '-b:a', '256k',
    '-progress', 'pipe:1', '-nostats', audioPath
  ], directory)
  trackFilterScripts(args, tempPaths)
  checkCancelled(jobId)
  await jobs.run(ffmpegPath(), args, 'export', duration, jobId, '', { phase: 'finalizing', announce: false, suppressTerminal: true })
}

function localizedCutFrames(cutFrames: readonly number[], span: UpscaleSpan): number[] {
  return cutFrames.filter((frame) => frame > span.startFrame && frame < span.endFrame).map((frame) => frame - span.startFrame)
}

async function buildPrivilegedSpanEntries(
  request: ExportRequest,
  spans: readonly UpscaleSpan[],
  context: UpscaleSpansContext,
  cutFrames: readonly number[],
  renderNode: string,
  vaapiExecutable: string,
  bitrateTarget: number,
  directory: string,
  tempPaths: string[]
): Promise<PrivilegedSpanEntry[] | null> {
  const normalExecutable = ffmpegPath()
  const entries: PrivilegedSpanEntry[] = []
  for (const span of spans) {
    const clipped = clipRequestToSpan(request, span)
    if (span.kind === 'vaapi') {
      const { inputArgs, graph: padded } = await vaapiSpanGraph(clipped, span, directory)
      if (Buffer.byteLength(padded, 'utf8') >= MAX_INLINE_GRAPH_BYTES) return null
      entries.push({ kind: 'vaapi', command: [
        vaapiExecutable, '-hide_banner', '-loglevel', 'error', '-filter_threads', '4', '-threads', '4',
        '-init_hw_device', `vaapi=enc:${renderNode}`, '-filter_hw_device', 'enc',
        ...inputArgs, '-filter_complex_threads', '4', '-filter_complex', padded,
        '-map', '[vapad]', '-an', '-r:v', String(request.canvas.fps), '-fps_mode:v', 'cfr',
        '-frames:v', String(span.frameCount), ...vaapiCodecOutput('av1_vaapi', bitrateTarget), ...SDR_BT709_COLOR_TAGS, '-f', 'obu', 'pipe:1'
      ] })
    } else {
      const decoderArgs = await buildAiSpanDecoderArgs(clipped, span, directory, tempPaths, true)
      if (!decoderArgs) return null
      const mode = span.spatialFrameRanges?.length ? context.plan.mode : undefined
      const spanCuts = localizedCutFrames(cutFrames, span)
      const worker = upscaleWorkerCommand(context.pack, request.canvas, request.canvas, span.duration, false, mode, directory, undefined, undefined, {
        sourceFrames: span.frameCount, outputFrames: span.frameCount,
        spatialFrameRanges: span.spatialFrameRanges, interpolationFrameRanges: span.interpolationFrameRanges,
        ...(spanCuts.length ? { cutFrames: spanCuts } : {})
      })
      const encoder = [
        vaapiExecutable, '-hide_banner', '-loglevel', 'error', '-filter_threads', '4', '-threads', '4',
        '-vaapi_device', renderNode, '-f', 'rawvideo', '-pixel_format', 'rgb24',
        '-video_size', `${request.canvas.width}x${request.canvas.height}`, '-framerate', String(request.canvas.fps),
        '-i', 'pipe:0', '-an', '-vf', SDR_RGB_TO_NV12_FILTER,
        ...vaapiCodecOutput('av1_vaapi', bitrateTarget), ...SDR_BT709_COLOR_TAGS, '-frames:v', String(span.frameCount), '-f', 'obu', 'pipe:1'
      ]
      entries.push({ kind: 'ai', decoder: [normalExecutable, ...decoderArgs], worker: [worker.executable, ...worker.args], encoder })
    }
  }
  return entries
}

async function runUnprivilegedAv1Spans(
  request: ExportRequest,
  spans: readonly UpscaleSpan[],
  context: UpscaleSpansContext,
  cutFrames: readonly number[],
  encoder: ExportEncoder,
  bitrateTarget: number,
  videoPath: string,
  directory: string,
  duration: number,
  jobId: string,
  cancelFile: string,
  tempPaths: string[],
  tracker: UpscaleProgressTracker,
  markStarted: () => void
): Promise<boolean> {
  if (!encoder.devicePath) return false
  if (!(await probeVaapiSurfaceDecode(encoder.executable, encoder.devicePath, usedSourceMetadata(request)))) return false
  const parts: string[] = []
  const specialized = {
    ...withExportBitrate(encoder, bitrateTarget),
    rawVideoFilter: SDR_RGB_TO_NV12_FILTER,
    output: [...withExportBitrate(encoder, bitrateTarget).output, ...SDR_BT709_COLOR_TAGS]
  }
  const onCancel = (): Promise<void> => writeFile(cancelFile, '', { flag: 'wx', mode: 0o600 }).catch(() => undefined)
  for (const [index, span] of spans.entries()) {
    checkCancelled(jobId)
    const partName = `span-${index}.mp4`
    const part = join(directory, partName)
    parts.push(partName)
    tempPaths.push(part)
    const clipped = clipRequestToSpan(request, span)
    if (span.kind === 'vaapi') {
      const { inputArgs, graph: padded } = await vaapiSpanGraph(clipped, span, directory)
      const args = await prepareFfmpegArguments([
        ...specialized.input, ...inputArgs, '-filter_complex_threads', '4', '-filter_complex', padded,
        '-map', '[vapad]', '-an', '-r:v', String(request.canvas.fps), '-fps_mode:v', 'cfr',
        '-frames:v', String(span.frameCount), ...specialized.output, '-progress', 'pipe:1', '-nostats', part
      ], directory)
      trackFilterScripts(args, tempPaths)
      checkCancelled(jobId)
      markStarted()
      await jobs.run(specialized.executable, args, 'export', span.duration, jobId, '', {
        phase: 'upscaling', hardwareLabel: specialized.hardwareLabel, announce: index === 0, suppressTerminal: true,
        mapProgress: (fraction) => tracker.update(span.startFrame + fraction * span.frameCount)
      })
    } else {
      const decoderArgs = await buildAiSpanDecoderArgs(clipped, span, directory, tempPaths, false)
      if (!decoderArgs) return false
      const mode = span.spatialFrameRanges?.length ? context.plan.mode : undefined
      const spanCuts = localizedCutFrames(cutFrames, span)
      const worker = upscaleWorkerCommand(context.pack, request.canvas, request.canvas, span.duration, false, mode, directory, undefined, undefined, {
        sourceFrames: span.frameCount, outputFrames: span.frameCount,
        spatialFrameRanges: span.spatialFrameRanges, interpolationFrameRanges: span.interpolationFrameRanges,
        ...(spanCuts.length ? { cutFrames: spanCuts } : {})
      })
      const writer = rawVideoEncoderCommand(specialized, request.canvas.width, request.canvas.height, request.canvas.fps, span.duration, part, span.frameCount)
      checkCancelled(jobId)
      markStarted()
      await runFacePipeline([{ executable: ffmpegPath(), args: decoderArgs }, worker, writer], jobId, span.duration, {
        label: 'Upscaling video', phase: 'upscaling', onCancel,
        progressTracker: tracker, progressStartFrame: span.startFrame, progressFrameCount: span.frameCount,
        suppressFinalizing: true, suppressTerminal: true
      })
    }
  }
  checkCancelled(jobId)
  const concatFile = join(directory, 'spans.concat')
  tempPaths.push(concatFile)
  await writeFile(concatFile, parts.map((name) => `file '${name}'`).join('\n') + '\n', { mode: 0o600 })
  checkCancelled(jobId)
  await jobs.run(ffmpegPath(),
    ['-hide_banner', '-y', '-f', 'concat', '-i', concatFile, '-c', 'copy', '-an', '-progress', 'pipe:1', '-nostats', videoPath],
    'export', duration, jobId, '', { phase: 'finalizing', announce: false, suppressTerminal: true })
  return true
}

/** Runs mixed VAAPI + AI span-splitting when eligible, returning an explicit outcome for fallback routing. */
export async function tryEncodeWithUpscaleSpans(
  request: ExportRequest,
  directory: string,
  output: string,
  duration: number,
  jobId: string,
  context: UpscaleSpansContext,
  restrictedNode: string | undefined
): Promise<UpscaleSpansResult> {
  // v0.4.2 workers reject --source-frames/--output-frames/--cut-frames; route older packs to the single pass.
  if (!context.pack.nativeResolution || process.env.otc_CPU_ONLY === '1') return { status: 'ineligible' }
  const spans = planUpscaleSpans(request, context.plan, duration)
  if (!spans) return { status: 'ineligible' }
  const cutFrames = timelineCutFrames(request, duration, request.canvas.fps)
  const video = join(directory, 'upscale-video.mp4')
  const audio = join(directory, 'audio.m4a')
  const cancelFile = join(directory, 'upscale.cancel')
  const tempPaths = [video, audio, cancelFile]
  const bitrateTarget = exportBitrateTarget(request, context.plan.canvas, context.plan.spatial || context.plan.interpolate)
  const totalFrames = upscaleSourceFrame(duration, request.canvas.fps)
  const tracker = new UpscaleProgressTracker(buildSpanProgressSegments(spans))
  const writeCancel = (): Promise<void> => writeFile(cancelFile, '', { flag: 'wx', mode: 0o600 }).catch(() => undefined)
  let started = false
  let videoDone = false
  jobs.registerCancelLatch(jobId, () => { void writeCancel() })
  try {
    await rm(cancelFile, { force: true })
    // Prefer an accessible unprivileged discrete AV1 encoder before prompting pkexec.
    const dgpuAv1 = (await exportEncoders()).find((e) => e.devicePath && e.hardwareLabel === 'dGPU' && e.codec === 'av1_vaapi')
    if (dgpuAv1) {
      videoDone = await runUnprivilegedAv1Spans(
        request, spans, context, cutFrames, dgpuAv1, bitrateTarget, video, directory, duration,
        jobId, cancelFile, tempPaths, tracker, () => { started = true }
      )
    } else if (restrictedNode && (await hardwareLabelForRenderNode(restrictedNode)) === 'dGPU') {
      const vaapiExecutable = await vaapiFfmpegPath()
      const entries = await buildPrivilegedSpanEntries(
        request, spans, context, cutFrames, restrictedNode, vaapiExecutable, bitrateTarget, directory, tempPaths
      )
      if (!entries) return { status: 'ineligible' }
      let command
      try { command = privilegedSpanObuCommand(restrictedNode, vaapiExecutable, entries, cancelFile) }
      catch { return { status: 'ineligible' } }
      checkCancelled(jobId)
      started = true
      await runFacePipeline([command, obuVideoRemuxCommand(request.canvas.fps, video, ffmpegPath())], jobId, duration, {
        label: 'Upscaling video', phase: 'upscaling', onCancel: writeCancel,
        progressTracker: tracker, progressStartFrame: 0, progressFrameCount: totalFrames,
        ignoreWorkerProgress: true, suppressFinalizing: true, suppressTerminal: true,
        authorizationMessage: 'GPU authorization unavailable; trying available hardware…'
      })
      videoDone = true
    }
    if (!videoDone) return { status: 'ineligible' }
    await extractFullAudio(request, directory, audio, duration, jobId, tempPaths)
    checkCancelled(jobId)
    await jobs.run(ffmpegPath(), muxVideoAudioArgs(video, audio, output), 'export', duration, jobId, '', {
      phase: 'finalizing', announce: false, stallLimitMs: await muxStallLimitMs([video, audio])
    })
    return { status: 'completed' }
  } catch (error) {
    if (isCancellation(error)) throw error
    if (error instanceof FaceAuthorizationError) return { status: 'authorization_failed', error }
    const wrapped = error instanceof Error ? error : new Error(String(error))
    return started || videoDone ? { status: 'failed', error: wrapped } : { status: 'ineligible' }
  } finally {
    // Detach only the span marker callback; exporter.ts owns the job cancel latch across fallbacks.
    jobs.registerCancelLatch(jobId)
    await Promise.all(tempPaths.map((path) => rm(path, { force: true }).catch(() => undefined)))
  }
}
