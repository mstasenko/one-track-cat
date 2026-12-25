import { app } from 'electron'
import { createHash } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, rename, rm, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import {
  narrationCustomVoiceMaxLength,
  narrationDefaultCustomVoiceSeed,
  narrationVoiceIdPattern,
  type NarrationVoicePreset,
  type NarrationVoicePreviewResult,
  type NarrationVoiceSelection
} from '../narration-api'
import { narrationFfmpeg } from './narration-audio'
import { sanitizeCustomVoicePrompt } from './narration-validation'
import type { NarrationWorker } from './narration-worker'

export const DEFAULT_CUSTOM_VOICE_SAMPLE_TEXT =
  'Hello there, this is how my voice sounds when narrating your next video.'
export const VOICE_ANCHORS_DIR_NAME = '.voice-anchors'
const MAX_VOICE_ANCHORS = 64
const MAX_PREVIEW_OGG_BYTES = 2 * 1024 * 1024
const MAX_PREVIEW_WAV_BYTES = 16 * 1024 * 1024

interface StoredVoicePreset extends NarrationVoicePreset {
  prompt: string
}

export interface ResolvedVoiceSpec {
  kind: 'preset' | 'custom'
  id?: string
  prompt: string
  sampleText: string
  seed: number
  pregenerated: boolean
  defaultSeed: number
}

export interface NarrationVoiceAnchor {
  path: string
  text: string
  key: string
}

interface CatalogCache {
  directory: string
  mtimeMs: number
  size: number
  list: NarrationVoicePreset[]
  map: Map<string, StoredVoicePreset>
}

let cachedCatalog: CatalogCache | undefined

export function voicePresetsDirectory(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'resources', 'voice-presets')
    : join(__dirname, '../../assets/voice-presets')
}

function parsePresetEntry(item: unknown, seen: Set<string>): StoredVoicePreset | null {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null
  const entry = item as Record<string, unknown>
  const { id, name, category, tagline, prompt, sampleText, seed, pregenerated } = entry
  if (typeof id !== 'string' || !narrationVoiceIdPattern.test(id) || seen.has(id)) return null
  if (typeof name !== 'string' || !name.trim() || typeof category !== 'string' || !category.trim()) return null
  if (typeof tagline !== 'string' || typeof prompt !== 'string' || typeof sampleText !== 'string') return null
  if (typeof seed !== 'number' || !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) return null
  const cleanedPrompt = sanitizeCustomVoicePrompt(prompt)
  if (!cleanedPrompt || cleanedPrompt.length > narrationCustomVoiceMaxLength) return null
  seen.add(id)
  return {
    id,
    name: name.trim(),
    category: category.trim(),
    tagline: tagline.trim(),
    sampleText: sampleText.trim(),
    seed,
    pregenerated: pregenerated === true,
    prompt: cleanedPrompt
  }
}

async function loadCatalog(directory = voicePresetsDirectory()): Promise<{
  list: NarrationVoicePreset[]
  map: Map<string, StoredVoicePreset>
}> {
  const catalogPath = join(directory, 'catalog.json')
  try {
    const info = await lstat(catalogPath)
    if (!info.isFile()) return { list: [], map: new Map() }
    if (cachedCatalog?.directory === directory &&
        cachedCatalog.mtimeMs === info.mtimeMs && cachedCatalog.size === info.size) {
      return cachedCatalog
    }
    const raw = JSON.parse(await readFile(catalogPath, 'utf8')) as unknown
    const entries = Array.isArray(raw) ? raw : []
    const seen = new Set<string>()
    const list: NarrationVoicePreset[] = []
    const map = new Map<string, StoredVoicePreset>()
    for (const item of entries) {
      const parsed = parsePresetEntry(item, seen)
      if (!parsed) continue
      map.set(parsed.id, parsed)
      // Always expose prompt so selecting any curated voice populates the editable Custom voice field.
      list.push({ ...parsed })
    }
    cachedCatalog = { directory, mtimeMs: info.mtimeMs, size: info.size, list, map }
    return cachedCatalog
  } catch {
    return { list: [], map: new Map() }
  }
}

export async function listVoicePresets(directory = voicePresetsDirectory()): Promise<NarrationVoicePreset[]> {
  const loaded = await loadCatalog(directory)
  return loaded.list.map((entry) => ({ ...entry }))
}

export async function resolveVoiceSpec(
  selection: NarrationVoiceSelection,
  directory = voicePresetsDirectory()
): Promise<ResolvedVoiceSpec | undefined> {
  const custom = selection.customVoicePrompt === undefined ? '' : sanitizeCustomVoicePrompt(selection.customVoicePrompt)
  const voiceId = selection.voiceId
  if (voiceId && voiceId !== 'original') {
    const { map } = await loadCatalog(directory)
    const preset = map.get(voiceId)
    if (!preset) {
      if (custom) {
        const seed = selection.customVoiceSeed ?? narrationDefaultCustomVoiceSeed
        return { kind: 'custom', prompt: custom, sampleText: DEFAULT_CUSTOM_VOICE_SAMPLE_TEXT, seed, pregenerated: false, defaultSeed: seed }
      }
      throw new Error('Unknown narration voice preset')
    }
    const seed = selection.customVoiceSeed ?? preset.seed
    const matchesPrompt = !custom || custom === preset.prompt
    const matchesSeed = seed === preset.seed
    if (matchesPrompt && matchesSeed) {
      return { kind: 'preset', id: preset.id, prompt: preset.prompt, sampleText: preset.sampleText, seed: preset.seed, pregenerated: preset.pregenerated, defaultSeed: preset.seed }
    }
    return {
      kind: matchesPrompt ? 'preset' : 'custom',
      ...(matchesPrompt ? { id: preset.id } : {}),
      prompt: matchesPrompt ? preset.prompt : custom,
      sampleText: matchesPrompt ? preset.sampleText : DEFAULT_CUSTOM_VOICE_SAMPLE_TEXT,
      seed,
      pregenerated: false,
      defaultSeed: preset.seed
    }
  }
  if (custom) {
    const seed = selection.customVoiceSeed ?? narrationDefaultCustomVoiceSeed
    return { kind: 'custom', prompt: custom, sampleText: DEFAULT_CUSTOM_VOICE_SAMPLE_TEXT, seed, pregenerated: false, defaultSeed: seed }
  }
  return undefined
}

export function voiceAnchorKey(spec: Pick<ResolvedVoiceSpec, 'prompt' | 'sampleText' | 'seed'>): string {
  return createHash('sha256')
    .update(JSON.stringify([spec.prompt, spec.sampleText, spec.seed, 'design-v1']))
    .digest('hex')
}

export function voiceAnchorPath(narrationRoot: string, spec: Pick<ResolvedVoiceSpec, 'prompt' | 'sampleText' | 'seed'>): string {
  return join(narrationRoot, VOICE_ANCHORS_DIR_NAME, `${voiceAnchorKey(spec)}.wav`)
}

async function isValidRegularFile(path: string, minBytes: number, maxBytes: number): Promise<boolean> {
  try {
    const info = await lstat(path)
    return info.isFile() && info.size > minBytes && info.size <= maxBytes
  } catch {
    return false
  }
}

export async function readBundledPresetPreview(
  spec: ResolvedVoiceSpec,
  directory = voicePresetsDirectory()
): Promise<NarrationVoicePreviewResult | null> {
  if (spec.kind !== 'preset' || !spec.id || !spec.pregenerated || spec.seed !== spec.defaultSeed) return null
  if (!narrationVoiceIdPattern.test(spec.id)) return null
  const oggPath = join(directory, `${spec.id}.ogg`)
  if (!await isValidRegularFile(oggPath, 0, MAX_PREVIEW_OGG_BYTES)) return null
  const bytes = await readFile(oggPath)
  return { bytes: new Uint8Array(bytes), mimeType: 'audio/ogg; codecs=opus' }
}

export async function decodeBundledPresetWav(
  spec: ResolvedVoiceSpec,
  targetDirectory: string,
  signal: AbortSignal,
  directory = voicePresetsDirectory()
): Promise<NarrationVoiceAnchor | null> {
  if (spec.kind !== 'preset' || !spec.id || !spec.pregenerated || spec.seed !== spec.defaultSeed) return null
  if (!narrationVoiceIdPattern.test(spec.id)) return null
  const oggPath = join(directory, `${spec.id}.ogg`)
  if (!await isValidRegularFile(oggPath, 0, MAX_PREVIEW_OGG_BYTES)) return null
  const key = createHash('sha256').update(JSON.stringify([spec.id, spec.sampleText, 'preset-v1'])).digest('hex')
  const path = join(targetDirectory, `preset-${spec.id}-${key.slice(0, 12)}.wav`)
  if (await isValidRegularFile(path, 44, MAX_PREVIEW_WAV_BYTES)) return { path, text: spec.sampleText, key }
  const temporary = `${path}.${process.pid}.tmp.wav`
  try {
    // A run that died before its cleanup leaves this name behind; FFmpeg's -n would keep it and still exit 0.
    await unlink(temporary).catch(() => undefined)
    await narrationFfmpeg(['-i', oggPath, '-ac', '1', '-ar', '48000', '-c:a', 'pcm_f32le', '-n', temporary], signal)
    await rename(temporary, path)
    return { path, text: spec.sampleText, key }
  } finally {
    await unlink(temporary).catch(() => undefined)
  }
}

export async function readCachedVoiceAnchor(
  narrationRoot: string,
  spec: ResolvedVoiceSpec
): Promise<NarrationVoicePreviewResult | null> {
  const path = voiceAnchorPath(narrationRoot, spec)
  if (!await isValidRegularFile(path, 44, MAX_PREVIEW_WAV_BYTES)) return null
  const bytes = await readFile(path)
  return { bytes: new Uint8Array(bytes), mimeType: 'audio/wav' }
}

async function pruneVoiceAnchors(directory: string, preservePath: string): Promise<void> {
  const names = await readdir(directory).catch(() => [] as string[])
  const files: { path: string; mtimeMs: number }[] = []
  for (const name of names) {
    if (!/^[a-f0-9]{64}\.wav$/.test(name)) continue
    const path = join(directory, name)
    const info = await stat(path).catch(() => undefined)
    if (info?.isFile()) files.push({ path, mtimeMs: info.mtimeMs })
  }
  if (files.length <= MAX_VOICE_ANCHORS) return
  files.sort((left, right) => left.mtimeMs - right.mtimeMs)
  let remaining = files.length
  for (const file of files) {
    if (remaining <= MAX_VOICE_ANCHORS) break
    if (file.path === preservePath) continue
    await rm(file.path, { force: true }).catch(() => undefined)
    remaining -= 1
  }
}

export async function ensureVoiceAnchor(
  worker: Pick<NarrationWorker, 'request'>,
  narrationRoot: string,
  spec: ResolvedVoiceSpec,
  signal: AbortSignal
): Promise<NarrationVoiceAnchor> {
  const key = voiceAnchorKey(spec)
  const directory = join(narrationRoot, VOICE_ANCHORS_DIR_NAME)
  const path = join(directory, `${key}.wav`)
  if (await isValidRegularFile(path, 44, MAX_PREVIEW_WAV_BYTES)) return { path, text: spec.sampleText, key }
  signal.throwIfAborted()
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const duration = await worker.request({
    action: 'design_voice',
    prompt: spec.prompt,
    sampleText: spec.sampleText,
    seed: spec.seed,
    output: path
  })
  signal.throwIfAborted()
  if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0 ||
      !await isValidRegularFile(path, 44, MAX_PREVIEW_WAV_BYTES)) {
    throw new Error('Voice model returned an invalid voice preview')
  }
  await pruneVoiceAnchors(directory, path)
  return { path, text: spec.sampleText, key }
}
