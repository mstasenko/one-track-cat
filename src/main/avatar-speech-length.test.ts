import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import type { ExportRequest } from '../types'
import { analyzeSpeechStream } from './avatar-speech-stream'
import { buildAvatarAudioArgs } from './avatar-analysis'
import { ffmpegPath } from './binaries'

vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => '/tmp' } }))

describe('avatar speech frames', () => {
  it('cover a span longer than 30 minutes up to its end', async () => {
    const second = Buffer.alloc(16000 * 4)
    function* minutes(count: number): Generator<Buffer> { for (let index = 0; index < count * 60; index++) yield second }
    const frames = await analyzeSpeechStream(Readable.from(minutes(31)), 16000)
    expect(frames).toHaveLength(186_000)
    expect(frames.at(-1)?.time).toBeCloseTo(1859.99, 5)
  }, 120_000)

  it('forwards raw PCM chunks through onChunk in order while awaiting backpressure', async () => {
    const chunks = [Buffer.alloc(1600, 1), Buffer.alloc(1600, 2), Buffer.alloc(1600, 3)]
    const order: number[] = []
    let active = 0
    let maxActive = 0
    await analyzeSpeechStream(Readable.from(chunks), 16000, undefined, async (chunk) => {
      active += 1
      maxActive = Math.max(maxActive, active)
      await new Promise((resolve) => setTimeout(resolve, 5))
      order.push(chunk[0] ?? -1)
      active -= 1
    })
    expect(order).toEqual([1, 2, 3])
    expect(maxActive).toBe(1)
  })

  it('keep a late-starting audio track at its place in the source', () => {
    const directory = mkdtempSync(join(tmpdir(), 'otc-avatar-late-'))
    try {
      // Video from 0 s, audio from 0.8 s with a tone from its own 1.0 s, so at source time 1.8 s.
      const late = join(directory, 'late.mkv')
      const encoded = spawnSync(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=64x36:r=30:d=4',
        '-itsoffset', '0.8', '-f', 'lavfi', '-i', "aevalsrc='0.5*sin(2*PI*440*t)*gte(t,1)':s=48000:d=3.2",
        '-map', '0:v', '-map', '1:a', '-c:v', 'ffv1', '-c:a', 'pcm_s16le', late])
      expect(encoded.status).toBe(0)
      const metadata = { path: late, name: 'late.mkv', size: 1, modifiedAt: 1, width: 64, height: 36, fps: 30, duration: 4,
        videoCodec: 'ffv1', hasAudio: true }
      const request: ExportRequest = { canvas: { width: 64, height: 36, fps: 30, fit: 'contain' }, outputPath: '/out.mp4', overlays: [],
        sources: [{ id: 's', metadata }], segments: [{ id: 'a', sourceId: 's', sourceStart: 0, sourceEnd: 0.5 },
          { id: 'b', sourceId: 's', sourceStart: 0.5, sourceEnd: 4 }] }
      const result = spawnSync(ffmpegPath(), buildAvatarAudioArgs(request, [0, 4]), { maxBuffer: 16 * 1024 ** 2 })
      expect(result.status, result.stderr.toString()).toBe(0)
      const pcm = new Float32Array(Uint8Array.from(result.stdout).buffer)
      expect(pcm.findIndex((value) => Math.abs(value) > 0.1) / 16000).toBeCloseTo(1.8, 1)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})
