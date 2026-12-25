import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { chmod, copyFile, lstat, readdir, rename, rm, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { app } from 'electron'
import type { SessionPathRegistry } from './path-registry'
import {
  cacheTempPattern,
  cacheVersionPattern,
  INDEX_FILE,
  isSafeCacheFileName,
  readCacheIndex,
  resolveSafeRoot,
  unlinkIfGoneOrOk,
  verifyRegularNoFollow,
  writeCacheIndex,
  type CacheIndexEntry
} from './avatar-cache-io'

export { fingerprintInputFiles } from './avatar-cache-io'

export const AVATAR_CACHE_MAX_FILES = 8
export const AVATAR_CACHE_MAX_BYTES = 512 * 1024 * 1024
const AVATAR_CACHE_KEY_MAX_LENGTH = 16_384
const CACHE_TEMP_MAX_AGE_MS = 60 * 60 * 1000

interface OwnedEntry {
  root: string
  fileName: string
  bytes: number
}

interface RootState {
  lock: Promise<void>
  generation: number
  pendingClear: boolean
  activeTempFiles: Set<string>
  unlinkingPaths: Set<string>
  ownedByPath: Map<string, OwnedEntry>
  previewPinCounts: Map<string, number>
  activeExportCounts: Map<string, number>
  leases: Map<string, Set<string>>
  pathsSet: Set<SessionPathRegistry>
}

const roots = new Map<string, RootState>()
const pathToRoot = new Map<string, string>()
let globalResetGeneration = 0

export function currentAvatarCacheResetGeneration(): number {
  return globalResetGeneration
}

export interface AvatarCacheOptions {
  rootDir?: string
  maxFiles?: number
  maxBytes?: number
  isOwnedSource?: (path: string) => boolean
  inputPaths?: readonly string[]
  inputStamp?: string
  leaseId?: string
  expectedResetGen?: number
  nowMs?: number
}

function defaultCacheRoot(): string {
  return join(app.getPath('userData'), 'avatar-cache')
}

function getRootState(canonicalRoot: string): RootState {
  let state = roots.get(canonicalRoot)
  if (!state) {
    state = {
      lock: Promise.resolve(),
      generation: 0,
      pendingClear: false,
      activeTempFiles: new Set(),
      unlinkingPaths: new Set(),
      ownedByPath: new Map(),
      previewPinCounts: new Map(),
      activeExportCounts: new Map(),
      leases: new Map(),
      pathsSet: new Set()
    }
    roots.set(canonicalRoot, state)
  }
  return state
}

async function withCacheLock<T>(key: string, action: () => Promise<T>): Promise<T> {
  const state = getRootState(key)
  const previous = state.lock
  let release!: () => void
  state.lock = new Promise<void>((res) => { release = res })
  await previous
  try {
    return await action()
  } finally {
    release()
  }
}

export function hashAvatarCacheKey(key: unknown, inputStamp = ''): string {
  if (typeof key !== 'string' || key.length === 0 || key.length > AVATAR_CACHE_KEY_MAX_LENGTH) {
    throw new Error('Invalid avatar cache key')
  }
  return createHash('sha256').update(key).update('\0').update(inputStamp).digest('hex')
}

function isValidLeaseId(leaseId: unknown): leaseId is string {
  return typeof leaseId === 'string' && leaseId.length > 0 && leaseId.length <= 128
}

function isProtectedLocked(state: RootState, fullPath: string): boolean {
  return (state.previewPinCounts.get(fullPath) ?? 0) > 0 || (state.activeExportCounts.get(fullPath) ?? 0) > 0
}

function attachLeaseLocked(state: RootState, leaseId: string | undefined, fullPath: string): void {
  if (!isValidLeaseId(leaseId)) return
  let set = state.leases.get(leaseId)
  if (!set) {
    set = new Set()
    state.leases.set(leaseId, set)
  }
  if (set.has(fullPath)) return
  set.add(fullPath)
  state.activeExportCounts.set(fullPath, (state.activeExportCounts.get(fullPath) ?? 0) + 1)
}

function decrementExportCountLocked(state: RootState, path: string): void {
  const next = (state.activeExportCounts.get(path) ?? 1) - 1
  if (next <= 0) state.activeExportCounts.delete(path)
  else state.activeExportCounts.set(path, next)
}

function detachLeaseLocked(state: RootState, leaseId: string | undefined, fullPath: string): void {
  if (!isValidLeaseId(leaseId)) return
  const set = state.leases.get(leaseId)
  if (!set?.delete(fullPath)) return
  if (set.size === 0) state.leases.delete(leaseId)
  decrementExportCountLocked(state, fullPath)
}

function revokePath(state: RootState, fullPath: string): void {
  state.ownedByPath.delete(fullPath)
  pathToRoot.delete(fullPath)
  for (const registry of state.pathsSet) registry.revokeRead(fullPath)
}

function safeEntryPath(canonicalRoot: string, fileName: string): string | null {
  return isSafeCacheFileName(fileName) ? join(canonicalRoot, fileName) : null
}

async function unlinkOwnedLocked(canonicalRoot: string, state: RootState, authorizedPath: string, fileName: string): Promise<boolean> {
  if (isProtectedLocked(state, authorizedPath)) return false
  const target = safeEntryPath(canonicalRoot, fileName)
  if (!target) {
    revokePath(state, authorizedPath)
    return false
  }
  state.unlinkingPaths.add(authorizedPath)
  try {
    if (!await unlinkIfGoneOrOk(target)) return false
    revokePath(state, authorizedPath)
    return true
  } finally {
    state.unlinkingPaths.delete(authorizedPath)
  }
}

async function pruneLocked(
  canonicalRoot: string,
  state: RootState,
  index: Map<string, CacheIndexEntry>,
  keepPath: string | null,
  maxFiles: number,
  maxBytes: number,
  nowMs: number
): Promise<void> {
  const names = await readdir(canonicalRoot).catch(() => [] as string[])
  const activeByFile = new Map<string, { keyHash: string; entry: CacheIndexEntry }>()
  for (const [keyHash, entry] of index.entries()) activeByFile.set(entry.fileName, { keyHash, entry })

  const diskFiles: { fileName: string; fullPath: string; bytes: number; lastUsedMs: number; keyHash?: string }[] = []
  for (const name of names) {
    if (name === INDEX_FILE || state.activeTempFiles.has(name)) continue
    const fullPath = join(canonicalRoot, name)
    const info = await lstat(fullPath).catch(() => undefined)
    if (!info || info.isSymbolicLink() || !info.isFile()) continue
    if (cacheTempPattern.test(name)) {
      if (nowMs - info.mtimeMs > CACHE_TEMP_MAX_AGE_MS) await unlink(fullPath).catch(() => undefined)
      continue
    }
    if (!cacheVersionPattern.test(name)) continue
    const mapped = activeByFile.get(name)
    if (!mapped) {
      if (fullPath !== keepPath && await unlinkOwnedLocked(canonicalRoot, state, fullPath, name)) {
        continue
      }
      continue
    }
    diskFiles.push({ fileName: name, fullPath, bytes: mapped.entry.bytes, lastUsedMs: mapped.entry.lastUsedMs, keyHash: mapped.keyHash })
  }

  diskFiles.sort((a, b) => a.lastUsedMs - b.lastUsedMs)
  let totalFiles = diskFiles.length
  let totalBytes = diskFiles.reduce((sum, item) => sum + item.bytes, 0)
  let indexChanged = false
  for (const item of diskFiles) {
    if (totalFiles <= maxFiles && totalBytes <= maxBytes) break
    if (item.fullPath === keepPath) continue
    if (!await unlinkOwnedLocked(canonicalRoot, state, item.fullPath, item.fileName)) continue
    if (item.keyHash && index.get(item.keyHash)?.fileName === item.fileName) {
      index.delete(item.keyHash)
      indexChanged = true
    }
    totalFiles -= 1
    totalBytes -= item.bytes
  }
  if (indexChanged) await writeCacheIndex(canonicalRoot, state.activeTempFiles, index).catch(() => undefined)
}

async function finishPendingClearLocked(canonicalRoot: string, state: RootState): Promise<void> {
  if (!state.pendingClear) return
  for (const [authorized, entry] of [...state.ownedByPath.entries()]) {
    await unlinkOwnedLocked(canonicalRoot, state, authorized, entry.fileName)
  }
  if ([...state.ownedByPath.keys()].some((path) => isProtectedLocked(state, path))) return
  for (const path of [...state.ownedByPath.keys()]) revokePath(state, path)
  await rm(canonicalRoot, { recursive: true, force: true })
  state.pendingClear = false
}

export function isCachedAvatarRender(path: string): boolean {
  const root = pathToRoot.get(path)
  return root !== undefined && (roots.get(root)?.ownedByPath.has(path) ?? false)
}

export function pinCachedAvatarRender(path: string): boolean {
  const root = pathToRoot.get(path)
  const state = root ? roots.get(root) : undefined
  if (!state?.ownedByPath.has(path) || state.pendingClear || state.unlinkingPaths.has(path)) return false
  state.previewPinCounts.set(path, (state.previewPinCounts.get(path) ?? 0) + 1)
  return true
}

export async function unpinCachedAvatarRender(path: string): Promise<void> {
  const root = pathToRoot.get(path)
  if (!root) return
  await withCacheLock(root, async () => {
    const state = getRootState(root)
    const count = state.previewPinCounts.get(path) ?? 0
    if (count <= 1) state.previewPinCounts.delete(path)
    else state.previewPinCounts.set(path, count - 1)
    if (state.pendingClear) {
      await finishPendingClearLocked(root, state)
      return
    }
    if (!isProtectedLocked(state, path)) {
      const index = await readCacheIndex(root)
      await pruneLocked(root, state, index, null, AVATAR_CACHE_MAX_FILES, AVATAR_CACHE_MAX_BYTES, Date.now())
    }
  })
}

export async function releaseAvatarCacheLease(leaseId: string): Promise<void> {
  if (!isValidLeaseId(leaseId)) return
  for (const [canonicalRoot, state] of [...roots.entries()]) {
    if (!state.leases.has(leaseId)) continue
    await withCacheLock(canonicalRoot, async () => {
      const leased = state.leases.get(leaseId)
      if (!leased) return
      state.leases.delete(leaseId)
      for (const path of leased) decrementExportCountLocked(state, path)
      if (state.pendingClear) await finishPendingClearLocked(canonicalRoot, state)
      else {
        const index = await readCacheIndex(canonicalRoot)
        await pruneLocked(canonicalRoot, state, index, null, AVATAR_CACHE_MAX_FILES, AVATAR_CACHE_MAX_BYTES, Date.now())
      }
    })
  }
}

export function protectCachedAvatarPaths(paths: readonly string[]): () => void {
  const tracked: { root: string; path: string }[] = []
  for (const path of paths) {
    const root = pathToRoot.get(path)
    const state = root ? roots.get(root) : undefined
    if (!root || !state?.ownedByPath.has(path) || state.unlinkingPaths.has(path)) continue
    state.activeExportCounts.set(path, (state.activeExportCounts.get(path) ?? 0) + 1)
    tracked.push({ root, path })
  }
  let released = false
  return () => {
    if (released) return
    released = true
    const byRoot = new Map<string, string[]>()
    for (const item of tracked) {
      const list = byRoot.get(item.root) ?? []
      list.push(item.path)
      byRoot.set(item.root, list)
    }
    for (const [root, list] of byRoot) {
      void withCacheLock(root, async () => {
        const state = getRootState(root)
        for (const path of list) decrementExportCountLocked(state, path)
        if (state.pendingClear) await finishPendingClearLocked(root, state)
      }).catch(() => undefined)
    }
  }
}

export function isProtectedCachedAvatar(path: string): boolean {
  const root = pathToRoot.get(path)
  const state = root ? roots.get(root) : undefined
  return state ? isProtectedLocked(state, path) : false
}

export async function lookupCachedAvatarRender(
  key: unknown,
  paths: SessionPathRegistry,
  options: AvatarCacheOptions = {}
): Promise<string | null> {
  const hash = hashAvatarCacheKey(key, options.inputStamp)
  const canonicalRoot = await resolveSafeRoot(options.rootDir ?? defaultCacheRoot(), false)
  if (!canonicalRoot) return null
  return withCacheLock(canonicalRoot, async () => {
    const state = getRootState(canonicalRoot)
    if (state.pendingClear) return null
    state.pathsSet.add(paths)
    const index = await readCacheIndex(canonicalRoot)
    const entry = index.get(hash)
    if (!entry) return null
    const filePath = safeEntryPath(canonicalRoot, entry.fileName)
    const bytes = filePath ? await verifyRegularNoFollow(filePath, entry.bytes) : null
    if (!filePath || bytes === null) {
      if (filePath) paths.revokeRead(filePath)
      index.delete(hash)
      await writeCacheIndex(canonicalRoot, state.activeTempFiles, index).catch(() => undefined)
      return null
    }
    const authorized = await paths.allowRead(filePath)
    state.ownedByPath.set(authorized, { root: canonicalRoot, fileName: entry.fileName, bytes })
    pathToRoot.set(authorized, canonicalRoot)
    attachLeaseLocked(state, options.leaseId, authorized)
    entry.lastUsedMs = options.nowMs ?? Date.now()
    await writeCacheIndex(canonicalRoot, state.activeTempFiles, index).catch(() => undefined)
    return authorized
  })
}

export async function storeCachedAvatarRender(
  key: unknown,
  sourcePath: string,
  paths: SessionPathRegistry,
  options: AvatarCacheOptions = {}
): Promise<string> {
  const hash = hashAvatarCacheKey(key, options.inputStamp)
  const isOwned = options.isOwnedSource ?? isCachedAvatarRender
  if (!isOwned(sourcePath)) {
    throw new Error('Rendered avatar source was not produced by this session')
  }
  const maxBytes = options.maxBytes ?? AVATAR_CACHE_MAX_BYTES
  const maxFiles = options.maxFiles ?? AVATAR_CACHE_MAX_FILES
  const sourceInfo = await stat(sourcePath)
  if (!sourceInfo.isFile() || sourceInfo.size <= 0) {
    throw new Error('Rendered avatar source is not a valid file')
  }
  if (sourceInfo.size > maxBytes) return sourcePath

  const canonicalRoot = await resolveSafeRoot(options.rootDir ?? defaultCacheRoot(), true)
  if (!canonicalRoot) throw new Error('Avatar cache directory is not a safe directory')
  const state = getRootState(canonicalRoot)
  const startGen = state.generation
  const startResetGen = options.expectedResetGen ?? globalResetGeneration
  if (options.expectedResetGen !== undefined && options.expectedResetGen !== globalResetGeneration) {
    throw new Error('Avatar cache was reset while saving')
  }
  const tempName = `.tmp-${randomUUID()}.webm`
  const tempPath = join(canonicalRoot, tempName)
  const fileName = `${hash}-${randomUUID()}.webm`
  const destination = join(canonicalRoot, fileName)
  state.activeTempFiles.add(tempName)
  try {
    await copyFile(sourcePath, tempPath, constants.COPYFILE_EXCL)
    await chmod(tempPath, 0o600).catch(() => undefined)
  } catch (error) {
    state.activeTempFiles.delete(tempName)
    await unlink(tempPath).catch(() => undefined)
    throw error
  }
  try {
    return await withCacheLock(canonicalRoot, async () => {
      if (state.generation !== startGen || state.pendingClear || startResetGen !== globalResetGeneration) {
        throw new Error('Avatar cache was reset while saving')
      }
      await rename(tempPath, destination)
      const bytes = await verifyRegularNoFollow(destination)
      if (bytes === null) throw new Error('Avatar cache destination failed verification')
      state.pathsSet.add(paths)
      const authorized = await paths.allowRead(destination)
      state.ownedByPath.set(authorized, { root: canonicalRoot, fileName, bytes })
      pathToRoot.set(authorized, canonicalRoot)
      attachLeaseLocked(state, options.leaseId, authorized)
      const nowMs = options.nowMs ?? Date.now()
      try {
        const index = await readCacheIndex(canonicalRoot)
        index.set(hash, { fileName, bytes, lastUsedMs: nowMs })
        await writeCacheIndex(canonicalRoot, state.activeTempFiles, index)
        await pruneLocked(canonicalRoot, state, index, authorized, maxFiles, maxBytes, nowMs)
      } catch (error) {
        detachLeaseLocked(state, options.leaseId, authorized)
        revokePath(state, authorized)
        throw error
      }
      return authorized
    })
  } catch (error) {
    await unlink(tempPath).catch(() => undefined)
    await unlink(destination).catch(() => undefined)
    throw error
  } finally {
    state.activeTempFiles.delete(tempName)
  }
}

export async function clearAvatarCache(options: Pick<AvatarCacheOptions, 'rootDir'> = {}): Promise<void> {
  globalResetGeneration += 1
  const canonicalRoot = await resolveSafeRoot(options.rootDir ?? defaultCacheRoot(), false)
  if (!canonicalRoot) return
  await withCacheLock(canonicalRoot, async () => {
    const state = getRootState(canonicalRoot)
    state.generation += 1
    state.pendingClear = true
    await finishPendingClearLocked(canonicalRoot, state)
  })
}
