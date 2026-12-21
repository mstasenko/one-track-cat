import { app } from 'electron'
import { constants } from 'node:fs'
import { access, readFile, statfs } from 'node:fs/promises'
import { join } from 'node:path'
import type { AvatarAiStatus, AvatarModelDownloadProgress } from '../avatar-types'
import {
  downloadModelManifest,
  missingModelArtifactBytes,
  modelManifestArtifacts,
  parseModelManifest,
  type ModelArtifactDownloader,
  type ModelManifest
} from './model-download'
import { ensurePrivateModelDirectory } from './model-directory'
import { optionalPackDirectory } from './optional-pack'

const AVATAR_MODEL_SUBDIRS = ['vad', 'ctc', 'ser', 'speaker'] as const

export function avatarSourcesPath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'resources', 'avatar-sources.json')
    : join(__dirname, '../../assets/avatar/sources.json')
}

export function avatarWorkerScriptPath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'resources', 'avatar_ai_worker.py')
    : join(__dirname, '../../scripts/avatar_ai_worker.py')
}

export function defaultAvatarModelsRoot(): string {
  return join(app.getPath('userData'), 'otc-avatar-models')
}

export function voiceSeparatorModelPath(): string {
  return join(app.getPath('userData'), 'otc-voice-models', 'separator', 'model.xml')
}

/** Prefer a dedicated avatar-pack runtime if present, otherwise reuse the installed voice-pack OpenVINO runtime. */
export async function findAvatarAiRuntimePack(): Promise<string | null> {
  for (const name of ['avatar', 'voice'] as const) {
    const dir = optionalPackDirectory(name)
    const python = join(dir, 'runtime', 'bin', 'python')
    const ok = await access(python, constants.X_OK).then(() => true, () => false)
    if (ok) return dir
  }
  return null
}

export async function loadAvatarModelManifest(sourcesPath = avatarSourcesPath()): Promise<ModelManifest> {
  const raw = JSON.parse(await readFile(sourcesPath, 'utf8')) as unknown
  const manifest = parseModelManifest(raw)
  if (manifest.modelId !== 'otc-avatar-models' ||
      manifest.artifacts.some((item) => !/^(vad|ctc|ser|speaker)\/[A-Za-z0-9_.-]+$/.test(item.path))) {
    throw new Error('Invalid avatar model manifest paths')
  }
  return manifest
}

export async function getAvatarAiStatus(options: {
  root?: string
  sourcesPath?: string
  runtimePack?: string | null
  separatorPath?: string
} = {}): Promise<AvatarAiStatus> {
  const runtimePack = options.runtimePack !== undefined ? options.runtimePack : await findAvatarAiRuntimePack()
  const root = options.root ?? defaultAvatarModelsRoot()
  const manifest = await loadAvatarModelManifest(options.sourcesPath)
  const artifacts = modelManifestArtifacts(manifest, root)
  const missingBytes = await missingModelArtifactBytes(artifacts, new AbortController().signal)
  const modelsInstalled = missingBytes === 0
  const separatorPath = options.separatorPath ?? voiceSeparatorModelPath()
  const separatorAvailable = await access(separatorPath, constants.R_OK).then(() => true, () => false)
  let message = 'AI Speech Precision ready (Silero VAD + CAM++ + Wav2Vec2 CTC + SUPERB Emotion).'
  if (!runtimePack) {
    message = 'Install the optional voice-pack or avatar-pack beside OneTrackCat to enable local OpenVINO AI speech.'
  } else if (!modelsInstalled) {
    const mb = Math.max(1, Math.round(missingBytes / 1_000_000))
    message = `AI speech models (~${mb} MB) will download automatically when you click Apply.`
  }
  return {
    runtimeAvailable: Boolean(runtimePack),
    modelsInstalled,
    missingBytes,
    separatorAvailable,
    message
  }
}

export async function ensureAvatarAiModels(
  signal: AbortSignal,
  onProgress: (value: AvatarModelDownloadProgress) => void,
  options: {
    root?: string
    sourcesPath?: string
    downloader?: ModelArtifactDownloader
  } = {}
): Promise<string> {
  signal.throwIfAborted()
  const root = options.root ?? defaultAvatarModelsRoot()
  await ensurePrivateModelDirectory(root, 'Avatar AI models need a private, owned directory, not a symlink')
  for (const sub of AVATAR_MODEL_SUBDIRS) {
    await ensurePrivateModelDirectory(join(root, sub), 'Unsafe avatar model directory')
  }
  const manifest = await loadAvatarModelManifest(options.sourcesPath)
  const artifacts = modelManifestArtifacts(manifest, root)
  const missing = await missingModelArtifactBytes(artifacts, signal)
  if (missing === 0) {
    onProgress({ phase: 'ready', percent: 100, message: 'Avatar AI models verified.' })
    return root
  }
  const reserve = missing + 512 * 1024 ** 2
  const disk = await statfs(root, { bigint: true })
  if (disk.bavail * disk.bsize < BigInt(reserve)) {
    throw new Error(`Not enough free space for Avatar AI models (${Math.ceil(reserve / 1024 ** 2)} MiB required).`)
  }
  await downloadModelManifest(manifest, root, signal, (value) => {
    onProgress({
      phase: value.phase === 'verifying' ? 'verifying' : 'downloading',
      percent: Math.floor(value.percent),
      etaSeconds: value.etaSeconds ?? undefined,
      message: `${value.phase === 'verifying' ? 'Verifying' : 'Downloading'} Avatar AI models: ${Math.floor(value.percent)}%`
    })
  }, options.downloader)
  onProgress({ phase: 'ready', percent: 100, message: 'Avatar AI models ready.' })
  return root
}
