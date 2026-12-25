import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ExportRequest, SourceSegment, TransitionFrameRequest, VideoTransition } from '../types'

const ffmpeg = join(process.cwd(), 'node_modules', 'ffmpeg-static', 'ffmpeg')
vi.mock('electron', () => ({ app: { isPackaged: false }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./binaries', () => ({ ffmpegPath: () => join(process.cwd(), 'node_modules', 'ffmpeg-static', 'ffmpeg') }))
vi.mock('./face-process', () => ({
  runFacePreparation: (_id: string, action: (signal: AbortSignal, progress: () => void) => Promise<void>) =>
    action(new AbortController().signal, () => undefined)
}))

import { buildFilterGraph, prepareTimelineInputs } from './exporter'
import { runnerJoinFilters } from './video-filter-graph'
import { buildHybridVaapiFilterGraph } from './vaapi-filter-graph'
import { ensureJoinSpace, renderRunnerTransitions, runnerJoins, setTransitionFrameRenderer } from './transition-render'
import { clipRequestToSpan } from './upscale-spans'

const width = 64
const height = 48
const fps = 30
const frameBytes = width * height * 1.5
let directory: string

function run(args: string[]): Buffer {
  const result = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args], {
    encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, otc_CPU_ONLY: '1' }
  })
  if (result.status !== 0) throw new Error(result.stderr.toString() || `ffmpeg exit ${result.status}`)
  return result.stdout
}

function source(id: string, expression: string, rate = fps) {
  const path = join(directory, `${id}.mkv`)
  run(['-f', 'lavfi', '-i', `nullsrc=s=${width}x${height}:r=${rate}:d=2`, '-vf', `geq=${expression}`,
    '-frames:v', `${rate * 2 + 1}`, '-c:v', 'ffv1', '-pix_fmt', 'yuv420p', path])
  return {
    id, metadata: { path, name: `${id}.mkv`, size: 1, modifiedAt: 1, duration: 2, width, height, fps: rate, videoCodec: 'ffv1', hasAudio: false }
  }
}

function project(segments: SourceSegment[]): ExportRequest {
  return {
    canvas: { width, height, fps, fit: 'contain' },
    sources: [source('a', 'lum=mod(X*3+N*5\\,256):cb=90:cr=170'), source('b', 'lum=mod(Y*4+N*7\\,256):cb=160:cr=80')],
    segments, overlays: [], outputPath: join(directory, 'unused.mp4')
  }
}

function exported(request: ExportRequest): Buffer {
  const inputArgs: string[] = []
  const graph = buildFilterGraph(prepareTimelineInputs(request, inputArgs), [])
  return run([...inputArgs, '-filter_complex', `${graph.graph};[${graph.audioLabel}]anullsink`, '-map', `[${graph.videoLabel}]`,
    '-an', '-fps_mode', 'passthrough', '-pix_fmt', 'yuv420p', '-f', 'rawvideo', 'pipe:1'])
}

/** One yuv420p picture of the stacked pair, as NV12. */
function pictureAsNv12(frame: TransitionFrameRequest, side: 0 | 1): Uint8Array {
  const { width: w, height: h, pictures } = frame
  const luma = w * h
  const chroma = luma / 4
  const planeU = 2 * luma + side * chroma
  const planeV = 2 * luma + 2 * chroma + side * chroma
  const out = new Uint8Array(luma * 1.5)
  out.set(pictures.subarray(side * luma, side * luma + luma))
  for (let i = 0; i < chroma; i += 1) {
    out[luma + i * 2] = pictures[planeU + i] ?? 0
    out[luma + i * 2 + 1] = pictures[planeV + i] ?? 0
  }
  return out
}

const a = (sourceStart: number, sourceEnd: number): SourceSegment => ({ id: 'one', sourceId: 'a', sourceStart, sourceEnd })
const bWith = (transition?: VideoTransition): SourceSegment =>
  ({ id: 'two', sourceId: 'b', sourceStart: 0, sourceEnd: 1, ...(transition ? { transition } : {}) })

async function renderedExport(side: 0 | 1): Promise<{ raw: Buffer; progress: number[] }> {
  const request = project([a(0, 1), bWith({ effect: 'iris-blades', duration: 0.5 })])
  const progress: number[] = []
  setTransitionFrameRenderer((frame) => {
    progress.push(frame.progress)
    return Promise.resolve(pictureAsNv12(frame, side))
  })
  const renderedTransitions = await renderRunnerTransitions(request, directory, 'job')
  setTransitionFrameRenderer(undefined)
  expect(renderedTransitions).toEqual([{ segmentId: 'two', path: join(directory, 'transition-1.mkv') }])
  return { raw: exported({ ...request, renderedTransitions }), progress }
}

beforeAll(() => {
  if (!existsSync(ffmpeg)) throw new Error(`missing test ffmpeg: ${ffmpeg}`)
  directory = mkdtempSync(join(tmpdir(), 'otc-transition-render-'))
})

afterAll(() => rmSync(directory, { recursive: true, force: true }))

describe('runner transitions in export', () => {
  it('gives the runner the incoming handle frame by frame on the export frame grid', async () => {
    const { raw, progress } = await renderedExport(1)
    expect(progress).toEqual(Array.from({ length: 15 }, (_, index) => index / 15))
    // Drawing only the incoming picture must equal a hard cut, frame for frame.
    expect(raw.equals(exported(project([a(0, 1), bWith()])))).toBe(true)
  })

  it('gives the runner the outgoing handle that follows the outgoing clip', async () => {
    const { raw } = await renderedExport(0)
    const held = exported(project([a(0, 1.5)]))
    expect(raw.length).toBe(60 * frameBytes)
    expect(raw.subarray(0, 45 * frameBytes).equals(held)).toBe(true)
  })

  it('refuses runner joins whose segments share an id, which keys their rendered clips', async () => {
    const request = project([a(0, 1), bWith({ effect: 'blinds', duration: 0.5 }), bWith({ effect: 'blinds', duration: 0.5 })])
    setTransitionFrameRenderer(() => Promise.resolve(new Uint8Array(frameBytes)))
    await expect(renderRunnerTransitions(request, directory, 'job')).rejects.toThrow('unique')
    setTransitionFrameRenderer(undefined)
  })

  it('refuses to export a runner join without a window to draw it', async () => {
    const request = project([a(0, 1), bWith({ effect: 'iris-blades', duration: 0.5 })])
    await expect(renderRunnerTransitions(request, directory, 'job')).rejects.toThrow('app window')
  })

  it('renders every join of three clips whose cuts fall between frames', async () => {
    // 10.4 frames each: the second cut snaps to frame 21, one past what rounding the middle clip alone gave it.
    const between = (id: string, sourceId: string, sourceStart: number, sourceEnd: number): SourceSegment =>
      ({ id, sourceId, sourceStart, sourceEnd, transition: { effect: 'blinds', duration: 0.3 } })
    const request = project([a(0, 10.4 / fps), between('two', 'b', 0, 10.4 / fps), between('three', 'a', 1, 1.6)])
    setTransitionFrameRenderer((frame) => Promise.resolve(pictureAsNv12(frame, 1)))
    const renderedTransitions = await renderRunnerTransitions(request, directory, 'job')
    setTransitionFrameRenderer(undefined)
    expect(renderedTransitions.map((clip) => clip.segmentId)).toEqual(['two', 'three'])
    // The export keeps the timeline's own frame count, round(38.8).
    expect(exported({ ...request, renderedTransitions }).length).toBe(39 * frameBytes)
  })

  it('ends on the planned frame count when the last body comes from a 24 fps clip', () => {
    // 1.01 s of A is frame 30; nine 24 fps frames (0.375 s) end on frame round(41.55) = 42, after a 9-frame join.
    const request = project([a(0, 1.01), { id: 'two', sourceId: 'c', sourceStart: 0, sourceEnd: 9 / 24, transition: { effect: 'fade', duration: 0.3 } }])
    request.sources.push(source('c', 'lum=mod(X*2+N*9\\,256):cb=128:cr=128', 24))
    expect(exported(request).length).toBe(42 * frameBytes)
  })

  it('fails instead of waiting forever when the encoder exits early', async () => {
    const request = project([a(0, 1), bWith({ effect: 'iris-blades', duration: 0.5 })])
    // The encoder cannot write its output, a folder, and exits at once; the frames keep coming slowly, as the GPU draws them.
    setTransitionFrameRenderer(() => new Promise((resolve) => setTimeout(() => resolve(new Uint8Array(frameBytes)), 20)))
    const blocked = join(directory, 'blocked')
    mkdirSync(join(blocked, 'transition-1.mkv'), { recursive: true })
    await expect(renderRunnerTransitions(request, blocked, 'job')).rejects.toThrow('Writing the rendered transition failed')
    setTransitionFrameRenderer(undefined)
  }, 15_000)

  it('refuses to draw joins that the job folder has no room for', async () => {
    await expect(ensureJoinSpace(directory, Number.MAX_SAFE_INTEGER)).rejects.toThrow('Not enough free disk space to draw the transitions')
    await expect(ensureJoinSpace(directory, 1)).resolves.toBeUndefined()
  })

  it('fails when the drawn frame has the wrong size', async () => {
    const request = project([a(0, 1), bWith({ effect: 'iris-blades', duration: 0.5 })])
    setTransitionFrameRenderer(() => Promise.resolve(new Uint8Array(3)))
    await expect(renderRunnerTransitions(request, directory, 'job')).rejects.toThrow('wrong size')
    setTransitionFrameRenderer(undefined)
  })
})

describe('runner joins', () => {
  const request = (): ExportRequest => ({
    canvas: { width, height, fps, fit: 'contain' },
    sources: [], overlays: [], outputPath: '/out.mp4',
    segments: [
      a(0, 2), bWith({ effect: 'blinds', duration: 0.5 }),
      { id: 'three', sourceId: 'a', sourceStart: 0, sourceEnd: 1, transition: { effect: 'wipeleft', duration: 0.5 } },
      { id: 'four', sourceId: 'b', sourceStart: 0, sourceEnd: 1, transition: { effect: 'ink-bleed', duration: 0.25 } }
    ]
  })

  it('lists only runner joins and those that a preview range shows', () => {
    expect(runnerJoins(request()).map((join) => [join.index, join.effect, join.previousStart, join.start]))
      .toEqual([[1, 'blinds', 0, 2], [3, 'ink-bleed', 3, 4]])
    expect(runnerJoins(request(), [0, 1.9]).map((join) => join.index)).toEqual([])
    expect(runnerJoins(request(), [4.1, 5]).map((join) => join.index)).toEqual([3])
  })

  it('renders a join for a range that holds only its first frame, which starts before the cut time', () => {
    // The cut at 10.4 frames snaps to frame 10 (0.333 s): a range ending at 0.34 s shows that frame of the mix.
    const between = project([a(0, 10.4 / fps), bWith({ effect: 'blinds', duration: 0.3 })])
    expect(runnerJoins(between, [0, 0.34]).map((join) => [join.first, join.frames])).toEqual([[10, 9]])
    expect(runnerJoins(between, [0.64, 1])).toEqual([])
  })

  it('uses the rendered clip, or a crossfade outside a rendered range, and stays out of filter-graph joins', () => {
    const plain = request()
    expect(runnerJoinFilters(plain, 2, '[o]', '[i]', '[m]', 0.5)).toBeUndefined()
    expect(runnerJoinFilters(plain, 1, '[o]', '[i]', '[m]', 0.5)?.join(';')).toContain('blend@vrunner1')
    const metadata = { path: '/job/transition-1.mkv', name: '', size: 0, modifiedAt: 0, duration: 0, width, height, fps, videoCodec: 'ffv1', hasAudio: false }
    const rendered = { ...plain, sources: [{ id: 'export-transition-two', metadata }] }
    expect(runnerJoinFilters(rendered, 1, '[o]', '[i]', '[m]', 0.5))
      .toEqual(['[o]nullsink', '[i]nullsink', '[0:v:0]setpts=PTS-STARTPTS,settb=AVTB,fps=30,format=yuv420p[m]'])
  })

  it('draws as many frames as the export graph snaps the join to', () => {
    const snapped = project([a(0, 1), bWith({ effect: 'blinds', duration: 0.34 })])
    expect(runnerJoins(snapped).map((join) => join.frames)).toEqual([10])
    expect(buildFilterGraph(prepareTimelineInputs(snapped, []), []).graph).toContain('[vincoming1]trim=end_frame=10,')
  })

  it('never reads the outgoing handle past the footage its join keeps, even when the mix snaps longer', () => {
    // Remove keeps 0.35 s after the cut (1.65 s) and deletes from 2 s on; 0.35 s snaps to 11 frames, 0.3667 s at 30 fps.
    const removed = { ...project([a(0, 1.65), bWith({ effect: 'zipper', duration: 0.35 })]), sources: project([]).sources }
    for (const graph of [buildFilterGraph(prepareTimelineInputs(removed, []), []).graph, buildHybridVaapiFilterGraph(removed, []).graph]) {
      expect(graph).toMatch(/\[0:v:0\]trim=start=0(\.0+)?:end=2\.000000,/)
    }
  })

  it('keeps each rendered clip on its join when an upscale span drops earlier segments', () => {
    const full: ExportRequest = { ...request(), sources: project([]).sources, renderedTransitions: [
      { segmentId: 'two', path: '/job/transition-1.mkv' }, { segmentId: 'four', path: '/job/transition-3.mkv' }
    ] }
    // From 3.75 s the span keeps segment three (now index 0, its join cut off) and four with its join (now index 1).
    const span = prepareTimelineInputs(clipRequestToSpan(full, { start: 3.75, end: 5, duration: 1.25 }).request, [])
    const input = /^\[(\d+):v:0\]/.exec(runnerJoinFilters(span, 1, '[o]', '[i]', '[m]', 0.25)?.at(-1) ?? '')?.[1]
    expect(span.sources[Number(input)]?.metadata.path).toBe('/job/transition-3.mkv')
  })

  it('numbers rendered clips after the timeline inputs and before overlays in both graphs', () => {
    const plain = { ...request(), sources: project([]).sources }
    const inputArgs: string[] = []
    const prepared = prepareTimelineInputs({ ...plain, renderedTransitions: [{ segmentId: 'four', path: '/job/transition-3.mkv' }] }, inputArgs)
    expect(prepared.sources.map((item) => item.id).slice(-1)).toEqual(['export-transition-four'])
    expect(inputArgs.slice(-2)).toEqual(['-i', '/job/transition-3.mkv'])
    expect(buildFilterGraph(prepared, []).graph).toContain('[4:v:0]setpts=PTS-STARTPTS,settb=AVTB,fps=30,format=yuv420p[vmixed3]')
    const vaapi = buildHybridVaapiFilterGraph(prepared, []).graph
    expect(vaapi).toContain('[4:v:0]setpts=PTS-STARTPTS,settb=AVTB,fps=30,format=yuv420p[vmixedraw3]')
    // The discarded handles of the rendered join stay on the GPU; the join mixed in the graph still reads its handles back.
    expect(vaapi).toMatch(/fps=30\[voutgoing3trimmed\]/)
    expect(vaapi).toMatch(/fps=30,hwmap=mode=read,format=nv12,format=yuv420p\[voutgoing1trimmed\]/)
  })
})
