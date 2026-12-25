import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { ExportRequest, Overlay } from '../types'
import { ffmpegPath } from './binaries'
import { buildFilterGraph, prepareTimelineInputs } from './exporter'
import { buildHybridAudioOnlyFilterGraph } from './vaapi-filter-graph'

vi.mock('electron', () => ({ app: { isPackaged: false }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./jobs', () => ({ jobs: { run: vi.fn() } }))
vi.mock('./intel-device', () => ({ restrictedIntelRenderNode: vi.fn().mockResolvedValue(undefined) }))
vi.mock('./privileged-export', () => ({ encodeWithPrivilegedGpu: vi.fn() }))
vi.mock('./face-export', () => ({ encodeWithFaces: vi.fn() }))
vi.mock('./face-preview-cache', () => ({ tryReuseFacePreview: vi.fn().mockResolvedValue(false) }))

const directory = mkdtempSync(join(tmpdir(), 'otc-late-audio-'))
afterAll(() => { rmSync(directory, { recursive: true, force: true }) })

function ffmpeg(args: string[]): void {
  const result = spawnSync(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-y', ...args], { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(result.stderr || 'ffmpeg failed')
}

/** Output time of the first sample louder than 0.1, on the CPU graph or on the audio graph of the VAAPI paths. */
function burstTime(request: ExportRequest, hybridAudio = false): number {
  const inputs: string[] = []
  const prepared = prepareTimelineInputs(request, inputs)
  const overlays = request.overlays.map((overlay, offset) => {
    inputs.push('-i', 'path' in overlay ? overlay.path : '')
    return { overlay, index: prepared.sources.length + offset }
  })
  const output = join(directory, 'audio.f32')
  if (hybridAudio) {
    const graph = buildHybridAudioOnlyFilterGraph(prepared, overlays)
    ffmpeg([...inputs, '-filter_complex', graph.graph, '-map', `[${graph.audioLabel}]`, '-ac', '1', '-ar', '48000', '-f', 'f32le', output])
  } else {
    const graph = buildFilterGraph(prepared, overlays)
    ffmpeg([...inputs, '-filter_complex', graph.graph, '-map', `[${graph.videoLabel}]`, '-f', 'null', '-',
      '-map', `[${graph.audioLabel}]`, '-ac', '1', '-ar', '48000', '-f', 'f32le', output])
  }
  const bytes = readFileSync(output)
  const samples = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4)
  return samples.findIndex((value) => Math.abs(value) > 0.1) / 48000
}

describe('exported audio of a source whose audio starts late', () => {
  // 4 s of video; the audio track starts 0.8 s in and has a tone from its own 1.0 s, so at source time 1.8 s.
  const source = join(directory, 'late.mkv')
  ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=s=64x36:r=30:d=4', '-itsoffset', '0.8', '-f', 'lavfi', '-i',
    "aevalsrc='0.5*sin(2*PI*440*t)*gte(t,1)':s=48000:d=3.2", '-map', '0:v', '-map', '1:a', '-c:v', 'ffv1', '-c:a', 'pcm_s16le', source])
  const metadata = { path: source, name: 'late.mkv', size: 1, modifiedAt: 1, width: 64, height: 36, fps: 30, duration: 4,
    videoCodec: 'ffv1', hasAudio: true }
  const request = (segments: ExportRequest['segments']): ExportRequest => ({ canvas: { width: 64, height: 36, fps: 30, fit: 'contain' },
    outputPath: '/out.mp4', overlays: [], sources: [{ id: 's', metadata }], segments })

  it('keeps the audio where it is in the source', () => {
    expect(burstTime(request([{ id: 'v', sourceId: 's', sourceStart: 0, sourceEnd: 4 }]))).toBeCloseTo(1.8, 1)
  })

  it('keeps the audio in place after a cut before the audio starts', () => {
    expect(burstTime(request([{ id: 'a', sourceId: 's', sourceStart: 0, sourceEnd: 0.5 },
      { id: 'b', sourceId: 's', sourceStart: 0.5, sourceEnd: 4 }]))).toBeCloseTo(1.8, 1)
  })

  // The same file as an audible clip over a silent base: its tone is 1.8 s into the clip, minus what the clip trims off.
  it.each([[0, 2.3], [0.3, 2.0], [1.2, 1.1]])('keeps the audio of a clip trimmed by %f s in place', (sourceIn, expected) => {
    const clip: Overlay = {
      id: 'clip', type: 'video', name: 'clip', path: source, start: 0.5, duration: 3.5 - sourceIn, zIndex: 1, x: 0, y: 0, width: 0.5,
      height: 0.5, opacity: 1, loop: false, audioEnabled: true, hasAudio: true, volume: 1, sourceIn, sourceDuration: 4,
      duckGameAudio: false, gameAudioLevel: 0.5
    }
    const silent = { ...request([{ id: 'v', sourceId: 's', sourceStart: 0, sourceEnd: 4 }]), overlays: [clip] }
    silent.sources = [{ id: 's', metadata: { ...metadata, hasAudio: false } }]
    expect(burstTime(silent)).toBeCloseTo(expected, 1)
    expect(burstTime(silent, true)).toBeCloseTo(expected, 1)
  })
})
