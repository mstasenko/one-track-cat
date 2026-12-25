import { join } from 'node:path'
import type { ProjectCanvas, UpscaleMode } from '../types'
import { upscaleSourceFrame } from '../upscale'
import type { FaceCommand } from './face-process'
import type { UpscalePack } from './upscale-pack'

export interface UpscaleWorkerFrameOptions {
  sourceFrames?: number
  outputFrames?: number
  spatialFrameRanges?: readonly [number, number][]
  interpolationFrameRanges?: readonly [number, number][]
  cutFrames?: readonly number[]
  /** Guard against silently dropping all --spatial-range flags into full-video Flash. */
  selectiveSpatial?: boolean
}

function secondsRangesToFrames(
  ranges: readonly [number, number][] | undefined,
  duration: number,
  fps: number,
  flag: string
): string[] {
  return (ranges ?? []).flatMap(([start, end]) => {
    const first = upscaleSourceFrame(Math.min(start, duration), fps)
    const stop = upscaleSourceFrame(Math.min(end, duration), fps)
    return stop > first ? [flag, `${first}:${stop}`] : []
  })
}

function exactRangesToFlags(ranges: readonly [number, number][] | undefined, flag: string): string[] {
  return (ranges ?? []).flatMap(([first, stop]) => (stop > first ? [flag, `${first}:${stop}`] : []))
}

export function upscaleWorkerCommand(
  pack: UpscalePack,
  input: ProjectCanvas,
  output: ProjectCanvas,
  duration: number,
  cpu: boolean,
  mode?: UpscaleMode,
  scratch?: string,
  spatialRanges?: [number, number][],
  interpolationRanges?: [number, number][],
  frameOptions?: UpscaleWorkerFrameOptions
): FaceCommand {
  const spatialFlags = frameOptions?.spatialFrameRanges
    ? exactRangesToFlags(frameOptions.spatialFrameRanges, '--spatial-range')
    : secondsRangesToFrames(spatialRanges, duration, input.fps, '--spatial-range')
  if (frameOptions?.selectiveSpatial && spatialFlags.length === 0) {
    throw new Error('Selective FlashVSR+ export has no non-empty spatial range after clipping')
  }
  const interpolationFlags = frameOptions?.interpolationFrameRanges
    ? exactRangesToFlags(frameOptions.interpolationFrameRanges, '--interpolation-range')
    : secondsRangesToFrames(interpolationRanges, duration, input.fps, '--interpolation-range')
  const args = [
    ...(mode && pack.models ? ['--models', pack.models] : []), '--rife', pack.rife,
    ...(mode ? ['--mode', mode, ...(scratch ? ['--scratch', scratch] : [])] : []),
    ...(scratch ? ['--cancel-file', join(scratch, 'upscale.cancel')] : []),
    ...spatialFlags,
    ...interpolationFlags,
    ...(frameOptions?.cutFrames?.length ? ['--cut-frames', frameOptions.cutFrames.join(',')] : []),
    ...(frameOptions?.sourceFrames !== undefined ? ['--source-frames', String(frameOptions.sourceFrames)] : []),
    ...(frameOptions?.outputFrames !== undefined ? ['--output-frames', String(frameOptions.outputFrames)] : []),
    '--width', String(input.width), '--height', String(input.height), '--fps', String(input.fps),
    '--output-width', String(output.width), '--output-height', String(output.height), '--output-fps', String(output.fps),
    '--duration', String(duration), '--device', cpu ? 'CPU' : 'AUTO'
  ]
  return {
    executable: pack.executable,
    args,
    gpuWorker: !cpu
  }
}
