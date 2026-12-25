import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExportRequest } from '../types'
import { FaceAuthorizationError } from './face-process'

const fsMocks = vi.hoisted(() => ({
  mkdir: vi.fn(), mkdtemp: vi.fn(), rename: vi.fn(), rm: vi.fn(), stat: vi.fn(), statfs: vi.fn(), writeFile: vi.fn()
}))
const encoderMocks = vi.hoisted(() => ({
  exportEncoders: vi.fn(), softwareEncoder: vi.fn(), integratedDecodeDevice: vi.fn(), probeVaapiSurfaceDecode: vi.fn()
}))
const privilegedMocks = vi.hoisted(() => ({ encodeWithPrivilegedGpu: vi.fn(), encodeWithPrivilegedHybridGpu: vi.fn() }))
const jobMocks = vi.hoisted(() => ({ run: vi.fn() }))
const restrictedNode = vi.hoisted(() => vi.fn())

vi.mock('node:fs/promises', async (importOriginal) => {
  const replacement = { ...await importOriginal<typeof import('node:fs/promises')>(), ...fsMocks }
  return { ...replacement, default: replacement }
})
vi.mock('./export-encoder', () => encoderMocks)
vi.mock('./face-export', () => ({ encodeWithFaces: vi.fn() }))
vi.mock('./intel-device', () => ({ restrictedIntelRenderNode: restrictedNode }))
vi.mock('./jobs', () => ({ jobs: jobMocks }))
vi.mock('./privileged-export', () => privilegedMocks)
vi.mock('./face-preview-cache', () => ({ tryReuseFacePreview: vi.fn().mockResolvedValue(false) }))
vi.mock('./preview-timing', () => ({ previewTimelineOffset: vi.fn().mockResolvedValue(undefined) }))

import { exportVideo } from './exporter'

const encoder = {
  executable: '/usr/bin/ffmpeg', input: [], filterSuffix: '',
  videoLabel: (label: string): string => label, output: ['-c:v', 'libx264']
}
const request: ExportRequest = {
  canvas: { width: 1280, height: 720, fps: 30, fit: 'contain' },
  sources: [{ id: 'source', metadata: { path: '/input.mp4', name: 'Input', size: 1, modifiedAt: 1, duration: 10,
    width: 1280, height: 720, fps: 30, videoCodec: 'h264', hasAudio: true } }],
  segments: [{ id: 'segment', sourceId: 'source', sourceStart: 0, sourceEnd: 10 }],
  overlays: [], outputPath: '/exports/output.mp4'
}
// A caption bitmap without its size keeps the timeline off the hybrid VAAPI graph (focus zooms no longer do),
// so only the raw privileged attempt runs.
const rawOnly: ExportRequest = { ...request, overlays: [{
  id: 'caption', type: 'text', name: 'Caption', start: 1, duration: 2, zIndex: 1, x: 0.1, y: 0.1, width: 0.3, height: 0.2,
  opacity: 1, text: 'Hi', fontFamily: 'sans-serif', fontSize: 24, color: '#fff', outlineColor: '#000',
  outlineWidth: 1, shadow: false, align: 'left',
  renderedTextBitmap: { dataUrl: 'data:image/png;base64,AA==', x: 0, y: 0, anchorX: 0, anchorY: 0 }
}] }
const declined = (): FaceAuthorizationError =>
  new FaceAuthorizationError('GPU worker authorization was denied, cancelled, or unavailable')

function expectCpuFallback(): void {
  expect(jobMocks.run).toHaveBeenCalledWith('/usr/bin/ffmpeg', expect.arrayContaining(['-c:v', 'libx264']), 'export', 10,
    expect.any(String), 'GPU authorization or encoding unavailable; using CPU', { phase: 'encoding', hardwareLabel: 'CPU' })
  expect(fsMocks.rename).toHaveBeenCalledOnce()
}

beforeEach(() => {
  vi.clearAllMocks()
  fsMocks.mkdtemp.mockResolvedValue('/exports/.otc-export-test')
  fsMocks.statfs.mockResolvedValue({ bavail: 100_000_000_000, bsize: 1 })
  fsMocks.stat.mockResolvedValue({ dev: 1 })
  for (const mock of [fsMocks.rm, fsMocks.mkdir, fsMocks.rename, fsMocks.writeFile, jobMocks.run]) mock.mockResolvedValue(undefined)
  encoderMocks.exportEncoders.mockResolvedValue([encoder])
  encoderMocks.softwareEncoder.mockReturnValue(encoder)
  restrictedNode.mockResolvedValue('/dev/dri/renderD130')
  for (const mock of Object.values(privilegedMocks)) mock.mockReset().mockResolvedValue(undefined)
})

describe('restricted GPU export without authorization', () => {
  it('asks once and encodes on the CPU when the hybrid prompt is declined', async () => {
    privilegedMocks.encodeWithPrivilegedHybridGpu.mockRejectedValue(declined())

    await exportVideo(request)

    expect(privilegedMocks.encodeWithPrivilegedHybridGpu).toHaveBeenCalledOnce()
    expect(privilegedMocks.encodeWithPrivilegedGpu).not.toHaveBeenCalled()
    expectCpuFallback()
  })

  it('encodes on the CPU when the raw-pipe prompt is declined', async () => {
    privilegedMocks.encodeWithPrivilegedGpu.mockRejectedValue(declined())

    await exportVideo(rawOnly)

    expect(privilegedMocks.encodeWithPrivilegedHybridGpu).not.toHaveBeenCalled()
    expectCpuFallback()
  })

  it('falls back when a GPU error only quotes a path containing "cancelled"', async () => {
    privilegedMocks.encodeWithPrivilegedGpu.mockRejectedValue(new Error('/media/cancelled/input.mp4: Invalid data found'))

    await exportVideo(rawOnly)

    expectCpuFallback()
  })

  it('still stops at a real cancellation', async () => {
    privilegedMocks.encodeWithPrivilegedHybridGpu.mockRejectedValue(new Error('Job cancelled'))

    await expect(exportVideo(request)).rejects.toThrow('Job cancelled')

    expect(privilegedMocks.encodeWithPrivilegedGpu).not.toHaveBeenCalled()
    expect(jobMocks.run).not.toHaveBeenCalled()
  })
})

describe('restricted GPU range preview', () => {
  it('renders a range through the trimmed raw graph, not the whole-timeline hybrid graph', async () => {
    // The blur lies outside the range, so the range has no face work and takes the plain restricted route.
    const blurredEarly: ExportRequest = { ...request, faceBlurs: [{ id: 'face', start: 1, duration: 1, sensitivity: 0.5,
      detail: 'standard', holdSeconds: 0.4, strength: 1, style: 'pixelate' }] }

    await exportVideo(blurredEarly, [6, 8])

    expect(privilegedMocks.encodeWithPrivilegedHybridGpu).not.toHaveBeenCalled()
    const filter = privilegedMocks.encodeWithPrivilegedGpu.mock.calls[0]?.[2] as { videoLabel?: string } | undefined
    expect(filter?.videoLabel).toBe('previewv')
  })
})

describe('export disk preflight', () => {
  const hour: ExportRequest = {
    ...request,
    sources: request.sources.map((source) => ({ ...source, metadata: { ...source.metadata, duration: 3600 } })),
    segments: [{ id: 'segment', sourceId: 'source', sourceStart: 0, sourceEnd: 3600 }]
  }
  const blurred: ExportRequest = { ...hour, faceBlurs: [{ id: 'face', start: 10, duration: 10, sensitivity: 0.5,
    detail: 'standard', holdSeconds: 0.4, strength: 1, style: 'pixelate' }] }

  beforeEach(() => fsMocks.statfs.mockResolvedValue({ bavail: 2 * 1024 ** 3, bsize: 1 }))

  it('asks only for the space of the rendered range of a long timeline', async () => {
    await expect(exportVideo(blurred, [10, 20])).resolves.toBeUndefined()
    await expect(exportVideo(hour, [10, 20])).resolves.toBeUndefined()
    expect(fsMocks.rename).toHaveBeenCalledTimes(2)
  })

  it('still asks for the whole timeline when exporting all of it', async () => {
    await expect(exportVideo(blurred)).rejects.toThrow('Not enough free disk space')
  })
})
