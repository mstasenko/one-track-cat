import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { effectFrames } from '../frame-grid'
import type { ExportRequest, FaceBlurEffect, HardwareLabel } from '../types'
import { ffmpegPath } from './binaries'
import { exportBitrateTarget, muxVideoAudioArgs, withExportBitrate } from './export-bitrate'
import {
  exportEncoders, hardwareLabelForRenderNode, SDR_BT709_COLOR_TAGS, SDR_RGB_TO_BT709_SCALE, SDR_RGB_TO_NV12_FILTER, softwareEncoder,
  type ExportEncoder
} from './export-encoder'
import { requireFacePack } from './face-pack'
import { ensureFaceModels } from './face-models'
import { FaceAuthorizationError, runFacePipeline, type FaceCommand, type FacePipelineCommands, type FacePipelineOptions } from './face-process'
import { prepareFaceDetectionCache, type FaceDetectionCacheSession } from './face-detection-cache'
import { buildFaceWorkerCommand, nativeFaceWorkerCommand } from './face-worker'
import { restrictedIntelRenderNode } from './intel-device'
import { nutVideoRemuxCommand, privilegedFacePipelineCommand, privilegedVideoEncoderCommand, vaapiFfmpegPath } from './privileged-export'
import { jobs } from './jobs'
import { prepareFfmpegArguments } from './ffmpeg-arguments'

// Effect times on the worker's own clock in whole frames: its stream starts at frameOffset (a range preview's first
// frame), and its test start <= n / fps < end maps frame / fps back to exactly that frame, so a range masks the frames an
// export masks and the detection cache records. The worker rejects a row without a frame or one that starts before the
// previous row ends, so a row starts at the previous end: the earlier effect keeps a shared frame, as the worker would.
export function faceEffectRows(effects: FaceBlurEffect[], fps: number, frameOffset = 0): string {
  const styles = { pixelate: 0, blur: 1, mask: 2 }
  let previousEnd = frameOffset
  return effects.flatMap((effect) => {
    const [first, end] = effectFrames(effect, fps)
    const from = Math.max(first, previousEnd)
    if (end <= from) return []
    previousEnd = end
    return [[
      (from - frameOffset) / fps, (end - frameOffset) / fps, effect.sensitivity,
      effect.detail === 'small' ? 1 : 0, effect.holdSeconds, effect.strength, styles[effect.style]
    ].join('\t')]
  }).join('\n') + '\n'
}

export interface FaceDetectionContext {
  sourceRequest: ExportRequest
  frameOffset: number
  preparationStart?: number
}

function appendWorkerArgs(command: FaceCommand, args: string[]): FaceCommand {
  return args.length ? { ...command, args: [...command.args, ...args] } : command
}

const faceEncodingLabel = (hardware: HardwareLabel | undefined): string =>
  hardware ? `Encoding video using ${hardware}` : 'Encoding video'
const authorizationRetryMessage = 'GPU authorization unavailable or declined; using CPU…'

function pipelineOptions(
  session: FaceDetectionCacheSession,
  options: FacePipelineOptions
): FacePipelineOptions {
  return { ...options, onWorkerStderr: session.onWorkerStderr }
}

export function decoderCommand(
  inputArgs: string[],
  filter: { graph: string; videoLabel: string; audioLabel: string },
  duration: number,
  audio: string,
  frames?: number
): FaceCommand {
  return { executable: ffmpegPath(), args: [
    ...inputArgs, '-y', '-filter_complex_threads', '4', '-filter_complex', filter.graph,
    // The AI worker owns the frame clock; resync can discard a padded zoom frame.
    '-map', `[${filter.videoLabel}]`, ...(frames === undefined ? ['-t', String(duration)] : ['-frames:v', String(frames), '-fps_mode', 'passthrough']),
    '-an', '-pix_fmt', 'rgb24', '-threads', '2', '-f', 'rawvideo', 'pipe:1',
    '-map', `[${filter.audioLabel}]`, '-t', String(duration), '-vn', '-c:a', 'aac', '-b:a', '256k', audio
  ] }
}

export function rawVideoEncoderCommand(
  encoder: ExportEncoder,
  width: number,
  height: number,
  fps: number,
  duration: number,
  video: string,
  frames?: number
): FaceCommand {
  return {
    executable: encoder.executable,
    args: [
      ...encoder.input, '-hide_banner', '-y', '-filter_threads', '4', '-f', 'rawvideo', '-pixel_format', 'rgb24', '-video_size', `${width}x${height}`,
      '-framerate', String(fps), '-i', 'pipe:0', '-an',
      ...(frames === undefined ? ['-t', String(duration)] : ['-frames:v', String(frames)]),
      ...(encoder.rawVideoFilter ? ['-vf', encoder.rawVideoFilter] : []), ...encoder.output,
      '-progress', 'pipe:1', '-nostats', video
    ],
    ...(encoder.rawVideoFilter ? { gpuWorker: true } : {})
  }
}

function pipelineCommands(
  request: ExportRequest,
  inputArgs: string[],
  filter: { graph: string; videoLabel: string; audioLabel: string },
  duration: number,
  audio: string,
  video: string,
  worker: FaceCommand,
  encoder: ExportEncoder
): FacePipelineCommands {
  const { width, height, fps } = request.canvas
  return [
    decoderCommand(inputArgs, filter, duration, audio),
    worker,
    rawVideoEncoderCommand(encoder, width, height, fps, duration, video)
  ]
}

function privilegedPipelineCommands(
  request: ExportRequest,
  inputArgs: string[],
  filter: { graph: string; videoLabel: string; audioLabel: string },
  duration: number,
  audio: string,
  video: string,
  worker: FaceCommand,
  renderNode: string,
  hardwareExecutable: string,
  bitrateTarget: number
): FacePipelineCommands {
  const { width, height, fps } = request.canvas
  const encoder = privilegedVideoEncoderCommand(
    { width, height, fps }, duration, renderNode, hardwareExecutable, 'rgb24', undefined, bitrateTarget
  )
  if (worker.elevated && encoder.elevated) {
    return [
      decoderCommand(inputArgs, filter, duration, audio),
      privilegedFacePipelineCommand(worker, encoder),
      nutVideoRemuxCommand(video)
    ]
  }
  return [
    decoderCommand(inputArgs, filter, duration, audio),
    worker,
    encoder,
    nutVideoRemuxCommand(video)
  ]
}

function isCancellation(error: unknown): boolean {
  return error instanceof Error && error.message === 'Job cancelled'
}

// Raw RGB from the face or upscale worker into any encoder gets the BT.709 limited-range conversion and tags of the
// privileged route, so a project exports in the same colours with and without face blur or smoothing, on restricted and
// open render nodes and on x264. The software writer takes the scale in its output arguments: rawVideoFilter marks a
// hardware encoder.
export function rawRgbVideoEncoder(encoder: ExportEncoder): ExportEncoder {
  return encoder.rawVideoFilter
    ? { ...encoder, rawVideoFilter: SDR_RGB_TO_NV12_FILTER, output: [...encoder.output, ...SDR_BT709_COLOR_TAGS] }
    : { ...encoder, output: ['-vf', SDR_RGB_TO_BT709_SCALE, ...encoder.output, ...SDR_BT709_COLOR_TAGS] }
}

function isHardwareEncoder(encoder: ExportEncoder): boolean {
  return encoder.rawVideoFilter !== undefined
}

export async function encodeWithFaces(
  request: ExportRequest,
  inputArgs: string[],
  filter: { graph: string; videoLabel: string; audioLabel: string },
  directory: string,
  output: string,
  duration: number,
  jobId: string,
  context?: FaceDetectionContext
): Promise<void> {
  const pack = await requireFacePack()
  await ensureFaceModels(pack, jobId)
  const cacheRequest = context?.sourceRequest ?? request
  const frameOffset = context?.frameOffset ?? 0
  let cache = await prepareFaceDetectionCache(cacheRequest, frameOffset)
  const effects = join(directory, 'faces.tsv')
  const video = join(directory, 'masked.mp4')
  const audio = join(directory, 'audio.m4a')
  try {
    await writeFile(effects, faceEffectRows(request.faceBlurs ?? [], request.canvas.fps, frameOffset))
    // Composite once, detect every final frame, then encode once. Audio is muxed back without re-encoding.
    // Face encoding reuses ordinary-export encoder settings so quality and thread bounds stay aligned.
    const preparationEnd = context && Number.isFinite(request.canvas.fps) && request.canvas.fps > 0
      ? context.frameOffset / request.canvas.fps
      : undefined
    const preparationProgress = context && preparationEnd !== undefined && preparationEnd > 0
      ? { preparationStart: context.preparationStart ?? 0, preparationEnd }
      : {}
    const workerForAttempt = async (forceCpu: boolean): Promise<FaceCommand> => {
      const worker = forceCpu || cache.hasCompleteDetections === true
        ? nativeFaceWorkerCommand(pack, request.canvas, effects, 'CPU')
        : await buildFaceWorkerCommand(pack, request.canvas, effects)
      return appendWorkerArgs(worker, cache.workerArgs)
    }
    const refreshCacheForRetry = async (): Promise<void> => {
      // A failed encoder does not invalidate completed detection rows. Freeze
      // them as the next attempt's input; this function retains cleanup ownership.
      await cache.commit('retry')
      await cache.cleanup()
      cache = await prepareFaceDetectionCache(cacheRequest, frameOffset)
    }
    const bitrateTarget = exportBitrateTarget(request)
    const runAttempt = async (candidate: ExportEncoder, forceCpu: boolean, message?: string): Promise<void> => {
      const encoder = rawRgbVideoEncoder(withExportBitrate(candidate, bitrateTarget))
      const worker = await workerForAttempt(forceCpu)
      await rm(video, { force: true })
      const commands = pipelineCommands(request, inputArgs, filter, duration, audio, video, worker, encoder)
      commands[0].args = await prepareFfmpegArguments(commands[0].args, directory)
      await runFacePipeline(
        commands,
        jobId, duration, pipelineOptions(cache, {
          label: faceEncodingLabel(encoder.hardwareLabel), phase: 'encoding',
          authorizationMessage: authorizationRetryMessage,
          ...(message ? { message } : {}),
          ...(forceCpu ? { hardwareLabel: 'CPU' as const } : {}),
          encodingHardwareLabel: encoder.hardwareLabel, ...preparationProgress
        })
      )
    }
    let fallbackMessage = ''
    let forceCpuWorker = false
    let restrictedAttemptStarted = false
    const prepareFallback = async (error: unknown): Promise<boolean> => {
      if (isCancellation(error)) throw error
      const denied = error instanceof FaceAuthorizationError
      fallbackMessage = denied ? authorizationRetryMessage : 'GPU video encoding unavailable; using CPU…'
      await refreshCacheForRetry()
      return denied
    }
    let encoded = false
    const restrictedNode = await restrictedIntelRenderNode()
    if (restrictedNode) {
      try {
        const executable = await vaapiFfmpegPath()
        const worker = await workerForAttempt(false)
        const hardware = await hardwareLabelForRenderNode(restrictedNode)
        await rm(video, { force: true })
        restrictedAttemptStarted = true
        const commands = privilegedPipelineCommands(
          request, inputArgs, filter, duration, audio, video, worker, restrictedNode, executable, bitrateTarget
        )
        commands[0].args = await prepareFfmpegArguments(commands[0].args, directory)
        await runFacePipeline(
          commands,
          jobId, duration, pipelineOptions(cache, {
            label: faceEncodingLabel(hardware), phase: 'encoding',
            authorizationMessage: authorizationRetryMessage,
            encodingHardwareLabel: hardware, ...preparationProgress
          })
        )
        encoded = true
      } catch (error) {
        forceCpuWorker = await prepareFallback(error) || restrictedAttemptStarted
      }
    }
    if (!encoded) {
      const candidates = restrictedNode ? [] : await exportEncoders()
      for (const encoder of candidates.filter(isHardwareEncoder)) {
        try {
          await runAttempt(encoder, forceCpuWorker)
          encoded = true
          fallbackMessage = ''
          break
        } catch (error) {
          forceCpuWorker = await prepareFallback(error) || forceCpuWorker
        }
      }
      if (!encoded) {
        const cpu = candidates.find((encoder) => !isHardwareEncoder(encoder)) ?? softwareEncoder()
        try {
          await runAttempt(cpu, forceCpuWorker, fallbackMessage || undefined)
        } catch (error) {
          // CPU encoding can still have a GPU detector. Retry that detector
          // once on CPU after authorization denial, not after user cancellation.
          if (!(error instanceof FaceAuthorizationError) || forceCpuWorker) throw error
          await prepareFallback(error)
          await runAttempt(cpu, true, fallbackMessage)
        }
      }
    }
    await jobs.run(
      ffmpegPath(), muxVideoAudioArgs(video, audio, output),
      'export', duration, jobId, fallbackMessage, { phase: 'finalizing', announce: false }
    )
    await cache.commit()
  } finally {
    try {
      await cache.cleanup()
    } finally {
      await Promise.all([effects, video, audio].map((path) => rm(path, { force: true }).catch(() => undefined)))
    }
  }
}
