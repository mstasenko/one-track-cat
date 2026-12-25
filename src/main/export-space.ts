import { stat as statPath, statfs } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { ExportRequest } from '../types'
import { timelineDuration } from '../segment-time'
import {
  flashSpatialSupportMessage, flashWorkingGeometry, isFlashSpatialSupported,
  upscalePlan, upscaleSourceFrame
} from '../upscale'
import { nativeResolutionPackUpdateMessage } from './upscale-pack'
import { youtubeH264BitrateBps } from './export-bitrate'

export interface FlashScratchOptions {
  nativeResolution?: boolean
}

/** `duration` is the rendered length: a preview range needs space for the range, not for the whole timeline. */
export function estimatedExportBytes(request: ExportRequest, duration = timelineDuration(request.segments)): number {
  const canvasBps = youtubeH264BitrateBps(request.canvas)
  const conservativeBitsPerSecond = request.upscale ? Math.max(100_000_000, canvasBps) : Math.max(50_000_000, canvasBps)
  const fixedReserve = 256 * 1024 ** 2
  return Math.ceil(fixedReserve + duration * conservativeBitsPerSecond / 8 * 1.5)
}

export async function ensureDiskSpace(request: ExportRequest, duration?: number): Promise<void> {
  const available = await statfs(dirname(request.outputPath))
  const free = available.bavail * available.bsize
  const estimated = estimatedExportBytes(request, duration)
  if (free < estimated) {
    throw new Error(`Not enough free disk space. Approximately ${Math.ceil(estimated / 1024 / 1024)} MB is required.`)
  }
}

/** Mirror FlashHistoryOwner's S-dependent K/V capacity and free-space reserve.
 * Histories are reused between ranges; only ranges longer than one 13-frame
 * model call allocate them. RIFE-only exports need no Flash scratch space.
 */
export function estimatedFlashScratchBytes(request: ExportRequest, options: FlashScratchOptions = {}): number {
  if (!request.upscale) return 0
  const plan = upscalePlan(request.canvas, request.upscale.mode, request.focusZooms, request, request.upscale.scope)
  if (!plan.spatial) return 0
  if (!isFlashSpatialSupported(plan)) throw new Error(flashSpatialSupportMessage)
  if (plan.clipResolutionFlash && options.nativeResolution === false) {
    throw new Error(nativeResolutionPackUpdateMessage)
  }
  const geometry = flashWorkingGeometry(plan.canvas.width, plan.canvas.height)
  if (!geometry) throw new Error(flashSpatialSupportMessage)
  const duration = timelineDuration(request.segments)
  const fps = request.canvas.fps
  const ranges = plan.spatialRanges ?? [[0, duration]]
  let maxPriorCalls = 0
  for (const [start, end] of ranges) {
    // FlashVSR+ upscales every source frame of the range.
    const frames = upscaleSourceFrame(Math.min(end, duration), fps) - upscaleSourceFrame(Math.min(start, duration), fps)
    if (frames <= 13) continue
    const effective = Math.floor((frames - 1 + 3) / 4) * 4 + 1
    const requestedLatents = (effective - 1) / 4 + 1
    const calls = Math.ceil(requestedLatents / 4)
    maxPriorCalls = Math.max(maxPriorCalls, calls - 1)
  }
  if (maxPriorCalls === 0) return 0
  const maxGroups = 2 * maxPriorCalls
  // 30 layers: Turbo retains min(3, maxGroups) in 5 layers and 1 in the other 25;
  // Base retains min(3, maxGroups) in all layers. Each group has S windows of BF16 K/V.
  const globalGroups = Math.min(3, maxGroups)
  const groups = plan.mode === 'base' ? 30 * globalGroups : 5 * globalGroups + 25
  return groups * geometry.spatialWindows * 128 * 1536 * 2 * 2 + 16 * 1024 ** 3
}

export async function ensureFaceExportDiskSpace(
  request: ExportRequest,
  temporaryDirectory: string,
  options: FlashScratchOptions & { duration?: number } = {}
): Promise<void> {
  const estimated = estimatedExportBytes(request, options.duration)
  const [outputFilesystem, temporaryFilesystem, outputPath, temporaryPath] = await Promise.all([
    statfs(dirname(request.outputPath)),
    statfs(temporaryDirectory),
    statPath(dirname(request.outputPath)),
    statPath(temporaryDirectory)
  ])
  const scratch = estimatedFlashScratchBytes(request, options)
  const outputFree = outputFilesystem.bavail * outputFilesystem.bsize
  const temporaryFree = temporaryFilesystem.bavail * temporaryFilesystem.bsize
  const requiredTemporary = estimated + scratch
  const requiredOutput = outputPath.dev === temporaryPath.dev ? estimated * 2 + scratch : estimated
  if (outputFree < requiredOutput || temporaryFree < requiredTemporary) {
    if (scratch > 0) {
      const outputTooSmall = outputFree < requiredOutput
      const directory = outputTooSmall ? dirname(request.outputPath) : temporaryDirectory
      const required = outputTooSmall ? requiredOutput : requiredTemporary
      const free = outputTooSmall ? outputFree : temporaryFree
      throw new Error(`Not enough free disk space for Upscale in ${directory}. Approximately ${(required / 1024 ** 3).toFixed(1)} GB is required, with ${(free / 1024 ** 3).toFixed(1)} GB available. Free space or export to another drive.`)
    }
    const required = Math.max(requiredOutput, estimated)
    throw new Error(`Not enough free disk space for GPU/face processing. Approximately ${Math.ceil(required / 1024 / 1024)} MB is required.`)
  }
}
