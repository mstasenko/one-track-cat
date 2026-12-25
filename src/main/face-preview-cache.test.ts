import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExportRequest } from '../types'

const mocks = vi.hoisted(() => ({ requireFacePack: vi.fn(), jobsRun: vi.fn(), userData: '', ffmpeg: '' }))
vi.mock('electron', () => ({ app: { getPath: () => mocks.userData } }))
vi.mock('./face-pack', () => ({ requireFacePack: mocks.requireFacePack }))
vi.mock('./binaries', () => ({ ffmpegPath: () => mocks.ffmpeg }))
vi.mock('./jobs', () => ({ jobs: { run: mocks.jobsRun } }))

import { clearFaceDetectionCache, prepareFaceDetectionCache } from './face-detection-cache'
import {
  clearFacePreview,
  loadFacePreview,
  rememberFacePreview,
  rememberFacePreviewRange,
  snapshotFacePreview,
  snapshotFacePreviewRange,
  tryReuseFacePreview
} from './face-preview-cache'

let directory: string
let source: string
let overlay: string
let preview: string
let request: ExportRequest

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'otc-face-preview-cache-'))
  mocks.userData = directory
  source = join(directory, 'source.mp4')
  overlay = join(directory, 'overlay.png')
  preview = join(directory, 'preview.mp4')
  mocks.ffmpeg = join(directory, 'ffmpeg')
  for (const path of [source, overlay, preview, mocks.ffmpeg]) await writeFile(path, `${path}\n`)
  const pack = {
    executable: join(directory, 'otc-face-blur'),
    model: join(directory, 'model.xml')
  }
  await writeFile(join(directory, 'manifest.json'), '{"format":1}')
  await writeFile(pack.model, 'model')
  await writeFile(join(directory, 'model.bin'), 'weights')
  await writeFile(pack.executable, 'launcher')
  await writeFile(join(directory, 'otc-face-blur.bin'), 'worker')
  mocks.requireFacePack.mockResolvedValue(pack)
  mocks.jobsRun.mockResolvedValue(undefined)
  mocks.jobsRun.mockClear()
  request = {
    canvas: { width: 64, height: 64, fps: 30, fit: 'contain' },
    sources: [{ metadata: { path: source } }],
    segments: [],
    overlays: [{ type: 'image', path: overlay }],
    outputPath: join(directory, 'destination.mp4'),
    faceBlurs: [{ id: 'face', start: 0, duration: 1, sensitivity: 0.7, detail: 'small', holdSeconds: 0, strength: 1, style: 'blur' }]
  } as unknown as ExportRequest
  clearFacePreview()
  clearFaceDetectionCache()
})

afterEach(async () => {
  clearFacePreview()
  clearFaceDetectionCache()
  await rm(directory, { recursive: true, force: true })
})

describe('completed face preview cache', () => {
  it('keys downloaded models by their catalog before and after first-use installation', async () => {
    const catalog = join(directory, 'sources.json')
    await writeFile(catalog, 'pinned models v1')
    mocks.requireFacePack.mockResolvedValue({ executable: join(directory, 'otc-face-blur'), catalog })
    const key = await snapshotFacePreview(request)
    expect(key).toBeTruthy()
    await rm(join(directory, 'model.bin'))
    await rm(join(directory, 'model.xml'))
    expect(await snapshotFacePreview(request)).toBe(key)
    await writeFile(catalog, 'pinned models v2')
    expect(await snapshotFacePreview(request)).not.toBe(key)
  })
  it('keys legacy close-ups by their effective ramp duration', async () => {
    const effect = { id: 'zoom', start: 0, duration: 1, zoom: 2 as const, focusX: 0.5, focusY: 0.5 }
    const key = await snapshotFacePreview({ ...request, focusZooms: [effect] })
    expect(key).toBeTruthy()
    expect(await snapshotFacePreview({ ...request, focusZooms: [{ ...effect, transitionDuration: 0.5 }] })).toBe(key)
    expect(await snapshotFacePreview({ ...request, focusZooms: [{ ...effect, transitionDuration: 0.18 }] })).not.toBe(key)
  })

  it('persists a bounded stamped range and reloads it after a module reset', async () => {
    const output = join(directory, 'face-preview', 'preview.mp4')
    await mkdir(join(directory, 'face-preview'), { recursive: true })
    await writeFile(output, 'rendered-preview')
    const key = await snapshotFacePreview(request)
    if (!key) throw new Error('expected a preview key')
    await rememberFacePreview(key, output, [1, 2])
    const sidecar = JSON.parse(await readFile(join(directory, 'face-preview', 'preview.json'), 'utf8')) as Record<string, unknown>
    expect(sidecar.version).toBe(1)
    expect(sidecar.key).toBe(key)
    expect(sidecar.range).toEqual([1, 2])
    expect(sidecar.encodingPolicy).toBe(5)
    clearFacePreview()

    vi.resetModules()
    const freshCache = await import('./face-preview-cache')
    await expect(freshCache.loadFacePreview(key, output)).resolves.toEqual(expect.objectContaining({
      key, range: [1, 2], encodingPolicy: 5
    }))
  })

  it.skipIf(process.platform === 'win32')('writes private permissions for full and range preview sidecars', async () => {
    const fullOutput = join(directory, 'face-preview', 'preview.mp4')
    const rangeOutput = join(directory, 'face-preview', 'preview-0-30.mp4')
    await mkdir(join(directory, 'face-preview'), { recursive: true })
    await writeFile(fullOutput, 'full-preview')
    await writeFile(rangeOutput, 'range-preview')

    await rememberFacePreview('full-key', fullOutput, [0, 1])
    await rememberFacePreviewRange('range-key', rangeOutput, [0, 1])

    const fullMetadata = await stat(join(directory, 'face-preview', 'preview.json'))
    const rangeMetadata = await stat(join(directory, 'face-preview', 'preview-0-30.json'))
    expect(fullMetadata.mode & 0o777).toBe(0o600)
    expect(rangeMetadata.mode & 0o777).toBe(0o600)
  })

  it('persists a range sidecar stamped against its immutable file and ignores disjoint effects', async () => {
    const output = join(directory, 'face-preview', 'preview-0-30.mp4')
    await mkdir(join(directory, 'face-preview'), { recursive: true })
    await writeFile(output, 'range-preview')
    const fullRequest = {
      ...request,
      segments: [{ id: 'segment', sourceId: 'source', sourceStart: 0, sourceEnd: 10 }],
      faceBlurs: [
        request.faceBlurs?.[0],
        { ...request.faceBlurs?.[0], id: 'disjoint', start: 6, duration: 1 }
      ]
    } as ExportRequest
    const firstOnly = { ...fullRequest, faceBlurs: [fullRequest.faceBlurs?.[0]] } as ExportRequest
    const key = await snapshotFacePreviewRange(firstOnly, [0, 1])
    const disjointKey = await snapshotFacePreviewRange(fullRequest, [0, 1])
    if (!key || !disjointKey) throw new Error('expected range preview keys')
    expect(disjointKey).toBe(key)
    const withDisjointOverlay = {
      ...firstOnly,
      overlays: [
        ...firstOnly.overlays,
        { id: 'off-range', type: 'image', path: overlay, start: 5, duration: 2 }
      ]
    } as ExportRequest
    expect(await snapshotFacePreviewRange(withDisjointOverlay, [0, 1])).toBe(key)
    await rememberFacePreviewRange(key, output, [0, 1])

    vi.resetModules()
    const freshCache = await import('./face-preview-cache')
    await expect(freshCache.loadFacePreviewRange(key, output)).resolves.toEqual(expect.objectContaining({
      key, range: [0, 1], encodingPolicy: 5
    }))
  })

  it('reuses a current-policy persisted preview after a module reset', async () => {
    const output = join(directory, 'face-preview', 'preview.mp4')
    await mkdir(join(directory, 'face-preview'), { recursive: true })
    await writeFile(output, 'rendered-preview')
    const fullRequest = {
      ...request,
      segments: [{ id: 'segment', sourceId: 'source', sourceStart: 0, sourceEnd: 10 }]
    } as ExportRequest
    const key = await snapshotFacePreview(fullRequest)
    if (!key) throw new Error('expected a preview key')
    await rememberFacePreview(key, output, [0, 10])
    clearFacePreview()

    vi.resetModules()
    const freshCache = await import('./face-preview-cache')
    mocks.requireFacePack.mockClear()
    await expect(freshCache.tryReuseFacePreview(fullRequest, join(directory, 'output.mp4'), 'current-policy', 10)).resolves.toBe(true)
    expect(mocks.requireFacePack).toHaveBeenCalledTimes(2)
    expect(mocks.jobsRun).toHaveBeenCalledTimes(1)
  })

  it('neither restores nor reuses a preview written before the freeze-frame seek fix (ce6d974 key)', async () => {
    const output = join(directory, 'face-preview', 'preview.mp4')
    await mkdir(join(directory, 'face-preview'), { recursive: true })
    await writeFile(output, 'ce6d974-preview')
    const fullRequest = { ...request, segments: [{ id: 'freeze', kind: 'freeze', sourceId: 'source', sourceTime: 2, duration: 2 }] } as ExportRequest
    // ce6d974 hashed the request without outputPath and the sorted input stamps, with no producer revision.
    const inputs = [source, overlay, ...['manifest.json', 'model.xml', 'model.bin', 'otc-face-blur', 'otc-face-blur.bin'].map((name) => join(directory, name))]
    const stamps = await Promise.all(inputs.sort().map(async (path) => {
      const { size, mtimeMs, ctimeMs, ino, dev } = await stat(path)
      return { path, stamp: { size, mtimeMs, ctimeMs, ino, dev } }
    }))
    const oldKey = createHash('sha256').update(JSON.stringify({ ...fullRequest, outputPath: undefined })).update(JSON.stringify(stamps)).digest('hex')
    await rememberFacePreview(oldKey, output, [0, 2])
    clearFacePreview()
    await expect(loadFacePreview(oldKey, output)).resolves.toEqual(expect.objectContaining({ key: oldKey, range: [0, 2] }))
    clearFacePreview()
    const key = await snapshotFacePreview(fullRequest)
    expect(key).not.toBe(oldKey)
    await expect(loadFacePreview(key ?? '', output)).resolves.toBeUndefined()
    await expect(tryReuseFacePreview(fullRequest, join(directory, 'output.mp4'), 'old-revision', 2)).resolves.toBe(false)
    expect(mocks.jobsRun).not.toHaveBeenCalled()
  })

  it('keys a request by the runner joins it drew, not by the per-job scratch files they were drawn into', async () => {
    const drawn = (job: string): ExportRequest => ({ ...request, renderedTransitions: [{ segmentId: 'b', path: join(directory, job, 'transition-1.mkv') }] })
    const key = await snapshotFacePreview(drawn('job-1'))
    expect(key).toBeTruthy()
    expect(await snapshotFacePreview(drawn('job-2'))).toBe(key)
    // A range preview that skips the join draws the fallback fade where the export draws the runner effect.
    expect(await snapshotFacePreview(request)).not.toBe(key)
  })

  it('reuses detections across exports and keeps the complete record when a later attempt fails part way', async () => {
    const drawn = (job: string): ExportRequest => ({
      ...request,
      segments: [
        { id: 'a', sourceId: 'source', sourceStart: 0, sourceEnd: 0.5 },
        { id: 'b', sourceId: 'source', sourceStart: 0.5, sourceEnd: 1, transition: { effect: 'blinds', duration: 0.2 } }
      ],
      renderedTransitions: [{ segmentId: 'b', path: join(directory, `.otc-export-${job}`, 'transition-1.mkv') }]
    })
    const rows = (count: number): string[] => Array.from({ length: count }, (_, frame) => `RCFACE1 ${frame} 0\n`)
    const first = await prepareFaceDetectionCache(drawn('job-1'), 0)
    await first.onWorkerStderr?.(Readable.from(rows(30)))
    await first.commit()
    await first.cleanup()

    const second = await prepareFaceDetectionCache(drawn('job-2'), 0)
    expect(second.workerArgs[0]).toBe('--detections-cache')
    expect(second.hasCompleteDetections).toBe(true)
    await second.onWorkerStderr?.(Readable.from(rows(5)))
    await second.commit('retry')
    await second.cleanup()

    const third = await prepareFaceDetectionCache(drawn('job-3'), 0)
    expect(third.hasCompleteDetections).toBe(true)
    await third.cleanup()
  })

  it.each([undefined, 1, 3, 4] as const)('loads an old persisted preview for restore but does not reuse it for export (%s)', async (legacyPolicy) => {
    const output = join(directory, 'face-preview', 'preview.mp4')
    const metadata = join(directory, 'face-preview', 'preview.json')
    await mkdir(join(directory, 'face-preview'), { recursive: true })
    await writeFile(output, 'legacy-preview')
    const fullRequest = {
      ...request,
      segments: [{ id: 'segment', sourceId: 'source', sourceStart: 0, sourceEnd: 10 }]
    } as ExportRequest
    const key = await snapshotFacePreview(fullRequest)
    if (!key) throw new Error('expected a preview key')
    await rememberFacePreview(key, output, [0, 10])
    const legacyRecord = JSON.parse(await readFile(metadata, 'utf8')) as Record<string, unknown>
    legacyRecord.encodingPolicy = legacyPolicy
    await writeFile(metadata, JSON.stringify(legacyRecord))
    clearFacePreview()

    const restored = await loadFacePreview(key, output)
    expect(restored).toEqual(expect.objectContaining({ key, range: [0, 10] }))
    expect(restored?.encodingPolicy).toBe(legacyPolicy)
    await expect(tryReuseFacePreview(fullRequest, join(directory, 'output.mp4'), 'legacy-policy', 10)).resolves.toBe(false)
    expect(mocks.jobsRun).not.toHaveBeenCalled()
  })

  it('hashes settings and all input/pack stamps while ignoring outputPath', async () => {
    const key = await snapshotFacePreview(request)
    expect(key).toMatch(/^[0-9a-f]{64}$/)
    expect(await snapshotFacePreview({ ...request, outputPath: join(directory, 'other.mp4') })).toBe(key)
    const effect = request.faceBlurs?.[0]
    if (!effect) throw new Error('expected a face effect')
    expect(await snapshotFacePreview({ ...request, faceBlurs: [{ ...effect, style: 'mask' }] })).not.toBe(key)
    await writeFile(source, 'changed source')
    const sourceKey = await snapshotFacePreview(request)
    expect(sourceKey).not.toBe(key)
    await writeFile(overlay, 'changed overlay')
    const overlayKey = await snapshotFacePreview(request)
    expect(overlayKey).not.toBe(sourceKey)
    for (const name of ['manifest.json', 'model.xml', 'model.bin', 'otc-face-blur', 'otc-face-blur.bin']) {
      const before = await snapshotFacePreview(request)
      await writeFile(join(directory, name), `changed ${name}`)
      expect(await snapshotFacePreview(request)).not.toBe(before)
    }
  })

  it('reuses a matching preview through one copy remux', async () => {
    const key = await snapshotFacePreview(request)
    if (!key) throw new Error('expected a preview key')
    await rememberFacePreview(key, preview)
    await expect(tryReuseFacePreview(request, join(directory, 'output.mp4'), 'reuse', 1)).resolves.toBe(true)
    expect(mocks.jobsRun).toHaveBeenCalledWith(
      mocks.ffmpeg, expect.arrayContaining([
        '-i', preview, '-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy',
        '-map_metadata:g', '-1', '-map_metadata:s', '-1', '-map_chapters', '-1'
      ]),
      'export', 1, 'reuse', 'Reusing completed face preview', { phase: 'finalizing' }
    )
  })

  it('invalidates missing or replaced preview output and does not reuse after a failed render', async () => {
    const key = await snapshotFacePreview(request)
    if (!key) throw new Error('expected a preview key')
    await rememberFacePreview(key, preview)
    await rm(preview)
    await expect(tryReuseFacePreview(request, join(directory, 'output.mp4'), 'missing', 1)).resolves.toBe(false)
    expect(mocks.jobsRun).not.toHaveBeenCalled()
    await writeFile(preview, 'restored preview')
    const restoredKey = await snapshotFacePreview(request)
    if (!restoredKey) throw new Error('expected a restored key')
    await rememberFacePreview(restoredKey, preview)
    await rm(source)
    await expect(tryReuseFacePreview(request, join(directory, 'output.mp4'), 'missing-source', 1)).resolves.toBe(false)
    expect(mocks.jobsRun).not.toHaveBeenCalled()
    clearFacePreview()
    await expect(tryReuseFacePreview(request, join(directory, 'output.mp4'), 'empty', 1)).resolves.toBe(false)
  })

  it('rejects a persisted partial preview for full export reuse', async () => {
    const output = join(directory, 'face-preview', 'preview.mp4')
    await mkdir(join(directory, 'face-preview'), { recursive: true })
    await writeFile(output, 'partial-preview')
    const fullRequest = {
      ...request,
      segments: [{ id: 'segment', sourceId: 'source', sourceStart: 0, sourceEnd: 10 }]
    } as ExportRequest
    const key = await snapshotFacePreview(fullRequest)
    if (!key) throw new Error('expected a preview key')
    await rememberFacePreview(key, output, [2, 4])
    clearFacePreview()

    await expect(tryReuseFacePreview(fullRequest, join(directory, 'output.mp4'), 'partial', 10)).resolves.toBe(false)
    expect(mocks.jobsRun).not.toHaveBeenCalled()
  })

  it('rejects corrupt or oversized persisted metadata and output stamp changes', async () => {
    const output = join(directory, 'face-preview', 'preview.mp4')
    const metadata = join(directory, 'face-preview', 'preview.json')
    await mkdir(join(directory, 'face-preview'), { recursive: true })
    await writeFile(output, 'preview')
    const key = await snapshotFacePreview(request)
    if (!key) throw new Error('expected a preview key')
    await writeFile(metadata, '{not-json')
    await expect(loadFacePreview(key, output)).resolves.toBeUndefined()
    await writeFile(metadata, 'x'.repeat(16 * 1024 + 1))
    await expect(loadFacePreview(key, output)).resolves.toBeUndefined()
    await writeFile(metadata, JSON.stringify({
      version: 1, key, range: [2, 2],
      outputStamp: { size: 7, mtimeMs: 1, ctimeMs: 1, ino: 1, dev: 1 }
    }))
    await expect(loadFacePreview(key, output)).resolves.toBeUndefined()

    await rememberFacePreview(key, output, [1, 2])
    await writeFile(output, 'changed-preview')
    clearFacePreview()
    await expect(loadFacePreview(key, output)).resolves.toBeUndefined()
  })

  it('rejects a remux when the preview is invalidated while it is running', async () => {
    const key = await snapshotFacePreview(request)
    if (!key) throw new Error('expected a preview key')
    await rememberFacePreview(key, preview)
    mocks.jobsRun.mockImplementationOnce(() => { clearFacePreview() })

    await expect(tryReuseFacePreview(request, join(directory, 'output.mp4'), 'invalidated', 1)).resolves.toBe(false)
  })

  it('propagates cancellation or other remux errors', async () => {
    const key = await snapshotFacePreview(request)
    if (!key) throw new Error('expected a preview key')
    await rememberFacePreview(key, preview)
    mocks.jobsRun.mockRejectedValueOnce(new Error('Job cancelled'))
    await expect(tryReuseFacePreview(request, join(directory, 'output.mp4'), 'cancelled', 1)).rejects.toThrow('Job cancelled')
  })

  it('rejects a remux when inputs change during it or another preview replaces the record', async () => {
    const key = await snapshotFacePreview(request)
    if (!key) throw new Error('expected a preview key')
    await rememberFacePreview(key, preview)
    mocks.jobsRun.mockImplementationOnce(async () => { await writeFile(source, 'changed during remux') })
    await expect(tryReuseFacePreview(request, join(directory, 'output.mp4'), 'changed', 1)).resolves.toBe(false)

    const replacement = join(directory, 'replacement.mp4')
    await writeFile(replacement, await readFile(preview))
    const nextKey = await snapshotFacePreview(request)
    if (!nextKey) throw new Error('expected a replacement key')
    await rememberFacePreview(nextKey, preview)
    mocks.jobsRun.mockImplementationOnce(async () => { await rememberFacePreview(nextKey, replacement) })
    await expect(tryReuseFacePreview(request, join(directory, 'output-2.mp4'), 'replaced', 1)).resolves.toBe(false)
  })
})
