import { Readable } from 'node:stream'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/tmp' }
}))
import type { AvatarMotionFrame } from '../avatar-types'
import type { ExportRequest } from '../types'
import { cameraEvents, screenReactions } from '../renderer/src/avatar/gaming'
import { analyzeAvatarTimeline, buildAvatarMotionArgs, clearAvatarAnalysisCache } from './avatar-analysis'
import {
  AVATAR_MOTION_HEIGHT, AVATAR_MOTION_WIDTH, collectMotionRawFrames, finalizeMotionFrames, mergeMotionChunks, motionPlan,
  pairMotionFrames
} from './avatar-motion'
import * as exportEncoder from './export-encoder'
import { ffmpegPath } from './binaries'

const execFileAsync = promisify(execFile)

function clipRequest(path: string, duration: number): ExportRequest {
  return {
    canvas: { width: 1280, height: 720, fps: 30, fit: 'contain' },
    sources: [{
      id: 'source-1',
      metadata: {
        path, name: 'pan.mp4', size: 1000, modifiedAt: 1000, duration,
        width: 192, height: 108, fps: 25, videoCodec: 'h264', hasAudio: false
      }
    }],
    outputPath: '/tmp/out.mp4',
    segments: [{ id: 'seg-1', sourceId: 'source-1', sourceStart: 0, sourceEnd: duration }],
    overlays: []
  }
}

// A still, non-repeating texture that pans by two screen widths per second from panStart for one second.
async function makePanClip(path: string, duration: number, panStart: number): Promise<void> {
  const texture = "geq=lum='128+45*sin(X/9.1)*cos(Y/6.7)+35*sin(X/23.3+Y/13.1)+25*sin(X/4.7-Y/17.9)'"
  await execFileAsync(ffmpegPath(), [
    '-hide_banner', '-loglevel', 'error', '-y', '-cpucount', '1', '-f', 'lavfi', '-i',
    `nullsrc=s=640x108:r=25,format=gray,${texture},trim=end_frame=1,loop=loop=-1:size=1,setpts=N/25/TB,` +
    `crop=192:108:x='clip((t-${panStart})*384\\,0\\,440)':y=0,trim=duration=${duration},format=yuv420p`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '50', path
  ])
}

// A 96x54 motion frame of one of two unrelated textures, moved by shiftX pixels.
function texture(shiftX: number, scene = 0): Buffer {
  const frame = Buffer.alloc(AVATAR_MOTION_WIDTH * AVATAR_MOTION_HEIGHT)
  for (let y = 0; y < AVATAR_MOTION_HEIGHT; y += 1) {
    for (let x = 0; x < AVATAR_MOTION_WIDTH; x += 1) {
      const u = x - shiftX
      const value = scene === 0
        ? 128 + 60 * Math.sin(u / 4.6) * Math.cos(y / 3.4) + 40 * Math.sin(u / 11.7 + y / 6.6)
        : 128 + 70 * Math.cos(u / 2.9 + y / 2.1) * Math.sin(y / 5.3 - u / 8.1)
      frame[y * AVATAR_MOTION_WIDTH + x] = Math.round(value)
    }
  }
  return frame
}

// What the decoder hands over with a stride: frames 0 and 1 of every `stride` decoded frames.
const kept = (frames: readonly Buffer[], stride: number): Buffer[] => frames.filter((_, n) => n % stride < 2)
const pairedTrack = async (frames: readonly Buffer[], stride: number) =>
  pairMotionFrames((await collectMotionRawFrames(Readable.from(kept(frames, stride)))).rawFrames, stride)

describe('avatar motion plan', () => {
  it('keeps every frame up to two minutes and 40 ms pairs above, without shortening a two hour span', () => {
    expect(motionPlan(6)).toEqual({ fps: 25, stride: 1 })
    expect(motionPlan(120)).toEqual({ fps: 25, stride: 1 })
    expect(motionPlan(121)).toEqual({ fps: 25 / 3, stride: 3 })
    expect(motionPlan(1800)).toEqual({ fps: 25 / 3, stride: 3 })
    expect(motionPlan(1801)).toEqual({ fps: 25 / 4, stride: 4 })
    expect(motionPlan(7200)).toEqual({ fps: 25 / 12, stride: 12 })
    const request = clipRequest('/tmp/long.mp4', 7200)
    const graph = buildAvatarMotionArgs(request, [0, 7200], motionPlan(7200)).join(' ')
    expect(graph).toContain('-t 7200.000000')
    expect(graph).toContain("fps=25.0000,trim=end_frame=180000,select='lt(mod(n,12),2)',setpts=N/25.0000/TB,scale=96:54")
    expect(buildAvatarMotionArgs(request, [0, 120], motionPlan(120)).join(' ')).toContain('fps=25.0000,trim=end_frame=3000,scale=96:54')
  })

  it('leaves the motion frames of every frame unchanged', async () => {
    const raw = (await collectMotionRawFrames(Readable.from([0, 2, 5, 5, 9].map((x) => texture(x))))).rawFrames
    expect(pairMotionFrames(raw, 1)).toBe(raw)
  })

  it('measures pans inside a pair and cuts between pairs', async () => {
    // 7.68 px per decoded frame is two screen widths per second; one motion frame spans three decoded frames.
    const pan = await pairedTrack(Array.from({ length: 30 }, (_, n) => texture(7.68 * n)), 3)
    expect(pan).toHaveLength(10)
    expect(pan.map((frame) => [frame.cut, Math.round(Math.abs(frame.dx))])).toEqual(Array.from({ length: 10 }, () => [false, 23]))

    // A still scene with a cut at decoded frame 5, which no pair contains: the gap before pair 2 reports it.
    const cut = await pairedTrack(Array.from({ length: 12 }, (_, n) => texture(0, n < 5 ? 0 : 1)), 3)
    expect(cut.map((frame) => frame.cut)).toEqual([false, false, true, false])

    // Over a fast pan the gap cannot follow the motion, so its failed match is no cut.
    const panCut = await pairedTrack(Array.from({ length: 12 }, (_, n) => texture(7.68 * n, n < 5 ? 0 : 1)), 3)
    expect(panCut.map((frame) => frame.cut)).toEqual([false, false, false, false])
  })

  it('startles at a flash whose edges fall between pairs, as every frame does', async () => {
    // A still scene, brighter by a flash on decoded frames 14 to 19: with stride 3 both edges fall in gaps (13 to 15, 19 to 21).
    const lift = (frame: Buffer, by: number): Buffer => Buffer.from(frame.map((v) => Math.min(255, v + by)))
    const decoded = Array.from({ length: 30 }, (_, n) => lift(texture(0), n >= 14 && n <= 19 ? 90 : 0))
    const startles = (track: { fps: number; frames: AvatarMotionFrame[] }): number[] =>
      screenReactions(track).filter((cue) => cue.kind === 'startle').map((cue) => Math.round(cue.time * 10) / 10)
    const every = finalizeMotionFrames((await collectMotionRawFrames(Readable.from(decoded))).rawFrames, 25)
    expect(startles(every)).toEqual([0.6])
    expect(startles(finalizeMotionFrames(await pairedTrack(decoded, 3), 25 / 3))).toEqual([0.6])
  })

  it('merges two strided chunks into the motion of one stream', async () => {
    const decoded = Array.from({ length: 24 }, (_, n) => texture(n < 10 ? 0.7 * n : 9 - n))
    const frames = kept(decoded, 3)
    const single = finalizeMotionFrames(await pairedTrack(decoded, 3), 25 / 3)
    // The split falls on a pair boundary: the first chunk holds 4 pairs (8 kept frames).
    const first = await collectMotionRawFrames(Readable.from(frames.slice(0, 8)), 8)
    const second = await collectMotionRawFrames(Readable.from(frames.slice(8)), 8)
    expect(mergeMotionChunks(first, second, 25 / 3, 3)).toEqual(single)
  })
})

describe('avatar motion over long spans', () => {
  it('turns the head at a fast camera pan in a span over two minutes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'otc-avatar-long-pan-'))
    const nodes = vi.spyOn(exportEncoder, 'accessibleIntelDecodeDevices').mockResolvedValue([])
    try {
      // 120 s is the longest span analysed at 25 frames per second; the same pan must survive past it.
      for (const duration of [120, 130]) {
        const clip = join(dir, `pan-${duration}.mp4`)
        await makePanClip(clip, duration, duration - 4)
        clearAvatarAnalysisCache()
        const { motion } = await analyzeAvatarTimeline(clipRequest(clip, duration), [0, duration], 'standard')
        const pans = cameraEvents(motion).filter((event) => event.kind === 'pan')
        expect(pans.map((pan) => Math.round(pan.time - (duration - 4)))).toEqual([0])
        expect(pans[0]?.yaw).toBeGreaterThan(60)
      }
    } finally {
      nodes.mockRestore()
      clearAvatarAnalysisCache()
      await rm(dir, { recursive: true, force: true })
    }
  }, 60_000)
})
