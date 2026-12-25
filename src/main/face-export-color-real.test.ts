import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { ExportRequest } from '../types'
import { upscalePlan } from '../upscale'
const mocks = vi.hoisted(() => ({ runFacePipeline: vi.fn() }))
vi.mock('electron', () => ({ app: { isPackaged: false }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./face-process', async (importOriginal) => ({
  ...await importOriginal<typeof import('./face-process')>(), runFacePipeline: mocks.runFacePipeline
}))
import { buildFilterGraph, prepareTimelineInputs } from './exporter'
import { decoderCommand, rawRgbVideoEncoder, rawVideoEncoderCommand } from './face-export'
import type { FaceCommand } from './face-process'
import { ffmpegPath, ffprobePath } from './binaries'
import { softwareEncoder, type ExportEncoder } from './export-encoder'
import { jobs } from './jobs'
import { encodeWithUpscale } from './upscale-export'

const [width, height, fps, frames] = [64, 36, 30, 3]
const duration = frames / fps
// A VAAPI candidate as exportEncoders() builds it, except that x264 encodes losslessly so the test runs on any CPU.
const vaapiLikeEncoder = (): ExportEncoder => ({
  executable: ffmpegPath(), input: [], filterSuffix: 'format=nv12,hwupload[hardwarev]', rawVideoFilter: 'format=nv12,hwupload',
  videoLabel: () => 'hardwarev', output: ['-c:v', 'libx264', '-qp', '0'], hardwareLabel: 'iGPU'
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

function run(executable: string, args: string[], input?: Buffer): Buffer {
  const result = spawnSync(executable, args, { input, maxBuffer: 16 * 1024 * 1024 })
  expect(result.status, result.stderr.toString()).toBe(0)
  return result.stdout
}

// Within 3 levels: x264's yuv420p input rounds Cr 239.6 down where nv12 rounds it up (R 251 vs 253); BT.601 is 22 off.
function expectCenterRed(rgb: Buffer): void {
  const offset = ((height / 2) * width + width / 2) * 3
  const red = [254, 0, 0]
  for (const [index, value] of [...rgb.subarray(offset, offset + 3)].entries()) {
    expect(Math.abs(value - (red[index] ?? 0)), `channel ${index} = ${value}`).toBeLessThanOrEqual(3)
  }
}

// The written stream must be tagged BT.709 and decode back to the red it was given.
function expectBt709Red(output: string): void {
  const probe = run(ffprobePath(), ['-v', 'error', '-select_streams', 'v:0', '-show_entries',
    'stream=color_space,color_range,color_primaries,color_transfer', '-of', 'csv=p=0', output])
  // range, matrix, transfer, primaries: all four tags, not only the two the conversion itself sets.
  expect(probe.toString().trim()).toBe('tv,bt709,bt709,bt709')
  expectCenterRed(run(ffmpegPath(), ['-loglevel', 'error', '-i', output, '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1']))
}

function redRequest(directory: string, source: string): ExportRequest {
  return {
    canvas: { width, height, fps, fit: 'contain' },
    sources: [{ id: 'source', metadata: {
      path: source, name: 'red.mkv', size: 1, modifiedAt: 1, duration: 1, width, height, fps, videoCodec: 'h264', hasAudio: true
    } }],
    segments: [{ id: 'segment', sourceId: 'source', sourceStart: 0, sourceEnd: duration }],
    overlays: [], outputPath: join(directory, 'unused.mp4')
  }
}

// The face worker hands the encoder raw RGB. Without the BT.709 conversion and tags of every other RGB route, the same
// project came out untagged BT.601 when face blur was on and the user could open the Intel render node or fell back to x264.
it.each([['an unprivileged hardware', vaapiLikeEncoder], ['the software', () => softwareEncoder()]] as const)(
  'keeps a BT.709 primary and its tags through the face path to %s encoder', (_name, candidate) => {
  const directory = mkdtempSync(join(tmpdir(), 'otc-face-color-'))
  try {
    // Limited-range BT.709 red: Y 63, Cb 102, Cr 240 decodes to RGB 254, 0, 0 (read as BT.601: 232, 0, 1).
    const plane = width * height
    const yuv = Buffer.concat(Array.from({ length: frames }, () =>
      Buffer.concat([Buffer.alloc(plane, 63), Buffer.alloc(plane / 4, 102), Buffer.alloc(plane / 4, 240)])))
    const source = join(directory, 'red.mkv')
    // setparams tags the frames without converting them (FFmpeg 8 converts when only the output is tagged).
    run(ffmpegPath(), [
      '-hide_banner', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'yuv420p', '-s', `${width}x${height}`, '-r', String(fps),
      '-i', 'pipe:0', '-f', 'lavfi', '-i', 'sine=sample_rate=48000:duration=1', '-shortest',
      '-vf', 'setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709', '-c:v', 'libx264', '-qp', '0', source
    ], yuv)
    const decoder = decoderCommand(['-hide_banner', '-loglevel', 'error', '-i', source],
      buildFilterGraph(prepareTimelineInputs(redRequest(directory, source)), []), duration, join(directory, 'audio.m4a'), frames)
    const decoded = run(decoder.executable, decoder.args)
    expectCenterRed(decoded)

    // The face path's writer for that candidate, with the upload step dropped: the colour math needs no device.
    const output = join(directory, 'masked.mkv')
    const writer = rawVideoEncoderCommand(rawRgbVideoEncoder(candidate()), width, height, fps, duration, output, frames)
    run(writer.executable, writer.args.map((arg) => arg.replace(/,hwupload$/, '')), decoded)
    expectBt709Red(output)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

// 60 fps smoothing writes the upscale worker's raw RGB through the same software writer when no VAAPI encoder works,
// when a hardware attempt failed, and in CPU-only mode; it too came out untagged BT.601.
it('keeps a BT.709 primary and its tags through the smoothing route to the software encoder', async () => {
  vi.stubEnv('otc_CPU_ONLY', '1')
  vi.spyOn(jobs, 'run').mockResolvedValue(undefined)
  mocks.runFacePipeline.mockResolvedValue(undefined)
  const directory = mkdtempSync(join(tmpdir(), 'otc-smooth-color-'))
  try {
    const request = { ...redRequest(directory, join(directory, 'red.mkv')), upscale: { scope: 'interpolate' as const } }
    const plan = upscalePlan(request.canvas, undefined, [], request, 'interpolate')
    const pack = { executable: '/upscale-worker', rife: '/models/rife.xml' }
    const filter = { graph: '[0:v]null[video];[0:a]anull[audio]', videoLabel: 'video', audioLabel: 'audio' }
    await encodeWithUpscale(request, ['-i', 'unused.mkv'], filter, directory, request.outputPath, duration, 'smooth-color', { plan, pack })

    const writer = (mocks.runFacePipeline.mock.calls[0]?.[0] as FaceCommand[]).at(-1)
    expect(writer?.args).toContain('libx264')
    const outputFrames = Math.ceil(duration * plan.canvas.fps)
    const red = Buffer.alloc(width * height * 3 * outputFrames)
    for (let offset = 0; offset < red.length; offset += 3) red[offset] = 254
    run(writer?.executable ?? '', writer?.args ?? [], red)
    expectBt709Red(join(directory, 'upscale-video.mp4'))
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
