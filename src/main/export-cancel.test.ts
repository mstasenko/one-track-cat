import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExportRequest } from '../types'

// Real job manager and face process: the cancel latch lives there. Only the GPU attempts, probes and file system are
// stubbed, and the job manager's stall limit is short.
const fsMocks = vi.hoisted(() => ({
  mkdir: vi.fn(), mkdtemp: vi.fn(), rename: vi.fn(), rm: vi.fn(), stat: vi.fn(), statfs: vi.fn(), writeFile: vi.fn()
}))
const encoderMocks = vi.hoisted(() => ({
  exportEncoders: vi.fn(), softwareEncoder: vi.fn(), integratedDecodeDevice: vi.fn(), probeVaapiSurfaceDecode: vi.fn()
}))
const privilegedMocks = vi.hoisted(() => ({ encodeWithPrivilegedGpu: vi.fn(), encodeWithPrivilegedHybridGpu: vi.fn() }))
const faceMocks = vi.hoisted(() => ({ encodeWithFaces: vi.fn() }))
const transitionMocks = vi.hoisted(() => ({ renderRunnerTransitions: vi.fn() }))
const restrictedNode = vi.hoisted(() => vi.fn())
const spawn = vi.hoisted(() => vi.fn())

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('node:child_process', async (importOriginal) => {
  const replacement = { ...await importOriginal<typeof import('node:child_process')>(), spawn }
  return { ...replacement, default: replacement }
})
vi.mock('node:fs/promises', async (importOriginal) => {
  const replacement = { ...await importOriginal<typeof import('node:fs/promises')>(), ...fsMocks }
  return { ...replacement, default: replacement }
})
vi.mock('./export-encoder', () => encoderMocks)
vi.mock('./face-export', () => faceMocks)
vi.mock('./transition-render', () => transitionMocks)
vi.mock('./intel-device', () => ({ restrictedIntelRenderNode: restrictedNode }))
vi.mock('./privileged-export', () => privilegedMocks)
vi.mock('./face-preview-cache', () => ({ tryReuseFacePreview: vi.fn().mockResolvedValue(false) }))
vi.mock('./preview-timing', () => ({ previewTimelineOffset: vi.fn().mockResolvedValue(undefined) }))
vi.mock('./jobs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./jobs')>()
  return { ...actual, jobs: new actual.JobManager(500) }
})

import { exportVideo } from './exporter'
import { cancelFaceExport, runFacePipeline, runFacePreparation } from './face-process'
import { jobs } from './jobs'

/** The job:cancel handler of index.ts: true tells the dialog that the Cancel was accepted. */
function cancelFromIpc(id: string): boolean {
  const face = cancelFaceExport(id)
  return jobs.cancel(id) || face
}

const encoder = {
  executable: '/usr/bin/ffmpeg', input: [], filterSuffix: '',
  videoLabel: (label: string): string => label, output: ['-c:v', 'libx264']
}
const worker = { executable: '/mock/worker', args: [] }
const request: ExportRequest = {
  canvas: { width: 1280, height: 720, fps: 30, fit: 'contain' },
  sources: [{ id: 'source', metadata: { path: '/input.mp4', name: 'Input', size: 1, modifiedAt: 1, duration: 10,
    width: 1280, height: 720, fps: 30, videoCodec: 'h264', hasAudio: true } }],
  segments: [{ id: 'segment', sourceId: 'source', sourceStart: 0, sourceEnd: 10 }],
  overlays: [], outputPath: '/exports/output.mp4'
}
const blurred: ExportRequest = { ...request, faceBlurs: [{ id: 'face', start: 1, duration: 1, sensitivity: 0.5,
  detail: 'standard', holdSeconds: 0.4, strength: 1, style: 'pixelate' }] }

let jobId = ''
let accepted: boolean | undefined

/** Clicks Cancel once, in a moment when no child process holds the export id. */
function cancelInGap(id: string): void {
  jobId = id
  accepted = cancelFromIpc(id)
}

async function expectCancelledExport(exported: ExportRequest): Promise<void> {
  await expect(exportVideo(exported)).rejects.toThrow('Job cancelled')
  expect(accepted).toBe(true)
  expect(spawn).not.toHaveBeenCalled()
  expect(fsMocks.rename).not.toHaveBeenCalled()
  // The latch ends with the export: a later Cancel of the same id is not accepted.
  expect(cancelFromIpc(jobId)).toBe(false)
}

beforeEach(() => {
  vi.clearAllMocks()
  jobId = ''
  accepted = undefined
  fsMocks.mkdtemp.mockResolvedValue('/exports/.otc-export-test')
  fsMocks.statfs.mockResolvedValue({ bavail: 100_000_000_000, bsize: 1 })
  fsMocks.stat.mockResolvedValue({ dev: 1 })
  for (const mock of [fsMocks.rm, fsMocks.mkdir, fsMocks.rename, fsMocks.writeFile]) mock.mockResolvedValue(undefined)
  encoderMocks.exportEncoders.mockResolvedValue([encoder])
  encoderMocks.softwareEncoder.mockReturnValue(encoder)
  restrictedNode.mockResolvedValue(undefined)
  transitionMocks.renderRunnerTransitions.mockResolvedValue([])
  spawn.mockImplementation(() => { throw new Error('An attempt started after the Cancel') })
})

describe('Cancel between export phases', () => {
  it('ends the export when Cancel comes right after a first-use face-model preparation', async () => {
    faceMocks.encodeWithFaces.mockImplementation(async (...args: unknown[]) => {
      const id = String(args[6])
      // ensureFaceModels: the download reported progress under the export id, then released it.
      await runFacePreparation(id, (_signal, progress) => { progress('Downloading face model: 100%', 1); return Promise.resolve() })
      cancelInGap(id)
      await runFacePipeline([worker, worker], id, 10)
    })

    await expectCancelledExport(blurred)
  })

  it('ends the export when Cancel comes during the encoder probe', async () => {
    transitionMocks.renderRunnerTransitions.mockImplementation(async (_request: unknown, _directory: unknown, id: string) => {
      await runFacePreparation(id, (_signal, progress) => { progress('Drawing transitions', 1); return Promise.resolve() })
      jobId = id
      return []
    })
    encoderMocks.exportEncoders.mockImplementation(() => {
      cancelInGap(jobId)
      return Promise.resolve([encoder])
    })

    await expectCancelledExport(request)
  })

  it('ends a plain restricted-GPU export when Cancel comes between its two GPU attempts', async () => {
    restrictedNode.mockResolvedValue('/dev/dri/renderD130')
    privilegedMocks.encodeWithPrivilegedHybridGpu.mockImplementation((...args: unknown[]) => {
      cancelInGap(String(args[8]))
      return Promise.reject(new Error('GPU codec unavailable'))
    })
    // The raw attempt probes its FFmpeg before its pipeline holds the id; the pipeline start is the real one.
    privilegedMocks.encodeWithPrivilegedGpu.mockImplementation((...args: unknown[]) =>
      runFacePipeline([worker, worker], String(args[6]), 10))

    await expectCancelledExport(request)
    expect(privilegedMocks.encodeWithPrivilegedHybridGpu).toHaveBeenCalledOnce()
  })

  it('keeps a Cancel taken before an upscale span registers its own latch for the export id', () => {
    jobs.registerCancelLatch('upscale-export')
    expect(cancelFromIpc('upscale-export')).toBe(true)
    jobs.registerCancelLatch('upscale-export', () => undefined)
    // Detaching only the span marker callback (as upscale-spans.ts finally does) preserves Cancel for fallback.
    jobs.registerCancelLatch('upscale-export')

    expect(jobs.isCancelled('upscale-export')).toBe(true)
    jobs.clearCancelLatch('upscale-export')
  })

  it('still finishes an export nobody cancelled', async () => {
    const { spawn: real } = await vi.importActual<typeof import('node:child_process')>('node:child_process')
    spawn.mockImplementation((_executable: string, _args: string[], options: object) => real('/bin/true', [], options))

    await exportVideo(request)

    expect(spawn).toHaveBeenCalledOnce()
    expect(fsMocks.rename).toHaveBeenCalledOnce()
  })
})

describe('FFmpeg stall', () => {
  it('fails the export and removes its temporary output, as any failed encode does', async () => {
    const { spawn: real } = await vi.importActual<typeof import('node:child_process')>('node:child_process')
    // One progress block, then the same one again and again, as a hung FFmpeg prints it, for at most a minute.
    const hung = "setInterval(() => process.stdout.write('out_time_us=100000\\nprogress=continue\\n'), 100); setTimeout(() => process.exit(0), 60000)"
    spawn.mockImplementation((_executable: string, _args: string[], options: object) => real(process.execPath, ['-e', hung], options))

    await expect(exportVideo(request)).rejects.toThrow('Media processing made no progress for too long and was stopped')

    expect(spawn).toHaveBeenCalledOnce()
    expect(fsMocks.rename).not.toHaveBeenCalled()
    expect(fsMocks.rm).toHaveBeenCalledWith(expect.stringMatching(/^\/exports\/\.otc-export-test\/\..*\.otc\.mp4$/), { force: true })
    expect(fsMocks.rm).toHaveBeenCalledWith('/exports/.otc-export-test', { recursive: true, force: true })
    expect(jobs.hasActiveJobs()).toBe(false)
  })
})
