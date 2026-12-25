import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { ExportRequest } from '../types'
import { ffmpegPath } from './binaries'
import { prepareTimelineInputs } from './preview-seek'

vi.mock('electron', () => ({ app: { isPackaged: false } }))
const directory = mkdtempSync(join(tmpdir(), 'otc-freeze-frame-'))
afterAll(() => { rmSync(directory, { recursive: true, force: true }) })

function ffmpeg(args: string[]): Buffer {
  const result = spawnSync(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-y', ...args], { maxBuffer: 1024 ** 2 })
  if (result.status !== 0) throw new Error(result.stderr.toString() || 'ffmpeg failed')
  return result.stdout
}

describe('exported freeze frames', () => {
  it('holds the frame the preview shows at an unaligned freeze time', () => {
    // Frame n has luma 16 + 4n, so the decoded luma names the frame.
    const clip = join(directory, 'numbered.mkv')
    ffmpeg(['-f', 'lavfi', '-i', "color=s=16x16:r=30:d=2,format=gray,geq=lum='16+4*N'", '-c:v', 'ffv1', clip])
    const metadata = { path: clip, name: 'numbered.mkv', size: 1, modifiedAt: 1, width: 16, height: 16, fps: 30, duration: 2,
      videoCodec: 'ffv1', hasAudio: false }
    const request: ExportRequest = { canvas: { width: 16, height: 16, fps: 30, fit: 'contain' }, outputPath: '/out.mp4', overlays: [],
      sources: [{ id: 's', metadata }], segments: [{ kind: 'freeze', id: 'f', sourceId: 's', sourceTime: 1.004, duration: 1 }] }
    const inputs: string[] = []
    prepareTimelineInputs(request, inputs)
    // The preview shows the frame that started at or before 1.004 s: frame 30.
    const frame = ffmpeg([...inputs, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1'])
    expect(frame[0]).toBe(16 + 4 * 30)
  })
})
