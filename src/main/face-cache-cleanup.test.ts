import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  userData: '',
  previewRendering: false,
  activeFaceExports: false,
  activeJobs: false,
  clearFacePreview: vi.fn(),
  clearFaceDetectionCache: vi.fn()
}))

vi.mock('electron', () => ({ app: { getPath: () => mocks.userData } }))
vi.mock('./face-preview-cache', () => ({ clearFacePreview: mocks.clearFacePreview }))
vi.mock('./face-detection-cache', () => ({ clearFaceDetectionCache: mocks.clearFaceDetectionCache }))
vi.mock('./face-preview', () => ({ isFacePreviewRendering: () => mocks.previewRendering }))
vi.mock('./face-process', () => ({ hasActiveFaceExports: () => mocks.activeFaceExports }))
vi.mock('./jobs', () => ({ hasActiveJobs: () => mocks.activeJobs }))

import { clearFaceCache } from './face-cache-cleanup'

let directory: string
let cacheDirectory: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'otc-face-cache-cleanup-'))
  cacheDirectory = join(directory, 'face-preview')
  await mkdir(cacheDirectory)
  mocks.userData = directory
  mocks.previewRendering = false
  mocks.activeFaceExports = false
  mocks.activeJobs = false
  mocks.clearFacePreview.mockClear()
  mocks.clearFaceDetectionCache.mockClear()
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

describe('face cache cleanup', () => {
  it('clears all known preview/detection files and keeps unrelated files', async () => {
    const known = [
      'preview.mp4', 'preview.json', 'preview-0-300.mp4', 'preview-0-300.json',
      'preview-300-600.mp4', 'preview-300-600.json', 'preview-old.mp4', 'preview-old.json',
      'preview-any-range.mp4', 'preview-family.mp4', 'preview-family.json',
      'detections.cache', 'detections.cache.json'
    ]
    const preserved = [
      'source.mp4', 'project.json', 'preview.mp4.tmp', 'detections.cache.tmp'
    ]
    for (const name of [...known, ...preserved]) await writeFile(join(cacheDirectory, name), name)

    await clearFaceCache()

    for (const name of known) await expect(readFile(join(cacheDirectory, name))).rejects.toMatchObject({ code: 'ENOENT' })
    for (const name of preserved) await expect(readFile(join(cacheDirectory, name), 'utf8')).resolves.toBe(name)
    expect(mocks.clearFacePreview).toHaveBeenCalledOnce()
    expect(mocks.clearFaceDetectionCache).toHaveBeenCalledOnce()
  })

  it('clears stale atomic temps and interrupted detection jobs without following symlinks', async () => {
    const uuid = '00000000-0000-0000-0000-000000000000'
    const staleFiles = [
      `preview.json.${uuid}.tmp`,
      `preview-0-300.mp4.${uuid}.tmp`,
      `detections.cache.json.${uuid}.tmp`
    ]
    for (const name of staleFiles) await writeFile(join(cacheDirectory, name), 'stale')
    const staleLink = join(cacheDirectory, `preview.mp4.${uuid}.tmp`)
    await symlink(join(directory, 'outside-face-preview'), staleLink)
    const job = join(cacheDirectory, 'detections-job-ab12CD')
    await mkdir(job)
    await writeFile(join(job, 'input.cache'), 'stale')

    await clearFaceCache()

    for (const name of staleFiles) await expect(readFile(join(cacheDirectory, name))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(staleLink)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(join(job, 'input.cache'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('does not traverse a symlinked cache directory', async () => {
    const target = join(directory, 'outside-face-preview')
    await mkdir(target)
    await writeFile(join(target, 'preview.mp4'), 'keep')
    await rm(cacheDirectory, { recursive: true, force: true })
    await symlink(target, cacheDirectory)

    await clearFaceCache()

    await expect(readFile(join(target, 'preview.mp4'), 'utf8')).resolves.toBe('keep')
    expect((await lstat(cacheDirectory)).isSymbolicLink()).toBe(true)
  })

  it.each([
    ['a face preview', 'previewRendering'],
    ['a face export', 'activeFaceExports']
  ] as const)('preserves files and active work during %s', async (_label, activeFlag) => {
    await writeFile(join(cacheDirectory, 'preview.mp4'), 'keep')
    mocks[activeFlag] = true

    await clearFaceCache()

    await expect(readFile(join(cacheDirectory, 'preview.mp4'), 'utf8')).resolves.toBe('keep')
    expect(mocks.clearFacePreview).not.toHaveBeenCalled()
    expect(mocks.clearFaceDetectionCache).not.toHaveBeenCalled()
  })

  it('preserves files during a final export remux job', async () => {
    await writeFile(join(cacheDirectory, 'preview.mp4'), 'keep')
    mocks.activeJobs = true

    await clearFaceCache()

    await expect(readFile(join(cacheDirectory, 'preview.mp4'), 'utf8')).resolves.toBe('keep')
    expect(mocks.clearFacePreview).not.toHaveBeenCalled()
    expect(mocks.clearFaceDetectionCache).not.toHaveBeenCalled()
  })

  it('is harmless when the cache directory does not exist', async () => {
    await rm(cacheDirectory, { recursive: true, force: true })

    await expect(clearFaceCache()).resolves.toBeUndefined()
    expect(mocks.clearFacePreview).toHaveBeenCalledOnce()
    expect(mocks.clearFaceDetectionCache).toHaveBeenCalledOnce()
  })
})
