import { lstat, mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => '/unused' } }))

import { SessionPathRegistry } from './path-registry'
import { releaseAvatarRenderPaths, shutdownAvatarEncoders } from './avatar-encoder'
import {
  clearAvatarCache,
  currentAvatarCacheResetGeneration,
  fingerprintInputFiles,
  hashAvatarCacheKey,
  isCachedAvatarRender,
  isProtectedCachedAvatar,
  lookupCachedAvatarRender,
  pinCachedAvatarRender,
  protectCachedAvatarPaths,
  releaseAvatarCacheLease,
  storeCachedAvatarRender,
  unpinCachedAvatarRender
} from './avatar-cache'
import { isSafeCacheFileName, parseRawCacheOptions } from './avatar-cache-io'
import { avatarAiCacheStamp } from './avatar-models'

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await clearAvatarCache({ rootDir: join(dir, 'avatar-cache') }).catch(() => undefined)
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe('avatar persistent disk cache', () => {
  it('hashes valid keys with input stamps safely and rejects malformed or oversized keys', async () => {
    const hash = hashAvatarCacheKey('../../etc/passwd')
    expect(hash).toMatch(/^[a-f0-9]{64}$/u)
    expect(hash).not.toContain('..')
    expect(hashAvatarCacheKey('same', 'stamp-1')).not.toBe(hashAvatarCacheKey('same', 'stamp-2'))
    expect(() => hashAvatarCacheKey('')).toThrow('Invalid avatar cache key')
    expect(() => hashAvatarCacheKey(123)).toThrow('Invalid avatar cache key')
    expect(() => hashAvatarCacheKey('x'.repeat(16_385))).toThrow('Invalid avatar cache key')

    const dir = await makeTempDir('otc-avfp-')
    const file = join(dir, 'cat.jpg')
    await writeFile(file, 'cat-v1')
    const paths = new SessionPathRegistry()
    const authorized = await paths.allowRead(file)
    const fp1 = await fingerprintInputFiles([authorized], paths)
    await writeFile(file, 'cat-version-2-longer')
    const fp2 = await fingerprintInputFiles([authorized], paths)
    expect(fp1).not.toBe(fp2)
  })

  it('stores immutable versioned files, hits without touching mtime, and protects active exports/leases', async () => {
    const base = await makeTempDir('otc-avcache-')
    const sourceDir = await makeTempDir('otc-avsrc-')
    const rootDir = join(base, 'avatar-cache')
    const paths = new SessionPathRegistry()
    const sourceFile = join(sourceDir, 'render.webm')
    await writeFile(sourceFile, 'vp9-v1')

    expect(await lookupCachedAvatarRender('k1', paths, { rootDir })).toBeNull()
    await expect(storeCachedAvatarRender('k1', sourceFile, paths, { rootDir, isOwnedSource: () => false }))
      .rejects.toThrow('not produced by this session')

    const storedV1 = await storeCachedAvatarRender('k1', sourceFile, paths, {
      rootDir, isOwnedSource: () => true, leaseId: 'lease-1', nowMs: 1_000
    })
    expect(isCachedAvatarRender(storedV1)).toBe(true)
    expect(paths.canRead(storedV1)).toBe(true)
    expect(await readFile(storedV1, 'utf8')).toBe('vp9-v1')
    expect((await lstat(rootDir)).mode & 0o777).toBe(0o700)
    const mtimeBefore = (await lstat(storedV1)).mtimeMs

    // Cache hit updates index.json LRU without mutating media file mtimeMs (L2).
    const hit = await lookupCachedAvatarRender('k1', paths, { rootDir, nowMs: 5_000 })
    expect(hit).toBe(storedV1)
    expect((await lstat(storedV1)).mtimeMs).toBe(mtimeBefore)

    // Same-key re-apply produces a new immutable file without overwriting leased v1 (H1/M4).
    await writeFile(sourceFile, 'vp9-v2')
    const storedV2 = await storeCachedAvatarRender('k1', sourceFile, paths, {
      rootDir, isOwnedSource: () => true, nowMs: 6_000
    })
    expect(storedV2).not.toBe(storedV1)
    expect(await readFile(storedV1, 'utf8')).toBe('vp9-v1')
    expect(await readFile(storedV2, 'utf8')).toBe('vp9-v2')

    // Releasing lease allows unreferenced v1 to be pruned while v2 survives.
    await releaseAvatarCacheLease('lease-1')
    await expect(lstat(storedV1)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(paths.canRead(storedV1)).toBe(false)
    expect(await readFile(storedV2, 'utf8')).toBe('vp9-v2')

    // Persistent cache files survive temp release and encoder shutdown.
    await releaseAvatarRenderPaths([storedV2], true)
    await shutdownAvatarEncoders()
    expect(await readFile(storedV2, 'utf8')).toBe('vp9-v2')
  })

  it('refuses symlink roots, symlink entries, empty files, and keeps oversized renders temporary', async () => {
    const base = await makeTempDir('otc-avsym-')
    const targetDir = await makeTempDir('otc-avtarget-')
    const symRoot = join(base, 'avatar-cache')
    await symlink(targetDir, symRoot)
    const paths = new SessionPathRegistry()
    const sourceFile = join(targetDir, 'source.webm')
    await writeFile(sourceFile, 'data')

    expect(await lookupCachedAvatarRender('k', paths, { rootDir: symRoot })).toBeNull()
    await expect(storeCachedAvatarRender('k', sourceFile, paths, { rootDir: symRoot, isOwnedSource: () => true }))
      .rejects.toThrow('not a safe directory')

    await clearAvatarCache({ rootDir: symRoot })
    expect(await readFile(sourceFile, 'utf8')).toBe('data')

    // Oversized single render stays temporary instead of evicting the cache (M1).
    const realRoot = join(base, 'real-cache')
    const kept = await storeCachedAvatarRender('small', sourceFile, paths, {
      rootDir: realRoot, isOwnedSource: () => true, maxBytes: 10
    })
    const bigFile = join(targetDir, 'big.webm')
    await writeFile(bigFile, '01234567890123456789')
    expect(await storeCachedAvatarRender('big', bigFile, paths, {
      rootDir: realRoot, isOwnedSource: () => true, maxBytes: 10
    })).toBe(bigFile)
    expect(await readFile(kept, 'utf8')).toBe('data')
  })

  it('protects 9-avatar export lease, ref-counted pins, fresh temp files, and drains pending clear (Blocker/H2/M5)', async () => {
    const base = await makeTempDir('otc-avlru-')
    const rootDir = join(base, 'avatar-cache')
    const paths = new SessionPathRegistry()
    const src = join(base, 'src.webm')
    await writeFile(src, '0123456789')

    // Prepare 9 distinct avatars under one lease (exceeds maxFiles=8): none may be evicted.
    const leased: string[] = []
    for (let i = 0; i < 9; i += 1) {
      leased.push(await storeCachedAvatarRender(`av-${i}`, src, paths, {
        rootDir, isOwnedSource: () => true, leaseId: 'export-9', maxFiles: 8, nowMs: 1_000 + i
      }))
    }
    for (const file of leased) expect(await readFile(file, 'utf8')).toBe('0123456789')

    // Ref-counted pin on first avatar; unpinning once keeps it protected until count reaches 0.
    expect(pinCachedAvatarRender(leased[0] ?? '')).toBe(true)
    expect(pinCachedAvatarRender(leased[0] ?? '')).toBe(true)
    expect(pinCachedAvatarRender('/unowned.webm')).toBe(false)
    await unpinCachedAvatarRender(leased[0] ?? '')
    expect(isProtectedCachedAvatar(leased[0] ?? '')).toBe(true)

    // Explicit stale vs fresh temp files (M5).
    const staleTmp = join(rootDir, '.tmp-00000000-0000-4000-8000-000000000001.webm')
    const freshTmp = join(rootDir, '.tmp-00000000-0000-4000-8000-000000000002.webm')
    await writeFile(staleTmp, 'old')
    await writeFile(freshTmp, 'new')
    const nowMs = 10_000_000
    await utimes(staleTmp, new Date(nowMs - 2 * 3600_000), new Date(nowMs - 2 * 3600_000))
    await utimes(freshTmp, new Date(nowMs - 60_000), new Date(nowMs - 60_000))
    await storeCachedAvatarRender('trigger', src, paths, {
      rootDir, isOwnedSource: () => true, maxFiles: 8, nowMs
    })
    await expect(lstat(staleTmp)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(freshTmp, 'utf8')).toBe('new')

    // Clear while lease + pin are active drains automatically once released (H2).
    const exportGuard = protectCachedAvatarPaths([leased[1] ?? ''])
    await clearAvatarCache({ rootDir })
    expect(await lookupCachedAvatarRender('av-0', paths, { rootDir })).toBeNull()
    expect(await readFile(leased[0] ?? '', 'utf8')).toBe('0123456789')
    expect(await readFile(leased[1] ?? '', 'utf8')).toBe('0123456789')
    await releaseAvatarCacheLease('export-9')
    await unpinCachedAvatarRender(leased[0] ?? '')
    await expect(lstat(leased[0] ?? '')).rejects.toMatchObject({ code: 'ENOENT' })
    exportGuard()
    await vi.waitFor(async () => {
      await expect(lstat(rootDir)).rejects.toMatchObject({ code: 'ENOENT' })
    })
  })

  it('parses raw cache options safely and rolls back lease/ownership when index write fails', async () => {
    expect(parseRawCacheOptions(null)).toEqual({ inputPaths: [], includeAiStamp: false })
    expect(parseRawCacheOptions({
      inputPaths: ['/ok.mp4', '', 42, 'x'.repeat(4097)],
      includeAiStamp: true,
      leaseId: 'lease-1'
    })).toEqual({ inputPaths: ['/ok.mp4'], includeAiStamp: true, leaseId: 'lease-1' })
    expect(parseRawCacheOptions({ includeAiStamp: 'yes', leaseId: '' })).toEqual({ inputPaths: [], includeAiStamp: false })

    const srcDir = await makeTempDir('otc-avatar-src-rb-')
    const rootDir = await makeTempDir('otc-avatar-cache-rb-')
    const paths = new SessionPathRegistry()
    const src = join(srcDir, 'clip.webm')
    await writeFile(src, '0123456789')
    // Replace index.json with a directory so atomic rename fails after destination registration.
    await mkdir(join(rootDir, 'index.json'))
    await expect(storeCachedAvatarRender('rb-key', src, paths, {
      rootDir, isOwnedSource: () => true, leaseId: 'rb-lease'
    })).rejects.toThrow()
    expect(await lookupCachedAvatarRender('rb-key', paths, { rootDir })).toBeNull()
  })

  it('keeps bundled asset fingerprints mount-independent, guards stale encode resets, and revokes invalid hits', async () => {
    const mountA = await makeTempDir('otc-appimage-a-')
    const mountB = await makeTempDir('otc-appimage-b-')
    const tillyA = join(mountA, 'tilly.jpg')
    const coatA = join(mountA, 'coat.jpg')
    const tillyB = join(mountB, 'tilly.jpg')
    const coatB = join(mountB, 'coat.jpg')
    await Promise.all([
      writeFile(tillyA, 'tilly-bytes'),
      writeFile(coatA, 'coat-bytes'),
      writeFile(tillyB, 'tilly-bytes'),
      writeFile(coatB, 'coat-bytes')
    ])
    const paths = new SessionPathRegistry()
    const fpA = await fingerprintInputFiles([], paths, [{ id: 'builtin:tilly', path: tillyA }, { id: 'builtin:coat', path: coatA }])
    const fpB = await fingerprintInputFiles([], paths, [{ id: 'builtin:tilly', path: tillyB }, { id: 'builtin:coat', path: coatB }])
    expect(fpA).toBe(fpB)
    expect(fpA).not.toContain(mountA)
    expect(fpB).not.toContain(mountB)
    expect(isSafeCacheFileName('../escape.webm')).toBe(false)

    // Encode started before clearAvatarCache cannot publish into the new generation (H2).
    const rootDir = await makeTempDir('otc-avatar-reset-gen-')
    const staleGen = currentAvatarCacheResetGeneration()
    await clearAvatarCache({ rootDir })
    await expect(storeCachedAvatarRender('stale-encode', tillyA, paths, {
      rootDir, isOwnedSource: () => true, expectedResetGen: staleGen
    })).rejects.toThrow('Avatar cache was reset while saving')

    // Invalid hit (truncated/corrupted after grant) removes index entry and revokes read grant (M2).
    const saved = await storeCachedAvatarRender('corrupt-key', tillyA, paths, {
      rootDir, isOwnedSource: () => true
    })
    expect(paths.canRead(saved)).toBe(true)
    await writeFile(saved, '')
    expect(await lookupCachedAvatarRender('corrupt-key', paths, { rootDir })).toBeNull()
    expect(paths.canRead(saved)).toBe(false)

    // Real AI stamp tracks manifest artifacts and separator .xml/.bin weights (H4).
    const sepDir = await makeTempDir('otc-sep-')
    const sepXml = join(sepDir, 'model.xml')
    const sepBin = join(sepDir, 'model.bin')
    const sourcesPath = join(sepDir, 'sources.json')
    const modelRoot = await makeTempDir('otc-av-models-')
    await mkdir(join(modelRoot, 'vad'), { recursive: true })
    await writeFile(sepXml, 'xml')
    await writeFile(sepBin, 'bin-v1')
    await writeFile(join(modelRoot, 'vad', 'model.onnx'), 'onnx')
    await writeFile(sourcesPath, JSON.stringify({
      format: 1, modelId: 'otc-avatar-models',
      artifacts: [{ path: 'vad/model.onnx', bytes: 4, sha256: 'a'.repeat(64), url: 'https://example.com/model.onnx' }]
    }))
    const s1 = await avatarAiCacheStamp({ root: modelRoot, sourcesPath, separatorPath: sepXml })
    await writeFile(sepBin, 'bin-v22')
    const s2 = await avatarAiCacheStamp({ root: modelRoot, sourcesPath, separatorPath: sepXml })
    expect(s1).toContain('vad/model.onnx:')
    expect(s1).not.toBe(s2)
    expect(await avatarAiCacheStamp({ root: modelRoot, sourcesPath: join(sepDir, 'missing.json'), separatorPath: sepXml }))
      .toContain('manifest:missing')
  })
})
