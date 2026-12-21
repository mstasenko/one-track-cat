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
import { defaultAvatarSettings } from '../avatar-types'
import type { AvatarOverlay, ExportRequest } from '../types'
import { parseExportRequest } from './validation'
import { overlayInputArgs } from './export-inputs'
import { AVATAR_MOTION_HEIGHT, AVATAR_MOTION_WIDTH, analyzeMotionStream, flow } from './avatar-motion'
import { analyzeSpeechStream } from './avatar-speech-stream'
import { analyzeAvatarTimeline, buildAvatarAudioArgs, buildAvatarMotionArgs, clearAvatarAnalysisCache } from './avatar-analysis'
import {
  buildAvatarEncodeArgs,
  cancelAvatarEncode,
  clearAvatarTempDirectories,
  finishAvatarEncode,
  isOwnedAvatarRender,
  pinAvatarRenderPath,
  releaseAvatarRenderPaths,
  startAvatarEncode,
  writeAvatarFrame
} from './avatar-encoder'
import { SessionPathRegistry } from './path-registry'
import { ffmpegPath } from './binaries'

const execFileAsync = promisify(execFile)

function sampleRequest(overlays: ExportRequest['overlays'] = []): ExportRequest {
  return {
    canvas: { width: 1280, height: 720, fps: 30, fit: 'contain' },
    sources: [{
      id: 'source-1',
      metadata: {
        path: '/tmp/game.mp4',
        name: 'game.mp4',
        size: 1000,
        modifiedAt: 1000,
        duration: 10,
        width: 1280,
        height: 720,
        fps: 30,
        videoCodec: 'h264',
        hasAudio: true
      }
    }],
    outputPath: '/tmp/out.mp4',
    segments: [{ id: 'seg-1', sourceId: 'source-1', sourceStart: 0, sourceEnd: 10 }],
    overlays
  }
}

function sampleAvatar(overrides: Partial<AvatarOverlay> = {}): AvatarOverlay {
  return {
    id: 'avatar-1',
    type: 'avatar',
    name: 'Cat Avatar',
    path: '/tmp/tilly.jpg',
    start: 1,
    duration: 5,
    zIndex: 1,
    x: 0.65,
    y: 0.58,
    width: 0.3,
    height: 0.38,
    opacity: 1,
    avatar: { ...defaultAvatarSettings },
    ...overrides
  }
}

describe('avatar main-process validation, motion, and alpha export', () => {
  it('validates valid avatar overlays and rejects malformed settings or non-webm rendered paths', () => {
    const valid = parseExportRequest(sampleRequest([sampleAvatar({ renderedVideoPath: '/tmp/avatar.webm' })]))
    expect(valid.overlays[0]?.type).toBe('avatar')

    expect(() => parseExportRequest(sampleRequest([
      sampleAvatar({ avatar: { ...defaultAvatarSettings, hat: 'invalid-hat' as never } })
    ]))).toThrow(/Avatar hat/)

    expect(() => parseExportRequest(sampleRequest([
      sampleAvatar({ avatar: { ...defaultAvatarSettings, fluffiness: 5 } })
    ]))).toThrow(/Fur fluffiness/)

    expect(() => parseExportRequest(sampleRequest([
      sampleAvatar({ renderedVideoPath: '/tmp/avatar.mp4' })
    ]))).toThrow(/WebM/)

    expect(() => parseExportRequest(sampleRequest([
      sampleAvatar({ duration: 999 })
    ]))).toThrow(/extends past/)

    expect(() => parseExportRequest(sampleRequest([
      { ...sampleAvatar(), sourceIn: 0 } as unknown as AvatarOverlay
    ]))).toThrow(/sourceIn/)
  })

  it('prepends libvpx-vp9 before -i for rendered avatar overlays and requires pre-render', async () => {
    const args = await overlayInputArgs(sampleAvatar({ renderedVideoPath: '/tmp/avatar.webm' }), '/tmp')
    expect(args).toEqual(['-c:v', 'libvpx-vp9', '-threads', '2', '-i', '/tmp/avatar.webm'])

    await expect(overlayInputArgs(sampleAvatar(), '/tmp')).rejects.toThrow(/not rendered before export/)
  })

  it('detects camera pan and action intensity from grayscale frames', async () => {
    const makeFrame = (shiftX: number): Buffer => {
      const frame = Buffer.alloc(AVATAR_MOTION_WIDTH * AVATAR_MOTION_HEIGHT)
      for (let y = 0; y < AVATAR_MOTION_HEIGHT; y += 1) {
        for (let x = 0; x < AVATAR_MOTION_WIDTH; x += 1) {
          const sx = x - shiftX
          const val = Math.round(128 + 80 * Math.sin(sx * 0.28) * Math.cos(y * 0.22))
          frame[y * AVATAR_MOTION_WIDTH + x] = Math.max(0, Math.min(255, val))
        }
      }
      return frame
    }
    const f0 = makeFrame(0)
    const f1 = makeFrame(3)
    const delta = flow(f0, f1)
    expect(delta.cut).toBe(false)
    expect(Math.abs(delta.dx)).toBeGreaterThan(1)

    const stream = Readable.from([f0, f1, makeFrame(6)])
    const track = await analyzeMotionStream(stream, 25)
    expect(track.frames).toHaveLength(3)
    expect(track.width).toBe(AVATAR_MOTION_WIDTH)
    expect(track.frames[1]?.action ?? 0).toBeGreaterThan(0)

    // Cut frames are excluded from action normalization so hard cuts never click.
    const black = Buffer.alloc(AVATAR_MOTION_WIDTH * AVATAR_MOTION_HEIGHT, 0)
    const white = Buffer.alloc(AVATAR_MOTION_WIDTH * AVATAR_MOTION_HEIGHT, 255)
    const cutTrack = await analyzeMotionStream(Readable.from([black, white, white]), 25)
    expect(cutTrack.frames[1]?.cut).toBe(true)
    expect(cutTrack.frames[1]?.action).toBe(0)

    // Streaming speech feature extraction produces compact 100 Hz frames.
    const pcm = new Float32Array(16000)
    for (let i = 0; i < pcm.length; i += 1) pcm[i] = 0.4 * Math.sin((2 * Math.PI * 220 * i) / 16000)
    const speechFrames = await analyzeSpeechStream(Readable.from([Buffer.from(pcm.buffer)]), 16000)
    expect(speechFrames.length).toBeGreaterThan(90)
    expect(speechFrames[50]?.f0 ?? 0).toBeGreaterThan(150)
  })

  it('resamples before downscaling only for a single moving clip', () => {
    const request = sampleRequest()
    const graph = (): string => buildAvatarMotionArgs(request, [0, 6], 10).join(' ')
    expect(graph()).toContain('fps=10.0000,trim=end_frame=60,scale=96:54')
    request.segments = [
      { id: 'a', sourceId: 'source-1', sourceStart: 0, sourceEnd: 2 },
      { id: 'b', sourceId: 'source-1', sourceStart: 4, sourceEnd: 8 }
    ]
    expect(graph().match(/scale=96:54/g)).toHaveLength(2)
    expect(graph()).toContain('concat=n=2:v=1:a=0,fps=10.0000,trim=end_frame=60[vout]')
    request.segments = [{ kind: 'freeze', id: 'f', sourceId: 'source-1', sourceTime: 1, duration: 6 }]
    expect(graph()).toContain("select='eq(n,0)',scale=96:54")
    expect(graph()).toContain('trim=end_frame=60[vout]')

    // Intel VAAPI hardware motion decode scales on GPU before hwdownload.
    const vaapiReq = sampleRequest()
    const vaapiArgs = buildAvatarMotionArgs(vaapiReq, [0, 6], 10, '/dev/dri/renderD128')
    expect(vaapiArgs).toEqual(expect.arrayContaining(['-hwaccel', 'vaapi', '-hwaccel_device', '/dev/dri/renderD128', '-hwaccel_output_format', 'vaapi']))
    expect(vaapiArgs).not.toContain('-skip_loop_filter')
    expect(vaapiArgs.join(' ')).toContain('fps=10.0000,trim=end_frame=60,scale_vaapi=w=96:h=54:format=nv12,hwdownload,format=nv12,format=gray,setsar=1[vout]')
  })

  it('builds ffmpeg arguments for timeline audio, motion, and alpha vp9 encoding', async () => {
    const req = sampleRequest()
    const audioArgs = buildAvatarAudioArgs(req, [1, 4])
    expect(audioArgs).toContain('f32le')
    expect(audioArgs).toContain('16000')

    const motionArgs = buildAvatarMotionArgs(req, [1, 4], 25)
    expect(motionArgs).toContain('gray')
    expect(motionArgs.join(' ')).toContain('96:54')

    const encodeArgs = buildAvatarEncodeArgs(512, 512, 30, '/tmp/out.webm')
    expect(encodeArgs).toContain('libvpx-vp9')
    expect(encodeArgs).toContain('yuva420p')
    expect(encodeArgs.join(' ')).toContain('alphamerge')

    clearAvatarAnalysisCache()
    const empty = await analyzeAvatarTimeline(req, [2, 2])
    expect(empty.speechFrames).toEqual([])
    expect(empty.motion.frames).toEqual([])

    // Exercise real audio + motion analysis with speechMode='ai' fallback & narration draft lookup.
    const tmpDir = await mkdtemp(join(tmpdir(), 'otc-avatar-analyze-test-'))
    try {
      const clipPath = join(tmpDir, 'tiny.mp4')
      await execFileAsync(ffmpegPath(), [
        '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=128x72:d=0.3:r=25',
        '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=16000:duration=0.3',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', clipPath
      ])
      const realReq = sampleRequest()
      const srcId = realReq.sources[0]?.id ?? 'source-1'
      if (realReq.sources[0]) realReq.sources[0].metadata.path = clipPath
      realReq.segments = [{ id: 'seg-1', sourceId: srcId, sourceStart: 0, sourceEnd: 0.3 }]
      realReq.overlays = [{
        id: 'nar-1', type: 'audio', name: 'Nar', path: clipPath, start: 0, duration: 0.3,
        zIndex: 1, volume: 1, sourceIn: 0,
        narration: { draftId: '00000000-0000-4000-8000-000000000001', enabled: true }
      }]
      const analyzed = await analyzeAvatarTimeline(realReq, [0, 0.3], 'ai')
      expect(analyzed.speechFrames.length).toBeGreaterThan(10)
      expect(analyzed.motion.frames.length).toBeGreaterThan(2)
    } finally {
      await rm(tmpDir, { recursive: true, force: true })
    }
  })

  it('streams RGBA frames to FFmpeg and produces a real transparent yuva420p WebM', async () => {
    const paths = new SessionPathRegistry()
    const id = await startAvatarEncode({ width: 64, height: 64, fps: 10 })
    const frame = new Uint8Array(64 * 64 * 4)
    for (let i = 0; i < 64 * 64; i += 1) {
      frame[i * 4] = 80
      frame[i * 4 + 1] = 200
      frame[i * 4 + 2] = 140
      frame[i * 4 + 3] = i % 256
    }
    await writeAvatarFrame(id, frame)
    await writeAvatarFrame(id, frame)
    const webmPath = await finishAvatarEncode(id, paths)
    expect(paths.canRead(webmPath)).toBe(true)
    expect(isOwnedAvatarRender(webmPath)).toBe(true)

    const { stdout } = await execFileAsync(ffmpegPath(), [
      '-v', 'error', '-c:v', 'libvpx-vp9', '-i', webmPath,
      '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'
    ], { encoding: 'buffer', maxBuffer: 64 * 64 * 4 * 2 })
    expect(stdout.byteLength).toBe(64 * 64 * 4)
    // Intermediate alpha survives the explicit split/alphamerge VP9 round-trip cleanly.
    let maxDiff = 0
    let sumDiff = 0
    for (let i = 3; i < frame.length; i += 4) {
      const diff = Math.abs((stdout[i] ?? 0) - (frame[i] ?? 0))
      if (diff > maxDiff) maxDiff = diff
      sumDiff += diff
    }
    expect(sumDiff / (frame.length / 4)).toBeLessThan(6)
    expect(maxDiff).toBeLessThan(32)

    const cancelId = await startAvatarEncode({ width: 64, height: 64, fps: 10 })
    await cancelAvatarEncode(cancelId)

    // Synchronous slot reservation enforces the 4-encoder concurrency limit.
    const concurrent = await Promise.allSettled(
      Array.from({ length: 5 }, () => startAvatarEncode({ width: 64, height: 64, fps: 10 }))
    )
    const startedIds = concurrent.filter((r): r is PromiseFulfilledResult<string> => r.status === 'fulfilled').map((r) => r.value)
    expect(startedIds).toHaveLength(4)
    expect(concurrent.filter((r) => r.status === 'rejected')).toHaveLength(1)
    await Promise.all(startedIds.map((encId) => cancelAvatarEncode(encId)))

    // Pinned preview renders survive ordinary export cleanup until force-released.
    expect(pinAvatarRenderPath(webmPath)).toBe(true)
    await releaseAvatarRenderPaths([webmPath])
    expect(isOwnedAvatarRender(webmPath)).toBe(true)
    await releaseAvatarRenderPaths([webmPath], true)
    expect(isOwnedAvatarRender(webmPath)).toBe(false)
    await clearAvatarTempDirectories()
  })
})
