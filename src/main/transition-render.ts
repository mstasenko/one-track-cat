import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { statfs } from 'node:fs/promises'
import { join as joinPath } from 'node:path'
import type { ExportRequest, RenderedTransition, RunnerTransitionEffect, SourceSegment, TransitionFrameRequest } from '../types'
import { joinFrames, segmentOutputDuration, type JoinFrames } from '../segment-time'
import { isRunnerTransition } from '../transitions/registry'
import { ffmpegPath } from './binaries'
import { ffmpegEnvironment } from './ffmpeg-environment'
import { runFacePreparation } from './face-process'
import type { PreviewRange } from './preview-range'
import { prepareTimelineInputs } from './preview-seek'
import { segmentVideoFilter } from './video-filter-graph'

/** Draws one frame with the renderer's WebGL2 runner and returns NV12 bytes. */
export type TransitionFrameRenderer = (frame: TransitionFrameRequest, signal?: AbortSignal) => Promise<Uint8Array>

let frameRenderer: TransitionFrameRenderer | undefined

export function setTransitionFrameRenderer(renderer: TransitionFrameRenderer | undefined): void {
  frameRenderer = renderer
}

interface RunnerJoin extends JoinFrames {
  index: number
  id: string
  effect: RunnerTransitionEffect
  previousStart: number
  start: number
}

/**
 * Joins drawn by the runner that the export shows; a preview range skips the ones outside it. A join is in the range when
 * one of its frames is: trim=start keeps the frames from the first one at or after the range start.
 */
export function runnerJoins(request: ExportRequest, range?: PreviewRange): RunnerJoin[] {
  const { fps } = request.canvas
  const joins: RunnerJoin[] = []
  let previousStart = 0
  let start = 0
  request.segments.forEach((segment, index) => {
    const transition = segment.kind === 'freeze' ? undefined : segment.transition
    const plan = joinFrames(request.segments, index, start, fps)
    if (plan && transition && isRunnerTransition(transition.effect) &&
      (!range || (plan.first / fps < range[1] && (plan.first + plan.frames - 1) / fps >= range[0]))) {
      joins.push({ ...plan, index, id: segment.id, effect: transition.effect, previousStart, start })
    }
    previousStart = start
    start += segmentOutputDuration(segment)
  })
  return joins
}

function handleArgs(request: ExportRequest, join: RunnerJoin): string[] {
  const previous = request.segments[join.index - 1]
  const current = request.segments[join.index]
  if (!previous || !current) throw new Error('A timeline video segment is missing')
  const inputArgs = ['-hide_banner', '-loglevel', 'error', '-nostdin']
  const pair = prepareTimelineInputs({ ...request, segments: [previous, current], overlays: [], renderedTransitions: [] }, inputArgs)
  const [first, second] = pair.segments as [SourceSegment, SourceSegment]
  const fps = request.canvas.fps
  // fps= sets the stream rate; without it the rawvideo muxer resamples the trimmed handles and drops frames.
  const reset = `setpts=PTS-STARTPTS,settb=AVTB,fps=${fps}`
  // The same segment chains and frame counts as the export graph, so the handles hold the frames it would have mixed.
  const outgoing = join.first - Math.round(join.previousStart * fps)
  const graph = [
    segmentVideoFilter(pair, first, 0, join.previousStart),
    segmentVideoFilter(pair, second, 1, join.start),
    `[vseg0]trim=start_frame=${outgoing}:end_frame=${outgoing + join.frames},${reset}[from]`,
    `[vseg1]trim=end_frame=${join.frames},${reset}[to]`,
    '[from][to]vstack=inputs=2:shortest=1,format=yuv420p[pair]'
  ].join(';')
  return [...inputArgs, '-filter_complex', graph, '-map', '[pair]', '-f', 'rawvideo', '-pix_fmt', 'yuv420p', 'pipe:1']
}

function encoderArgs(request: ExportRequest, output: string): string[] {
  const { width, height, fps } = request.canvas
  return [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'rawvideo', '-pix_fmt', 'nv12', '-video_size', `${width}x${height}`,
    '-framerate', String(fps), '-i', 'pipe:0', '-c:v', 'ffv1', '-level', '3', '-slices', '4', '-threads', '4', '-pix_fmt', 'yuv420p', '-y', output
  ]
}

async function* frames(stream: AsyncIterable<Buffer>, size: number): AsyncGenerator<Buffer> {
  let frame = Buffer.allocUnsafe(size)
  let filled = 0
  for await (const chunk of stream) {
    for (let offset = 0; offset < chunk.length;) {
      const copied = chunk.copy(frame, filled, offset)
      filled += copied
      offset += copied
      if (filled === size) {
        yield frame
        frame = Buffer.allocUnsafe(size)
        filled = 0
      }
    }
  }
}

function finished(child: ChildProcess, what: string): Promise<void> {
  let log = ''
  child.stderr?.on('data', (chunk: Buffer) => { log = `${log}${chunk.toString()}`.slice(-8000) })
  const done = once(child, 'close').then(([code]) => {
    if (code !== 0) throw new Error(`${what} failed: ${log.trim().split('\n').slice(-4).join('\n') || `exit ${String(code)}`}`)
  })
  done.catch(() => undefined)
  return done
}

interface JoinJob {
  render: TransitionFrameRenderer
  signal: AbortSignal
  /** Called after every frame drawn. */
  advance: () => void
}

async function renderJoin(request: ExportRequest, join: RunnerJoin, output: string, job: JoinJob): Promise<void> {
  const { width, height } = request.canvas
  const executable = ffmpegPath()
  const env = ffmpegEnvironment(executable)
  const decoder = spawn(executable, handleArgs(request, join), { stdio: ['ignore', 'pipe', 'pipe'], env })
  const encoder = spawn(executable, encoderArgs(request, output), { stdio: ['pipe', 'ignore', 'pipe'], env })
  const stop = (): void => { decoder.kill('SIGKILL'); encoder.kill('SIGKILL') }
  job.signal.addEventListener('abort', stop, { once: true })
  encoder.stdin.on('error', () => undefined)
  const decoded = finished(decoder, 'Reading transition frames')
  const encoded = finished(encoder, 'Writing the rendered transition')
  // An encoder that exited early (full disk, unwritable folder) never drains its input: fail on its exit instead.
  const exited = encoded.then(() => { throw new Error('The transition encoder stopped before the last frame') })
  exited.catch(() => undefined)
  try {
    let index = 0
    for await (const pictures of frames(decoder.stdout, width * height * 3)) {
      job.signal.throwIfAborted()
      const nv12 = await job.render({ effect: join.effect, progress: index / join.frames, width, height, pictures }, job.signal)
      if (nv12.length !== width * height * 1.5) throw new Error('A rendered transition frame has the wrong size')
      if (!encoder.stdin.write(nv12)) await Promise.race([once(encoder.stdin, 'drain', { signal: job.signal }), exited])
      index += 1
      job.advance()
    }
    await decoded
    if (index !== join.frames) throw new Error('A transition source has too few frames for its join')
    encoder.stdin.end()
    await encoded
  } catch (error) {
    stop()
    await Promise.allSettled([decoded, encoded])
    throw error
  } finally {
    job.signal.removeEventListener('abort', stop)
  }
}

/** Refuses to start drawing joins of `bytes` into `directory` without that much free space and a margin. */
export async function ensureJoinSpace(directory: string, bytes: number): Promise<void> {
  const needed = bytes + 64 * 1024 ** 2
  const space = await statfs(directory)
  if (space.bavail * space.bsize < needed) {
    throw new Error(`Not enough free disk space to draw the transitions. Approximately ${Math.ceil(needed / 1024 ** 2)} MB is required.`)
  }
}

/**
 * Renders every runner join that the export shows into a lossless clip in the export's own job directory, once, before
 * any encode attempt, so encoder retries and the privileged, face and upscale paths all reuse the same files.
 */
export async function renderRunnerTransitions(request: ExportRequest, directory: string, jobId: string, range?: PreviewRange): Promise<RenderedTransition[]> {
  const joins = runnerJoins(request, range)
  if (!joins.length) return []
  const render = frameRenderer
  if (!render) throw new Error('This transition needs the app window to draw it')
  if (request.canvas.width % 2 || request.canvas.height % 2) throw new Error('Transitions need an even video width and height')
  if (new Set(joins.map((join) => join.id)).size < joins.length) throw new Error('Timeline segment ids must be unique')
  const total = joins.reduce((sum, join) => sum + join.frames, 0)
  // Every join is written whole, also for a short range inside it: lossless FFV1 stays below the raw 4:2:0 size.
  await ensureJoinSpace(directory, total * request.canvas.width * request.canvas.height * 1.5)
  const rendered: RenderedTransition[] = []
  await runFacePreparation(jobId, async (signal, progress) => {
    let drawn = 0
    const advance = (): void => { drawn += 1; progress('Drawing transitions', Math.min(1, drawn / total)) }
    for (const join of joins) {
      const path = joinPath(directory, `transition-${join.index}.mkv`)
      await renderJoin(request, join, path, { render, signal, advance })
      rendered.push({ segmentId: join.id, path })
    }
  })
  return rendered
}
