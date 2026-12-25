import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AvatarAiSpeechTrack } from '../avatar-types'
import type { ExportRequest } from '../types'
import { ffmpegPath } from './binaries'

const mock = vi.hoisted(() => ({ worker: vi.fn() }))
vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => '/tmp' } }))
vi.mock('./avatar-models', () => ({
  defaultAvatarModelsRoot: () => '/models', findAvatarAiRuntimePack: () => Promise.resolve('/pack'),
  getAvatarAiStatus: () => Promise.resolve({ runtimeAvailable: true, modelsInstalled: true, separatorAvailable: false }),
  voiceSeparatorModelPath: () => '/separator.xml'
}))
vi.mock('./avatar-ai-worker', () => ({ runAvatarAiWorker: mock.worker }))
vi.mock('./export-encoder', async (importOriginal) => ({
  ...await importOriginal<typeof import('./export-encoder')>(), accessibleIntelDecodeDevices: () => Promise.resolve([])
}))
import { analyzeAvatarTimeline, clearAvatarAnalysisCache } from './avatar-analysis'

let directory = ''
afterEach(async () => { clearAvatarAnalysisCache(); await rm(directory, { recursive: true, force: true }) })

describe('AI avatar speech analysis', () => {
  it('retries the AI worker on the next Apply after it failed', async () => {
    directory = await mkdtemp(join(tmpdir(), 'otc-avatar-retry-'))
    const clip = join(directory, 'clip.mp4')
    await promisify(execFile)(ffmpegPath(), ['-y', '-f', 'lavfi', '-i', 'color=c=blue:s=128x72:d=0.3:r=25',
      '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=16000:duration=0.3',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', clip])
    const request: ExportRequest = { canvas: { width: 128, height: 72, fps: 25, fit: 'contain' }, outputPath: '/out.mp4', overlays: [],
      sources: [{ id: 's', metadata: { path: clip, name: 'clip.mp4', size: 1, modifiedAt: 1, duration: 0.3, width: 128, height: 72,
        fps: 25, videoCodec: 'h264', hasAudio: true } }], segments: [{ id: 'v', sourceId: 's', sourceStart: 0, sourceEnd: 0.3 }] }
    const track = { frameRate: 50, hardware: 'CPU', separated: false, vad: [], seal: [], open: [], spread: [], round: [],
      hap: [], ang: [], sad: [], swearSpans: [] } satisfies AvatarAiSpeechTrack
    mock.worker.mockRejectedValueOnce(new Error('GPU compile failed')).mockResolvedValueOnce(track)

    expect((await analyzeAvatarTimeline(request, [0, 0.3], 'ai')).aiTrack).toBeUndefined()
    expect(await analyzeAvatarTimeline(request, [0, 0.3], 'ai')).toMatchObject({ aiTrack: track, speechTier: 'ai-precision' })
    expect(mock.worker).toHaveBeenCalledTimes(2)
  })
})
