import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ExportRequest, Overlay } from '../types'
import {
  closeFixtures, ffmpeg, fixture, frameRange, legal, openFixtures, render, renderGraph, renderNode, request, systemFfmpeg,
  worstPatchDifference
} from '../../tests/vaapi-parity-fixture'
import { clipRequestToSpan, type UpscaleSpan } from './upscale-spans-plan'
import { aiSpanGraph, vaapiSpanGraph } from './upscale-spans'

// Real FFmpeg runs: the limit catches hangs, not speed (a busy host takes over 5 s).
vi.setConfig({ testTimeout: 30_000 })

// A selective AI export splits the timeline into spans; each VAAPI span runs the hybrid graph on its own part. Its frames
// must be the frames of the whole timeline's CPU export at the same times.

function vaapiSpan(timeline: ExportRequest, startFrame: number, endFrame: number): UpscaleSpan {
  const { fps } = timeline.canvas
  return {
    kind: 'vaapi', start: startFrame / fps, end: endFrame / fps, startFrame, endFrame,
    duration: (endFrame - startFrame) / fps, frameCount: endFrame - startFrame
  }
}

/** The worst 32x32 patch between the span's frames, hybrid or on the CPU graph of an AI span, and the same frames of the
 * whole timeline on the CPU graph. */
async function spanDifference(timeline: ExportRequest, span: UpscaleSpan, hybrid = true): Promise<{ difference: number; frame: number }> {
  const whole = await render(timeline, false)
  const clipped = clipRequestToSpan(timeline, span)
  const { inputArgs, graph } = await (hybrid ? vaapiSpanGraph : aiSpanGraph)(clipped, span, fixture(''))
  const parity = hybrid ? `${graph};[vapad]hwmap=mode=read,format=nv12[parity]` : `${graph};[upscaleinput]format=nv12[parity]`
  const part = renderGraph({ inputs: inputArgs, graph: parity, duration: span.duration, device: hybrid })
  return worstPatchDifference(frameRange(whole.frames, timeline.canvas, span.startFrame, span.endFrame), part.frames, timeline.canvas)
}

// As in vaapi-parity-real.test.ts.
const patchTolerance = 20

describe.skipIf(!systemFfmpeg || !renderNode)('hybrid VAAPI spans against the whole CPU export', () => {
  beforeAll(() => {
    openFixtures()
    // Soft edges: a Short's crop moves in whole source pixels on the hybrid graph, 2.7 canvas pixels at 1080x1920.
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=2,gblur=sigma=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', fixture('wide.mp4')])
    ffmpeg(['-f', 'lavfi', '-i', 'color=c=black:size=320x192:rate=30:duration=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', fixture('black.mp4')])
  })
  afterAll(closeFixtures)

  it('pans a Short on in a span after the first', async () => {
    const timeline = legal({
      ...await request(fixture('wide.mp4'), [], { width: 1080, height: 1920, fit: 'cover', fps: 10 }),
      shortFramePoints: [{ id: 'p0', time: 0, position: 0.1 }, { id: 'p1', time: 2, position: 0.9 }]
    })
    const { difference, frame } = await spanDifference(timeline, vaapiSpan(timeline, 10, 20))
    expect(difference, `frame ${frame}`).toBeLessThan(patchTolerance)
  })

  it('shows clips of 15 and 24 fps that popped before the span on the frames of the whole export', async () => {
    // Every frame of these clips has its own grey, so a frame early or late stands out. The span from 2.5 s seeks them 2.3 s
    // in, past their pop, which ends 0.28 s after 0.2 s.
    const clips = [15, 24].map((rate, index): Overlay => {
      const steps = `geq=lum='mod(N*40\\,200)+30':cb=128:cr=128`
      ffmpeg(['-f', 'lavfi', '-i', `color=c=black:size=96x64:rate=${rate}:duration=3,format=yuv420p,${steps}`, '-c:v', 'libx264', fixture(`steps${rate}.mp4`)])
      return {
        id: `clip${rate}`, type: 'video', name: 'clip', path: fixture(`steps${rate}.mp4`), start: 0.2, duration: 3, zIndex: 1 + index,
        x: 0.05 + index * 0.5, y: 0.2, width: 0.3, height: 0.5, opacity: 1, animation: 'pop', loop: false, audioEnabled: false,
        hasAudio: false, volume: 1, sourceIn: 0, sourceDuration: 3, duckGameAudio: false, gameAudioLevel: 0.5
      }
    })
    const timeline = legal(await request(fixture('black.mp4'), clips))
    for (const hybrid of [false, true]) {
      const { difference, frame } = await spanDifference(timeline, vaapiSpan(timeline, 75, 105), hybrid)
      expect(difference, `${hybrid ? 'hybrid' : 'CPU'} frame ${frame}`).toBeLessThan(patchTolerance)
    }
  })
})
