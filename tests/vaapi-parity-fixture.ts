import { spawnSync } from 'node:child_process'
import { accessSync, constants, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'
import type { ExportRequest, Overlay } from '../src/types'
import { timelineDuration } from '../src/segment-time'
import { buildFilterGraph, prepareTimelineInputs } from '../src/main/exporter'
import { overlayInputArgs } from '../src/main/export-inputs'
import { probeMedia } from '../src/main/media'
import { parseExportRequest } from '../src/main/validation'
import { buildHybridVaapiFilterGraph, HYBRID_VAAPI_DECODE_ARGS } from '../src/main/vaapi-filter-graph'
import type { PreparedInput } from '../src/main/visual-filters'

// spawnSync blocks the worker, so a test's own limit cannot fire while FFmpeg hangs: each run is killed at the 30 s test
// limit of the parity files instead. It stands above systemFfmpeg, whose scan already runs FFmpeg.
const runLimit = { timeout: 30_000, killSignal: 'SIGKILL' } as const

// Hybrid VAAPI against the CPU graph on a real Intel render node, before any encoder. The parity tests skip on hosts
// without an accessible Intel node or an FFmpeg with VAAPI filters (CI); on a developer host they use the first such node.
export const systemFfmpeg = ['/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg'].find((path) => run(path, ['-hide_banner', '-filters']).includes('overlay_vaapi'))
// OTC_PARITY_RENDER_NODE picks a card the scan would skip, such as a root-only discrete one.
export const renderNode = process.env.OTC_PARITY_RENDER_NODE ?? intelRenderNode()

vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => tmpdir() }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../src/main/binaries', () => ({
  ffmpegPath: () => systemFfmpeg,
  ffprobePath: () => join(process.cwd(), 'node_modules', 'ffprobe-static', 'bin', 'linux', 'x64', 'ffprobe')
}))
vi.mock('../src/main/jobs', () => ({ jobs: { run: vi.fn() } }))

export function run(executable: string, args: string[]): string {
  if (!executable) return ''
  const result = spawnSync(executable, args, { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, ...runLimit })
  if (result.error || result.status !== 0) return ''
  return result.stdout.toString('latin1')
}

function intelRenderNode(): string | undefined {
  const entries = (() => { try { return readdirSync('/sys/class/drm') } catch { return [] } })()
  for (const entry of entries.filter((name) => /^renderD\d+$/.test(name)).sort()) {
    try {
      if (readFileSync(`/sys/class/drm/${entry}/device/vendor`, 'utf8').trim() !== '0x8086') continue
      accessSync(`/dev/dri/${entry}`, constants.R_OK | constants.W_OK)
      return `/dev/dri/${entry}`
    } catch { /* not Intel or not ours */ }
  }
  return undefined
}

export function ffmpeg(args: string[]): void {
  const result = spawnSync(systemFfmpeg ?? 'ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { encoding: 'utf8', ...runLimit })
  if (result.error && 'code' in result.error && result.error.code === 'ETIMEDOUT') {
    throw new Error('FFmpeg was still running after 30 s and was killed', { cause: result.error })
  }
  if (result.status !== 0) throw new Error(result.stderr.trim() || `ffmpeg exited with ${result.status ?? result.signal}`)
}

let directory = ''
export const fixture = (name: string): string => join(directory, name)
export function openFixtures(): void { directory = mkdtempSync(join(tmpdir(), 'otc-vaapi-parity-')) }
export function closeFixtures(): void { if (directory) rmSync(directory, { recursive: true, force: true }) }

/** One cut of the whole source, on a canvas of the source's size unless `canvas` says otherwise. */
export async function request(source: string, overlays: Overlay[], canvas: Partial<ExportRequest['canvas']> = {}): Promise<ExportRequest> {
  const metadata = await probeMedia(source)
  return {
    canvas: { width: metadata.width, height: metadata.height, fps: 30, fit: 'contain', ...canvas },
    sources: [{ id: 's', metadata }],
    segments: [{ id: 'a', sourceId: 's', sourceStart: 0, sourceEnd: metadata.duration }],
    overlays, outputPath: fixture('unused.mp4')
  }
}

/** The request as an export receives it: what validation.ts rejects is no parity case. */
export function legal(timeline: ExportRequest): ExportRequest {
  return parseExportRequest(timeline)
}

export interface Rendered { frames: Buffer; audio: Float32Array }

function readAudio(path: string): Float32Array {
  const bytes = readFileSync(path)
  return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4)
}

export interface Graph { inputs: string[]; graph: string; duration: number; audioLabel?: string; device?: boolean; extra?: string[] }

/** Raw NV12 frames of `[parity]` and mono 48 kHz audio of `audioLabel`; `device` runs the graph on VAAPI, `extra` adds outputs. */
export function renderGraph({ inputs, graph, duration, audioLabel, device = false, extra = [] }: Graph): Rendered {
  const name = Math.random().toString(36).slice(2)
  const [raw, audio] = [fixture(`${name}.nv12`), fixture(`${name}.f32`)]
  const time = ['-t', String(duration)]
  ffmpeg([
    ...(device ? ['-init_hw_device', `vaapi=enc:${renderNode}`, '-filter_hw_device', 'enc'] : []), ...inputs, '-filter_complex', graph,
    '-map', '[parity]', ...time, '-f', 'rawvideo', '-pix_fmt', 'nv12', raw,
    ...(audioLabel ? ['-map', `[${audioLabel}]`, ...time, '-ac', '1', '-ar', '48000', '-f', 'f32le', audio] : []), ...extra
  ])
  const rendered = { frames: readFileSync(raw), audio: audioLabel ? readAudio(audio) : new Float32Array() }
  rmSync(raw, { force: true })
  rmSync(audio, { force: true })
  return rendered
}

/** Inputs of the timeline's overlays. */
async function overlayInputs(overlays: readonly Overlay[], args: string[], sourceCount: number): Promise<PreparedInput[]> {
  const prepared: PreparedInput[] = []
  for (const [offset, overlay] of overlays.entries()) {
    args.push(...await overlayInputArgs(overlay, directory))
    prepared.push({ overlay, index: offset + sourceCount })
  }
  return prepared
}

/** Renders the timeline on the CPU graph, or on the hybrid graph, which also hands its output to `encoder` as a check. */
export async function render(timeline: ExportRequest, hybrid: boolean, encoder = 'h264_vaapi'): Promise<Rendered> {
  const inputs: string[] = []
  const graphRequest = prepareTimelineInputs(timeline, inputs, undefined, hybrid ? HYBRID_VAAPI_DECODE_ARGS : [])
  const prepared = await overlayInputs(timeline.overlays, inputs, graphRequest.sources.length)
  const duration = timelineDuration(timeline.segments)
  if (!hybrid) {
    const filter = buildFilterGraph(graphRequest, prepared)
    return renderGraph({ inputs, graph: `${filter.graph};[${filter.videoLabel}]format=nv12[parity]`, duration, audioLabel: filter.audioLabel })
  }
  const filter = buildHybridVaapiFilterGraph(graphRequest, prepared)
  const graph = `${filter.graph};[${filter.videoLabel}]split=2[parityraw][parityenc];[parityraw]hwmap=mode=read,format=nv12[parity]`
  const extra = ['-map', '[parityenc]', '-t', String(duration), '-c:v', encoder, '-f', 'null', '-']
  return renderGraph({ inputs, graph, duration, audioLabel: filter.audioLabel, device: true, extra })
}

/** Frames [first, end) of NV12 frames of `canvas`. */
export function frameRange(frames: Buffer, canvas: ExportRequest['canvas'], first: number, end: number): Buffer {
  const bytes = canvas.width * canvas.height * 3 / 2
  return frames.subarray(first * bytes, end * bytes)
}

export interface PatchDifference { difference: number; frame: number; x: number; y: number }

/** Mean luma difference of the patch of frames at byte `offset` from (x, y) to (right, bottom). */
function patchDifference(left: Buffer, right: Buffer, width: number, offset: number, area: Record<'x' | 'y' | 'right' | 'bottom', number>): number {
  let sum = 0
  for (let y = area.y; y < area.bottom; y += 1) {
    for (let index = offset + y * width + area.x; index < offset + y * width + area.right; index += 1) sum += (left[index] ?? 0) - (right[index] ?? 0)
  }
  return Math.abs(sum) / ((area.right - area.x) * (area.bottom - area.y))
}

/** Largest difference of mean luma between the same 32x32 patch of two frames, or Infinity when the frame count
 * differs. A misplaced, missing or mistimed overlay a few pixels wide stands out in its patch, where a whole-frame mean
 * would average it away; the different scalers of the two graphs only move edges by a fraction of a patch. */
export function worstPatchDifference(left: Buffer, right: Buffer, canvas: ExportRequest['canvas'], patch = 32): PatchDifference {
  const { width, height } = canvas
  const bytes = width * height * 3 / 2
  const worst = { difference: 0, frame: 0, x: 0, y: 0 }
  if (left.length !== right.length || left.length % bytes !== 0) return { ...worst, difference: Infinity }
  for (let frame = 0; frame < left.length / bytes; frame += 1) {
    for (let y = 0; y < height; y += patch) {
      for (let x = 0; x < width; x += patch) {
        const area = { x, y, right: Math.min(width, x + patch), bottom: Math.min(height, y + patch) }
        const difference = patchDifference(left, right, width, frame * bytes, area)
        if (difference > worst.difference) Object.assign(worst, { difference, frame, x, y })
      }
    }
  }
  return worst
}

/** Root mean square of the sample-wise difference, or Infinity when the lengths differ by more than 10 ms. */
export function audioDifference(left: Float32Array, right: Float32Array): number {
  if (Math.abs(left.length - right.length) > 480) return Infinity
  let sum = 0
  const length = Math.min(left.length, right.length)
  for (let index = 0; index < length; index += 1) sum += ((left[index] ?? 0) - (right[index] ?? 0)) ** 2
  return Math.sqrt(sum / Math.max(1, length))
}

let dumps = 0

/** Video and audio of the CPU and hybrid graphs compared: the worst patch of `size` pixels and the audio difference. */
export async function parity(timeline: ExportRequest, size = 32): Promise<{ patch: PatchDifference; audio: number }> {
  const [cpu, hybrid] = [await render(timeline, false), await render(timeline, true)]
  const patch = worstPatchDifference(cpu.frames, hybrid.frames, timeline.canvas, size)
  // OTC_PARITY_DUMP=DIR saves the worst frame of both graphs as PNG for a look.
  const dump = process.env.OTC_PARITY_DUMP
  if (dump) {
    const { width, height } = timeline.canvas
    dumps += 1
    for (const [name, frames] of [['cpu', cpu.frames], ['hybrid', hybrid.frames]] as const) {
      const raw = fixture(`dump-${name}.nv12`)
      writeFileSync(raw, frameRange(frames, timeline.canvas, patch.frame, patch.frame + 1))
      ffmpeg(['-f', 'rawvideo', '-pix_fmt', 'nv12', '-s', `${width}x${height}`, '-i', raw, join(dump, `${dumps}-${name}.png`)])
    }
  }
  return { patch, audio: audioDifference(cpu.audio, hybrid.audio) }
}
