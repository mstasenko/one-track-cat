import { lstat, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

export const ORPHAN_AGE_MS = 24 * 60 * 60 * 1000
export const FACE_PREVIEW_MAX_BYTES = 2 * 1024 ** 3
export const FACE_PREVIEW_MAX_PAIRS = 128
export const OV_CACHE_MAX_BYTES = 512 * 1024 ** 2
const OV_CACHE_MIN_AGE_MS = 60 * 60 * 1000
const MAX_SWEEP_ENTRIES = 512
const BATCH_SIZE = 64

const uuidBody = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const uuidPattern = new RegExp(`^${uuidBody}$`)
const tmpDirPattern = /^otc-(?:avatar|avatar-ai|narration-ff)-[A-Za-z0-9_-]{6,}$/
const detectionJobPattern = /^detections-job-[A-Za-z0-9]+$/
const faceTempPattern = new RegExp(`^(?:preview(?:-[0-9]+-[0-9]+)?\\.(?:mp4|json)|detections\\.cache\\.json)\\.${uuidBody}\\.tmp$`)
const faceRangePattern = /^(preview-[0-9]+-[0-9]+)\.(?:mp4|json)$/
const keptCopyPattern = /^editor-state\.unrestored-[0-9a-f]+\.json$/
const structuralTempPattern = /^\.flash-structural-[A-Za-z0-9_-]+$/
const proxyPartialPattern = new RegExp(`^\\.[0-9a-f]{24}\\.${uuidBody}\\.partial\\.mp4$`)
const templateStem = '(?:(?:memefact|imgflip|wikimedia)-[0-9]{1,12}|imkg-[0-9a-z]{1,12})'
const templateExt = '(?:jpg|jpeg|png|webp|gif|mp4|mp3|ogg|oga|wav|flac|m4a|aac)'
const templateTempPattern = new RegExp(`^\\.${templateStem}\\.${templateExt}\\.${uuidBody}\\.tmp$`)

export interface DiskHygieneOptions {
  userDataDir: string
  tempDir?: string
  proxyCacheDir?: string
  ovCacheDirs?: readonly string[]
  minAgeMs?: number
  nowMs?: number
  maxFacePreviewBytes?: number
  maxFacePreviewPairs?: number
  maxOvCacheBytes?: number
  isBusy?: () => boolean
  expectedUid?: number
}

export interface DiskHygieneReport {
  removedOrphans: number
  removedNarrationDirs: number
  removedPreviewPairs: number
  removedOvCacheFiles: number
  protectedAll: boolean
}

export interface ReachableProjectState {
  protectedAll: boolean
  narrationIds: Set<string>
}

let scheduled = false

function defaultUid(explicit?: number): number | undefined {
  if (explicit !== undefined) return explicit
  return typeof process.getuid === 'function' ? process.getuid() : undefined
}

function defaultProxyDir(userDataDir: string): string {
  const home = process.env.HOME ?? dirname(userDataDir)
  const cacheRoot = process.env.XDG_CACHE_HOME ?? join(home, '.cache')
  return join(cacheRoot, 'otc', 'proxies')
}

function yieldTurn(): Promise<void> {
  return new Promise((resolveTurn) => setImmediate(resolveTurn))
}

async function safeDirectory(path: string, uid: number | undefined): Promise<boolean> {
  try {
    const info = await lstat(path)
    return info.isDirectory() && (uid === undefined || info.uid === uid)
  } catch {
    return false
  }
}

async function removeIfStale(
  path: string,
  kind: 'dir' | 'file-or-link',
  uid: number | undefined,
  cutoffMs: number
): Promise<boolean> {
  try {
    const info = await lstat(path)
    if (uid !== undefined && info.uid !== uid) return false
    if (info.mtimeMs > cutoffMs) return false
    const matchesKind = kind === 'dir' ? info.isDirectory() : (info.isFile() || info.isSymbolicLink())
    if (!matchesKind) return false
    await rm(path, { force: true, recursive: kind === 'dir' })
    return true
  } catch {
    return false
  }
}

async function sweepMatching(
  directory: string,
  uid: number | undefined,
  cutoffMs: number,
  classify: (name: string) => 'dir' | 'file-or-link' | null
): Promise<number> {
  if (!await safeDirectory(directory, uid)) return 0
  let names: string[]
  try {
    names = await readdir(directory)
  } catch {
    return 0
  }
  let removed = 0
  const limit = Math.min(names.length, MAX_SWEEP_ENTRIES)
  for (let index = 0; index < limit; index += 1) {
    if (index > 0 && index % BATCH_SIZE === 0) await yieldTurn()
    const name = names[index]
    if (!name) continue
    const kind = classify(name)
    if (!kind) continue
    if (await removeIfStale(join(directory, name), kind, uid, cutoffMs)) removed += 1
  }
  return removed
}

function collectNarrationIdFromPath(value: unknown, narrationRoot: string, out: Set<string>): void {
  if (typeof value !== 'string') return
  const resolved = resolve(value)
  const prefix = `${resolve(narrationRoot)}/`
  if (!resolved.startsWith(prefix)) return
  // The section folder is the first level below the root: a shared voice reference sits deeper, in
  // narration/<section>/.narration-reference-*/speech.wav, and keeps that section's folder alive.
  const folder = resolved.slice(prefix.length).split('/')[0] ?? ''
  if (uuidPattern.test(folder)) out.add(folder)
}

function walkStateForIds(rootValue: unknown, narrationIds: Set<string>): void {
  const stack: unknown[] = [rootValue]
  const seen = new Set<object>()
  while (stack.length > 0) {
    const current = stack.pop()
    if (!current || typeof current !== 'object' || seen.has(current)) continue
    seen.add(current)
    if (Array.isArray(current)) {
      for (const item of current) stack.push(item)
      continue
    }
    const record = current as Record<string, unknown>
    const narration = record.narration
    if (narration && typeof narration === 'object' && !Array.isArray(narration)) {
      const draftId = (narration as Record<string, unknown>).draftId
      if (typeof draftId === 'string' && uuidPattern.test(draftId)) narrationIds.add(draftId)
    }
    for (const value of Object.values(record)) {
      if (value && typeof value === 'object') stack.push(value)
    }
  }
}

async function expandNarrationChains(narrationRoot: string, narrationIds: Set<string>): Promise<boolean> {
  const queue = [...narrationIds]
  const visited = new Set<string>()
  while (queue.length > 0) {
    const id = queue.shift()
    if (!id || visited.has(id)) continue
    visited.add(id)
    try {
      const raw = await readFile(join(narrationRoot, id, 'draft.json'), 'utf8')
      const draft = JSON.parse(raw) as Record<string, unknown>
      const found = new Set<string>()
      for (const field of ['originalPath', 'speechPath', 'backgroundPath']) {
        collectNarrationIdFromPath(draft[field], narrationRoot, found)
      }
      const ref = draft.voiceReference
      if (ref && typeof ref === 'object' && !Array.isArray(ref)) {
        collectNarrationIdFromPath((ref as Record<string, unknown>).path, narrationRoot, found)
      }
      for (const linked of found) {
        if (!narrationIds.has(linked)) {
          narrationIds.add(linked)
          queue.push(linked)
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      return true
    }
  }
  return false
}

export async function readReachableProjectState(userDataDir: string): Promise<ReachableProjectState> {
  const narrationIds = new Set<string>()
  // A partial restore keeps the project as saved beside it (session-restore.ts); its Re-voice audio must survive too.
  const keptCopies = (await readdir(userDataDir).catch(() => [] as string[])).filter((name) => keptCopyPattern.test(name))
  for (const name of ['editor-state.json', ...keptCopies]) {
    let parsed: unknown
    try {
      parsed = JSON.parse(await readFile(join(userDataDir, name), 'utf8'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      return { protectedAll: true, narrationIds }
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { protectedAll: true, narrationIds }
    }
    // The saved file is flat (current snapshot fields beside history and future), so walk all of it.
    walkStateForIds(parsed, narrationIds)
  }
  const failed = await expandNarrationChains(join(userDataDir, 'narration'), narrationIds)
  return { protectedAll: failed, narrationIds }
}

export async function sweepOrphanArtifacts(options: DiskHygieneOptions): Promise<number> {
  const uid = defaultUid(options.expectedUid)
  const cutoffMs = (options.nowMs ?? Date.now()) - (options.minAgeMs ?? ORPHAN_AGE_MS)
  const tempRoot = options.tempDir ?? tmpdir()
  const proxyRoot = options.proxyCacheDir ?? defaultProxyDir(options.userDataDir)
  let removed = 0
  removed += await sweepMatching(tempRoot, uid, cutoffMs, (name) => tmpDirPattern.test(name) ? 'dir' : null)
  removed += await sweepMatching(join(options.userDataDir, 'face-preview'), uid, cutoffMs, (name) => {
    if (detectionJobPattern.test(name)) return 'dir'
    return faceTempPattern.test(name) ? 'file-or-link' : null
  })
  removed += await sweepMatching(join(options.userDataDir, 'flashvsr-plus', 'models'), uid, cutoffMs,
    (name) => structuralTempPattern.test(name) ? 'dir' : null)
  removed += await sweepMatching(proxyRoot, uid, cutoffMs,
    (name) => proxyPartialPattern.test(name) ? 'file-or-link' : null)
  removed += await sweepMatching(join(options.userDataDir, 'online-templates'), uid, cutoffMs,
    (name) => templateTempPattern.test(name) ? 'file-or-link' : null)
  return removed
}

async function sweepNarrationOrphans(
  options: DiskHygieneOptions,
  state: ReachableProjectState
): Promise<number> {
  if (state.protectedAll || options.isBusy?.()) return 0
  const uid = defaultUid(options.expectedUid)
  const cutoffMs = (options.nowMs ?? Date.now()) - (options.minAgeMs ?? ORPHAN_AGE_MS)
  return sweepMatching(join(options.userDataDir, 'narration'), uid, cutoffMs,
    (name) => uuidPattern.test(name) && !state.narrationIds.has(name) ? 'dir' : null)
}

export async function pruneFacePreviewCache(
  userDataDir: string,
  options: { maxBytes?: number; maxPairs?: number; isBusy?: () => boolean; expectedUid?: number } = {}
): Promise<number> {
  if (options.isBusy?.()) return 0
  const uid = defaultUid(options.expectedUid)
  const dir = join(userDataDir, 'face-preview')
  if (!await safeDirectory(dir, uid)) return 0
  const names = await readdir(dir).catch(() => [] as string[])
  const pairs = new Map<string, { files: string[]; bytes: number; mtimeMs: number }>()
  for (const name of names) {
    const match = faceRangePattern.exec(name)
    if (!match?.[1]) continue
    const path = join(dir, name)
    const info = await lstat(path).catch(() => undefined)
    if (!info?.isFile() || (uid !== undefined && info.uid !== uid)) continue
    const entry = pairs.get(match[1]) ?? { files: [], bytes: 0, mtimeMs: 0 }
    entry.files.push(path)
    entry.bytes += info.size
    entry.mtimeMs = Math.max(entry.mtimeMs, info.mtimeMs)
    pairs.set(match[1], entry)
  }
  const ordered = [...pairs.values()].sort((left, right) => left.mtimeMs - right.mtimeMs)
  let totalBytes = ordered.reduce((sum, pair) => sum + pair.bytes, 0)
  let remaining = ordered.length
  const maxBytes = options.maxBytes ?? FACE_PREVIEW_MAX_BYTES
  const maxPairs = options.maxPairs ?? FACE_PREVIEW_MAX_PAIRS
  let removed = 0
  for (const pair of ordered) {
    if (totalBytes <= maxBytes && remaining <= maxPairs) break
    await Promise.all(pair.files.map((file) => rm(file, { force: true }).catch(() => undefined)))
    totalBytes -= pair.bytes
    remaining -= 1
    removed += 1
  }
  return removed
}

async function collectCacheFiles(
  directory: string,
  uid: number | undefined,
  depth: number,
  out: { path: string; size: number; mtimeMs: number }[]
): Promise<void> {
  if (depth > 2 || !await safeDirectory(directory, uid)) return
  const entries = await readdir(directory).catch(() => [] as string[])
  for (const name of entries.slice(0, MAX_SWEEP_ENTRIES)) {
    const path = join(directory, name)
    const info = await lstat(path).catch(() => undefined)
    if (!info || (uid !== undefined && info.uid !== uid)) continue
    if (info.isDirectory()) await collectCacheFiles(path, uid, depth + 1, out)
    else if (info.isFile()) out.push({ path, size: info.size, mtimeMs: info.mtimeMs })
  }
}

export async function pruneOvCache(
  directories: readonly string[],
  options: { maxBytes?: number; minAgeMs?: number; nowMs?: number; expectedUid?: number } = {}
): Promise<number> {
  if (typeof process.geteuid === 'function' && process.geteuid() === 0) return 0
  const uid = defaultUid(options.expectedUid)
  const files: { path: string; size: number; mtimeMs: number }[] = []
  for (const dir of directories) await collectCacheFiles(dir, uid, 0, files)
  files.sort((left, right) => left.mtimeMs - right.mtimeMs)
  let totalBytes = files.reduce((sum, file) => sum + file.size, 0)
  const maxBytes = options.maxBytes ?? OV_CACHE_MAX_BYTES
  const cutoffMs = (options.nowMs ?? Date.now()) - (options.minAgeMs ?? OV_CACHE_MIN_AGE_MS)
  let removed = 0
  for (const file of files) {
    if (totalBytes <= maxBytes) break
    if (file.mtimeMs > cutoffMs) continue
    await rm(file.path, { force: true }).catch(() => undefined)
    totalBytes -= file.size
    removed += 1
  }
  return removed
}

export async function runDiskHygiene(options: DiskHygieneOptions): Promise<DiskHygieneReport> {
  const removedOrphans = await sweepOrphanArtifacts(options)
  const state = await readReachableProjectState(options.userDataDir)
  const removedNarrationDirs = await sweepNarrationOrphans(options, state)
  const removedPreviewPairs = await pruneFacePreviewCache(options.userDataDir, {
    maxBytes: options.maxFacePreviewBytes,
    maxPairs: options.maxFacePreviewPairs,
    isBusy: options.isBusy,
    expectedUid: options.expectedUid
  })
  const ovDirs = options.ovCacheDirs ?? [
    join(options.userDataDir, 'otc-voice-models', 'ov-cache'),
    join(options.userDataDir, 'otc-avatar-models', 'ov-cache')
  ]
  const removedOvCacheFiles = await pruneOvCache(ovDirs, {
    maxBytes: options.maxOvCacheBytes,
    nowMs: options.nowMs,
    expectedUid: options.expectedUid
  })
  return { removedOrphans, removedNarrationDirs, removedPreviewPairs, removedOvCacheFiles, protectedAll: state.protectedAll }
}

export function scheduleDiskHygiene(
  userDataDir: string,
  isBusy: () => boolean,
  options: Partial<DiskHygieneOptions> = {}
): void {
  if (scheduled) return
  scheduled = true
  setImmediate(() => {
    void runDiskHygiene({ userDataDir, isBusy, ...options })
      .catch(() => undefined)
      .finally(() => { scheduled = false })
  })
}
