import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { chmod, lstat, mkdir, open, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { SessionPathRegistry } from './path-registry'

export const INDEX_FILE = 'index.json'
export const cacheVersionPattern = /^([a-f0-9]{64})-[0-9a-f-]{36}\.webm$/u
export const cacheTempPattern = /^\.(?:tmp|index)-[0-9a-f-]{36}\.(?:webm|tmp)$/u
const MAX_INPUT_PATHS = 64
const bundledDigestCache = new Map<string, { mtimeMs: number; size: number; sha256: string }>()

export interface BundledAssetInput {
  id: string
  path: string
}

export function isSafeCacheFileName(name: string): boolean {
  return cacheVersionPattern.test(name)
}

async function fingerprintBundledFile(asset: BundledAssetInput): Promise<string> {
  try {
    const info = await stat(asset.path)
    if (!info.isFile()) return `${asset.id}:missing`
    const cached = bundledDigestCache.get(asset.path)
    if (cached?.size === info.size && cached.mtimeMs === info.mtimeMs) {
      return `${asset.id}:${cached.sha256}`
    }
    const sha256 = createHash('sha256').update(await readFile(asset.path)).digest('hex')
    bundledDigestCache.set(asset.path, { mtimeMs: info.mtimeMs, size: info.size, sha256 })
    return `${asset.id}:${sha256}`
  } catch {
    return `${asset.id}:missing`
  }
}

export interface CacheIndexEntry {
  fileName: string
  bytes: number
  lastUsedMs: number
}

export function isEnoent(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

export async function unlinkIfGoneOrOk(fullPath: string): Promise<boolean> {
  try {
    await unlink(fullPath)
    return true
  } catch (error) {
    return isEnoent(error)
  }
}

export async function fingerprintInputFiles(
  inputPaths: readonly string[] | undefined,
  paths: SessionPathRegistry,
  bundledFiles: readonly BundledAssetInput[] = [],
  extraStamp = ''
): Promise<string> {
  const seen = new Set<string>()
  const stamps: string[] = extraStamp ? [`extra:${extraStamp}`] : []
  for (const bundled of bundledFiles) {
    stamps.push(await fingerprintBundledFile(bundled))
  }
  const appendStamp = async (filePath: string): Promise<void> => {
    if (seen.has(filePath) || seen.size >= MAX_INPUT_PATHS) return
    seen.add(filePath)
    try {
      const info = await stat(filePath)
      stamps.push(info.isFile()
        ? `${filePath}:${info.ino}:${info.size}:${Math.trunc(info.mtimeMs)}:${Math.trunc(info.ctimeMs)}`
        : `${filePath}:nonfile`)
    } catch {
      stamps.push(`${filePath}:missing`)
    }
  }
  for (const raw of inputPaths ?? []) {
    if (typeof raw !== 'string' || !raw) continue
    try {
      await appendStamp(paths.assertReadable(raw))
    } catch {
      stamps.push(`unauth:${createHash('sha256').update(raw).digest('hex')}`)
    }
  }
  return stamps.join('\n')
}

export async function resolveSafeRoot(rootDir: string, create: boolean): Promise<string | null> {
  const resolved = resolve(rootDir)
  let info = await lstat(resolved).catch((error: unknown) => {
    if (isEnoent(error)) return null
    throw error
  })
  if (!info) {
    if (!create) return null
    await mkdir(resolved, { recursive: true, mode: 0o700 })
    info = await lstat(resolved)
  }
  if (info.isSymbolicLink() || !info.isDirectory()) {
    if (create) throw new Error('Avatar cache directory is not a safe directory')
    return null
  }
  if (create) await chmod(resolved, 0o700).catch(() => undefined)
  return await realpath(resolved)
}

export async function readCacheIndex(canonicalRoot: string): Promise<Map<string, CacheIndexEntry>> {
  const indexPath = join(canonicalRoot, INDEX_FILE)
  try {
    const info = await lstat(indexPath)
    if (info.isSymbolicLink() || !info.isFile()) return new Map()
    const parsed = JSON.parse(await readFile(indexPath, 'utf8')) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return new Map()
    const out = new Map<string, CacheIndexEntry>()
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (!/^[a-f0-9]{64}$/u.test(k) || !v || typeof v !== 'object') continue
      const item = v as Record<string, unknown>
      if (typeof item.fileName === 'string' && cacheVersionPattern.test(item.fileName) &&
          typeof item.bytes === 'number' && Number.isSafeInteger(item.bytes) && item.bytes > 0 &&
          typeof item.lastUsedMs === 'number' && Number.isFinite(item.lastUsedMs)) {
        out.set(k, { fileName: item.fileName, bytes: item.bytes, lastUsedMs: item.lastUsedMs })
      }
    }
    return out
  } catch {
    return new Map()
  }
}

export async function writeCacheIndex(
  canonicalRoot: string,
  activeTempFiles: Set<string>,
  index: Map<string, CacheIndexEntry>
): Promise<void> {
  const tempName = `.index-${randomUUID()}.tmp`
  const tempPath = join(canonicalRoot, tempName)
  activeTempFiles.add(tempName)
  try {
    await writeFile(tempPath, JSON.stringify(Object.fromEntries(index)), { mode: 0o600, flag: 'wx' })
    await rename(tempPath, join(canonicalRoot, INDEX_FILE))
  } catch (error) {
    await unlink(tempPath).catch(() => undefined)
    throw error
  } finally {
    activeTempFiles.delete(tempName)
  }
}

export interface ParsedCacheOptions {
  inputPaths: string[]
  includeAiStamp: boolean
  leaseId?: string
}

export function parseRawCacheOptions(value: unknown): ParsedCacheOptions {
  const raw = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
  const inputPaths = Array.isArray(raw.inputPaths)
    ? raw.inputPaths.filter((item): item is string => typeof item === 'string' && item.length > 0 && item.length <= 4096)
    : []
  const leaseId = typeof raw.leaseId === 'string' && raw.leaseId.length > 0 && raw.leaseId.length <= 128
    ? raw.leaseId
    : undefined
  return {
    inputPaths,
    includeAiStamp: raw.includeAiStamp === true,
    ...(leaseId ? { leaseId } : {})
  }
}

export async function verifyRegularNoFollow(filePath: string, expectedBytes?: number): Promise<number | null> {
  let handle: Awaited<ReturnType<typeof open>> | undefined
  try {
    const info = await lstat(filePath)
    if (info.isSymbolicLink() || !info.isFile() || info.size <= 0) return null
    handle = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW)
    const opened = await handle.stat()
    if (!opened.isFile() || opened.ino !== info.ino || opened.size <= 0) return null
    if (expectedBytes !== undefined && opened.size !== expectedBytes) return null
    return opened.size
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => undefined)
  }
}
