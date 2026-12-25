import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  timelineCutFrames, upscaleSourceFrame, flashSpatialSupportMessage, isFlashSpatialSupported,
  isRifeGeometrySupported, rifeGeometrySupportMessage, type UpscalePlan
} from '../upscale'
import type { ExportRequest, ProjectCanvas } from '../types'
import { upscalePlan } from '../upscale'
import type { UpscalePack } from './upscale-pack'
import { ffmpegPath } from './binaries'
import { exportBitrateTarget, muxStallLimitMs, muxVideoAudioArgs, withExportBitrate } from './export-bitrate'
import { exportEncoders, softwareEncoder, type ExportEncoder } from './export-encoder'
import { prepareFaceDetectionCache, type FaceDetectionCacheSession } from './face-detection-cache'
import { decoderCommand, faceEffectRows, rawRgbVideoEncoder, rawVideoEncoderCommand } from './face-export'
import { prepareFfmpegArguments } from './ffmpeg-arguments'
import { requireFacePack } from './face-pack'
import { ensureFaceModels } from './face-models'
import { FaceAuthorizationError, runFacePipeline, type FaceCommand, type FacePipelineCommands } from './face-process'
import { nativeFaceWorkerCommand } from './face-worker'
import { restrictedIntelRenderNode } from './intel-device'
import { jobs } from './jobs'
import { nutVideoRemuxCommand, privilegedFacePipelineCommand, privilegedVideoEncoderCommand, vaapiFfmpegPath } from './privileged-export'
import { upscaleWorkerCommand } from './upscale-command'
import { buildWorkerProgressSegments, UpscaleProgressTracker } from './upscale-progress'
import { tryEncodeWithUpscaleSpans } from './upscale-spans'

export { upscaleWorkerCommand } from './upscale-command'

async function removeScratchFile(path: string): Promise<void> {
  await rm(path, { force: true }).catch(() => undefined)
}

/** Keep the canvas's aspect ratio, including portrait Shorts, without stretching or downscaling. */
export function upscaleExportCanvas(canvas: ProjectCanvas): ProjectCanvas {
  return upscalePlan(canvas).canvas
}

/** Resolved once by the whole-export preflight and reused by every AI worker attempt. */
export interface UpscaleExportContext {
  plan: UpscalePlan
  pack: UpscalePack
}

async function resolveSpanAttempt(
  request: ExportRequest,
  directory: string,
  output: string,
  duration: number,
  jobId: string,
  resolvedContext: UpscaleExportContext,
  restricted: string | undefined
): Promise<{ done: boolean; restricted: string | undefined; fallbackMessage: string }> {
  const spanResult = await tryEncodeWithUpscaleSpans(request, directory, output, duration, jobId, resolvedContext, restricted)
  if (spanResult.status === 'completed') return { done: true, restricted, fallbackMessage: '' }
  if (spanResult.status === 'failed') throw spanResult.error
  if (spanResult.status === 'authorization_failed') {
    if (resolvedContext.plan.spatial) {
      throw new Error('FlashVSR+ enhancement requires GPU access; authorization was unavailable')
    }
    return { done: false, restricted: undefined, fallbackMessage: 'GPU authorization unavailable; trying available hardware…' }
  }
  return { done: false, restricted, fallbackMessage: '' }
}

/** Rejects a plan this host or geometry cannot run before any worker starts. */
function assertUpscaleSupported(plan: UpscalePlan, cpuOnly: boolean): void {
  if (!isFlashSpatialSupported(plan)) throw new Error(flashSpatialSupportMessage)
  if (plan.interpolate && !isRifeGeometrySupported(plan.canvas.width, plan.canvas.height)) {
    throw new Error(rifeGeometrySupportMessage)
  }
  if (plan.spatial && cpuOnly) throw new Error('FlashVSR+ enhancement requires an Intel discrete GPU')
}

/** The optional worker streams a few frames at a time; no decoded-frame or AI preview cache. */
export async function encodeWithUpscale(
  request: ExportRequest,
  inputArgs: string[],
  filter: { graph: string; videoLabel: string; audioLabel: string },
  directory: string,
  output: string,
  duration: number,
  jobId: string,
  resolvedContext: UpscaleExportContext
): Promise<void> {
  const { plan, pack } = resolvedContext
  const cpuOnly = process.env.otc_CPU_ONLY === '1'
  assertUpscaleSupported(plan, cpuOnly)
  const facePack = request.faceBlurs?.length ? await requireFacePack() : undefined
  if (facePack) await ensureFaceModels(facePack, jobId)
  const canvas = plan.canvas
  const effects = join(directory, 'faces.tsv')
  const audio = join(directory, 'audio.m4a')
  // The existing private job directory is on the destination disk. Keeping
  // this intermediate there also prevents separate jobs sharing a filename.
  const video = join(directory, 'upscale-video.mp4')
  const cancelFile = join(directory, 'upscale.cancel')
  // Audio/container duration can outlast the video track by several frames.
  // Match the worker's ceiling, holding the last frame only as far as the
  // explicit decoder frame limit; padding never extends the selected duration.
  const frameCount = upscaleSourceFrame(duration, request.canvas.fps)
  // Match the worker's output ceiling; a duration limit can round away its last frame.
  const outputFrames = upscaleSourceFrame(duration, canvas.fps)
  let cache: FaceDetectionCacheSession | undefined
  try {
    const decoder = decoderCommand(inputArgs, {
      ...filter,
      graph: `${filter.graph};[${filter.videoLabel}]tpad=stop_mode=clone:stop=${frameCount}[upscaleinput]`,
      videoLabel: 'upscaleinput'
    }, duration, audio, frameCount)
    decoder.args = await prepareFfmpegArguments(decoder.args, directory)
    if (facePack) {
      cache = await prepareFaceDetectionCache(request, 0)
      await writeFile(effects, faceEffectRows(request.faceBlurs ?? [], request.canvas.fps))
    }
    const cutFrames = pack.nativeResolution ? timelineCutFrames(request, duration, request.canvas.fps) : []
    const workers = (cpu: boolean): { face?: FaceCommand; upscale: FaceCommand } => {
      const face = facePack
        ? nativeFaceWorkerCommand(facePack, request.canvas, effects, cpu || cache?.hasCompleteDetections ? 'CPU' : 'AUTO')
        : undefined
      if (face) face.args.push(...(cache?.workerArgs ?? []))
      const frameOptions = {
        ...(plan.spatialRanges ? { selectiveSpatial: true } : {}),
        ...(cutFrames.length ? { cutFrames } : {})
      }
      return {
        ...(face ? { face } : {}),
        upscale: upscaleWorkerCommand(
          pack, request.canvas, canvas, duration, cpu, plan.spatial ? plan.mode : undefined, directory, plan.spatialRanges, plan.interpolationRanges,
          Object.keys(frameOptions).length ? frameOptions : undefined
        )
      }
    }
    const sourceFrame = (time: number): number => upscaleSourceFrame(Math.min(time, duration), request.canvas.fps)
    const toFrameRanges = (ranges?: readonly [number, number][]): [number, number][] =>
      (ranges ?? []).map(([s, e]) => [sourceFrame(s), sourceFrame(e)])
    const run = async (commands: FacePipelineCommands, message = ''): Promise<void> => {
      await removeScratchFile(video)
      await rm(cancelFile, { force: true })
      const spatialFrameRanges = plan.spatial ? (plan.spatialRanges ? toFrameRanges(plan.spatialRanges) : [[0, frameCount] as [number, number]]) : []
      const interpFrameRanges = plan.interpolate ? toFrameRanges(plan.interpolationRanges) : []
      const tracker = new UpscaleProgressTracker(buildWorkerProgressSegments(frameCount, spatialFrameRanges, interpFrameRanges))
      await runFacePipeline(commands, jobId, duration, {
        label: 'Upscaling video', phase: 'upscaling', message,
        progressTracker: tracker, progressStartFrame: 0, progressFrameCount: frameCount,
        onCancel: () => writeFile(cancelFile, '', { flag: 'wx', mode: 0o600 }),
        authorizationMessage: 'GPU authorization unavailable; trying available hardware…',
        ...(cache ? { onWorkerStderr: cache.onWorkerStderr } : {})
      })
    }
    const prepareRetry = async (error: unknown): Promise<string> => {
      if (error instanceof Error && error.message === 'Job cancelled') throw error
      if (cache) {
        // Retain completed face detections even when the later AI/encoder stage fails.
        await cache.commit('retry').catch(() => undefined)
        await cache.cleanup().catch(() => undefined)
        cache = await prepareFaceDetectionCache(request, 0)
      }
      return error instanceof FaceAuthorizationError
        ? 'GPU authorization unavailable; trying available hardware…'
        : 'GPU enhancement or encoding unavailable; trying fallback…'
    }
    let encoded = false
    const bitrateTarget = exportBitrateTarget(request, canvas, plan.spatial || plan.interpolate)
    const initialRestricted = cpuOnly ? undefined : await restrictedIntelRenderNode()
    const spanAttempt = await resolveSpanAttempt(request, directory, output, duration, jobId, resolvedContext, initialRestricted)
    if (spanAttempt.done) return
    const restricted = spanAttempt.restricted
    let fallbackMessage = spanAttempt.fallbackMessage
    if (restricted) {
      try {
        const executable = await vaapiFfmpegPath()
        const { face, upscale } = workers(false)
        const privilegedEncoder = privilegedVideoEncoderCommand(
          canvas, duration, restricted, executable, 'rgb24', outputFrames, bitrateTarget
        )
        let combined = privilegedFacePipelineCommand(upscale, privilegedEncoder)
        if (face) combined = privilegedFacePipelineCommand(face, combined)
        // A single prompt covers all privileged workers. Only the normal user writes files.
        await run([decoder, combined, nutVideoRemuxCommand(video)])
        encoded = true
      } catch (error) {
        fallbackMessage = await prepareRetry(error)
        if (plan.spatial) {
          // An unprivileged retry cannot recover this GPU-only operation and
          // would replace the real failure with a permission/discovery error.
          throw error instanceof FaceAuthorizationError
            ? new Error('FlashVSR+ enhancement requires GPU access; authorization was unavailable')
            : error
        }
      }
    }
    if (!encoded) {
      const candidates = cpuOnly ? [softwareEncoder()] : await exportEncoders()
      for (const [index, encoder] of candidates.entries()) {
        // Replacing an encoder does not mean AI inference failed. Ordinary AUTO
        // workers cannot re-prompt; keep the final explicit CPU retry below.
        const cpu = cpuOnly
        try {
          await run(ordinaryCommands(encoder, cpu), cpu && fallbackMessage ? 'GPU processing unavailable; using CPU…' : fallbackMessage)
          encoded = true
          break
        } catch (error) {
          fallbackMessage = await prepareRetry(error)
          if (index === candidates.length - 1) {
            if (cpu || plan.spatial) throw error
            await run(ordinaryCommands(encoder, true), 'GPU processing unavailable; using CPU…')
            encoded = true
          }
        }
      }
    }
    if (!encoded) throw new Error('No video encoder is available')
    await jobs.run(
      ffmpegPath(), muxVideoAudioArgs(video, audio, output),
      'export', duration, jobId, '', { phase: 'finalizing', announce: false, stallLimitMs: await muxStallLimitMs([video, audio]) }
    )
    await cache?.commit()

    function ordinaryCommands(encoder: ExportEncoder, cpu: boolean): FacePipelineCommands {
      const { face, upscale } = workers(cpu)
      const writer = rawVideoEncoderCommand(
        rawRgbVideoEncoder(withExportBitrate(encoder, bitrateTarget)), canvas.width, canvas.height, canvas.fps, duration, video, outputFrames
      )
      return face ? [decoder, face, upscale, writer] : [decoder, upscale, writer]
    }
  } finally {
    if (cache) await cache.cleanup().catch(() => undefined)
    await Promise.all([video, audio, cancelFile, ...(facePack ? [effects] : [])].map(removeScratchFile))
  }
}
