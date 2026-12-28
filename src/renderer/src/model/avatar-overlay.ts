import { createSculptQueue, type SculptQueue } from '../avatar/sculpt-queue'
import { avatarExpandedSize, defaultAvatarSettings, randomDroneSeed } from '@shared/avatar-types'
import { pickRandom } from '@shared/random-pick'
import { isShortCanvas } from '@shared/short-frame'
import { mediaAnimationPresets, type AvatarAnalysisResult, type AvatarOverlay, type AvatarSpeechMode, type EditSession } from '@shared/types'
import { clamp, deletionRange, makeId, timelineDuration } from './timeline'
import { applyAvatarSettings, performFromRawFrames, type AvatarPerformance, type AvatarPerformanceOptions } from '../avatar/speech'
import { controller } from '../avatar/gaming'
import { createAvatarRenderer, type AvatarExportSession, type AvatarRenderer } from '../avatar/webgl'
import { ExportFallbackError } from '../avatar/pixel-pack'
import {
  avatarFullPreviewKey,
  avatarInputPaths,
  avatarRenderDetail,
  avatarRenderFps,
  avatarTimelineKey,
  clearAppliedAvatarPreviews,
  clearPersistedAvatarPaths,
  compactCacheKey,
  isPersistedAvatarPath,
  setAppliedAvatarPreview,
  type AppliedAvatarPreview,
  type AvatarRenderProgress
} from './avatar-preview-cache'
import {
  bumpAvatarCacheGeneration,
  currentAvatarCacheGeneration,
  isLatestOverlayKey,
  lookupCachedAvatarPath,
  noteLatestOverlayKey,
  persistAvatarRender,
  pinAndHydratePreview
} from './avatar-disk-cache'

export type { AppliedAvatarPreview, AvatarRenderProgress } from './avatar-preview-cache'
export {
  avatarDiskCacheKey,
  avatarFullPreviewKey,
  avatarRenderKey,
  avatarTimelineKey,
  clearAppliedAvatarPreview,
  clearAppliedAvatarPreviews,
  compactCacheKey,
  droneRoamDiskCacheKey,
  getAppliedAvatarPreview,
  isPersistedAvatarPath,
  subscribeAvatarPreviews
} from './avatar-preview-cache'
export { hydrateCachedAvatarPreview, noteLatestOverlayKey } from './avatar-disk-cache'

const ANALYSIS_CACHE_LIMIT = 4
const analysisCache = new Map<string, Promise<AvatarAnalysisResult>>()
const completedCacheKeys = new Set<string>()
let analysisGeneration = 0

/** Invalidate cached speech analyses when AI models finish downloading without cancelling an active Apply. */
export function clearAvatarAnalysisOnly(): void {
  analysisGeneration += 1
  analysisCache.clear()
  completedCacheKeys.clear()
}

export function clearAvatarRendererCache(): void {
  bumpAvatarCacheGeneration()
  clearAvatarAnalysisOnly()
  clearAppliedAvatarPreviews()
  clearPersistedAvatarPaths()
}

const AVATAR_OVERLAP_EPSILON = 1e-3

/** Normalized [start, end] span a new Cat Avatar would occupy, matching defaultAvatarOverlay + normalizeOverlay. */
export function candidateAvatarSpan(session: EditSession): readonly [number, number] {
  const total = timelineDuration(session.segments)
  const rawTotal = Math.max(0.1, total)
  const range = deletionRange(session)
  const rawStart = range ? range[0] : 0
  const rawDuration = range ? Math.max(0.1, range[1] - range[0]) : rawTotal
  const duration = clamp(rawDuration, 0.001, total)
  const start = clamp(rawStart, 0, Math.max(0, total - duration))
  return [start, start + duration]
}

export function findOverlappingAvatar(session: EditSession): AvatarOverlay | undefined {
  const [start, end] = candidateAvatarSpan(session)
  return session.overlays.find((overlay): overlay is AvatarOverlay =>
    overlay.type === 'avatar' &&
    overlay.start < end - AVATAR_OVERLAP_EPSILON &&
    start < overlay.start + overlay.duration - AVATAR_OVERLAP_EPSILON)
}

/** A new avatar appears with a random entrance; 'none' stays a manual choice. */
const avatarAppearances = mediaAnimationPresets.filter((preset) => preset !== 'none')

export function defaultAvatarOverlay(session: EditSession, photoPath: string, random: () => number = Math.random): AvatarOverlay {
  const [start, end] = candidateAvatarSpan(session)
  const duration = end - start
  const short = isShortCanvas(session.canvas)
  const height = short ? 0.28 : 0.38
  const aspect = session.canvas.height / Math.max(1, session.canvas.width)
  const width = Math.min(0.65, Math.max(0.14, height * aspect))
  return {
    id: makeId('avatar'),
    type: 'avatar',
    name: 'Cat Avatar',
    path: photoPath,
    start,
    duration,
    zIndex: session.overlays.length + 1,
    x: Math.max(0, 1 - width - 0.03),
    y: Math.max(0, 1 - height - 0.04),
    width,
    height,
    opacity: 1,
    animation: pickRandom(avatarAppearances, random),
    avatar: { ...defaultAvatarSettings, presence: 'dynamic', droneSeed: randomDroneSeed() }
  }
}

function emptyAnalysis(): AvatarAnalysisResult {
  return { sampleRate: 16000, speechFrames: [], motion: { fps: 25, width: 96, frames: [] } }
}

export function loadAvatarAnalysis(
  session: EditSession,
  start: number,
  duration: number,
  speechMode: AvatarSpeechMode = 'ai'
): Promise<AvatarAnalysisResult> {
  const api = window.otc.avatar
  if (!api) return Promise.resolve(emptyAnalysis())
  const key = avatarTimelineKey(session, start, duration, speechMode)
  const existing = analysisCache.get(key)
  if (existing) return existing
  const generation = analysisGeneration
  const end = Math.min(timelineDuration(session.segments), start + duration)
  const narrationOverlays = session.overlays.filter((o) => o.type === 'audio' && o.narration?.enabled)
  const pending = api.analyze({
    canvas: session.canvas,
    sources: session.sources.map(({ id, metadata }) => ({ id, metadata })),
    segments: session.segments,
    overlays: narrationOverlays,
    range: [start, end],
    speechMode
  }).then((result) => {
    if (generation === analysisGeneration && analysisCache.get(key) === pending) {
      if (speechMode === 'ai' && !result.aiTrack) {
        analysisCache.delete(key)
        completedCacheKeys.delete(key)
        return result
      }
      completedCacheKeys.add(key)
      // Evict only completed entries so in-flight promises stay deduplicated.
      while (completedCacheKeys.size > ANALYSIS_CACHE_LIMIT) {
        const oldest = completedCacheKeys.values().next().value
        if (oldest === undefined) break
        completedCacheKeys.delete(oldest)
        if (oldest !== key) analysisCache.delete(oldest)
      }
    }
    return result
  }).catch((error: unknown) => {
    if (analysisCache.get(key) === pending) {
      analysisCache.delete(key)
      completedCacheKeys.delete(key)
    }
    throw error
  })
  analysisCache.set(key, pending)
  return pending
}

export function buildAvatarPerformance(
  analysis: AvatarAnalysisResult,
  pawReactivity: number,
  hasDesk = true,
  extra?: Pick<AvatarPerformanceOptions, 'presence' | 'pet' | 'droneSeed' | 'spanDuration' | 'droneBox'>
): AvatarPerformance {
  const controls = controller(analysis.motion, pawReactivity)
  return performFromRawFrames(analysis.speechFrames, controls, undefined, {
    swearSpans: analysis.swearSpans, wordCues: analysis.wordCues,
    aiTrack: analysis.aiTrack,
    motionTrack: analysis.motion,
    pawReactivity,
    hasDesk,
    ...extra
  })
}

export interface RenderAvatarOptions {
  onProgress?: (progress: AvatarRenderProgress) => void
  signal?: AbortSignal
  forceRender?: boolean
  leaseId?: string
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new Error('Avatar rendering cancelled')
}

async function ensureAiModelsForRender(options: RenderAvatarOptions): Promise<void> {
  const api = window.otc.avatar
  if (!api?.aiStatus || !api.startAiDownload) return
  const status = await api.aiStatus().catch(() => undefined)
  if (!status?.runtimeAvailable || status.modelsInstalled) return
  throwIfAborted(options.signal)
  const mb = Math.max(1, Math.round(status.missingBytes / 1_000_000))
  options.onProgress?.({
    phase: 'downloading',
    fraction: 0,
    message: `Downloading AI speech models (~${mb} MB)…`
  })
  const onAbort = (): void => { void api.cancelAiDownload?.().catch(() => undefined) }
  options.signal?.addEventListener('abort', onAbort, { once: true })
  const unsubscribe = api.subscribeAiDownload?.((progress) => {
    if (options.signal?.aborted || progress.phase === 'error') return
    options.onProgress?.({
      phase: 'downloading',
      fraction: Math.max(0, Math.min(1, progress.percent / 100)),
      etaSeconds: progress.etaSeconds,
      message: progress.message
    })
  })
  try {
    await api.startAiDownload()
    throwIfAborted(options.signal)
    // Clear cached standard/fallback analyses without bumping the project/apply generation.
    clearAvatarAnalysisOnly()
  } finally {
    unsubscribe?.()
    options.signal?.removeEventListener('abort', onAbort)
  }
}

interface RenderAttemptOptions {
  renderer: AvatarRenderer
  api: NonNullable<typeof window.otc.avatar>
  width: number
  height: number
  fps: number
  detail: number
  totalFrames: number
  poseAt: (i: number) => ReturnType<typeof applyAvatarSettings>
  useStaticDesk: boolean
  exportSession: AvatarExportSession | null
  options: RenderAvatarOptions
}

async function runAvatarRenderAttempt(params: RenderAttemptOptions): Promise<string> {
  const { renderer, api, width, height, fps, detail, totalFrames, poseAt, useStaticDesk, exportSession, options } = params
  let encodeId: string | null = null
  let queue: SculptQueue | undefined
  let pendingWrite: Promise<void> | null = null
  const renderStarted = Date.now()
  let lastProgressAt = 0
  let retired = 0

  const flushPendingWrite = async (swallow = false): Promise<void> => {
    const active = pendingWrite
    if (!active) return
    pendingWrite = null
    if (swallow) await active.catch(() => undefined)
    else await active
  }

  const sendFrame = async (frame: Uint8Array): Promise<void> => {
    await flushPendingWrite()
    throwIfAborted(options.signal)
    if (!encodeId) throw new Error('Avatar encoder session is missing')
    pendingWrite = api.encodeFrame(encodeId, frame)
    retired += 1
    const now = Date.now()
    if (retired === totalFrames || now - lastProgressAt >= 150) {
      lastProgressAt = now
      const fraction = retired / totalFrames
      const elapsed = (now - renderStarted) / 1000
      const etaSeconds = retired >= 4 && fraction < 1 ? (elapsed / fraction) * (1 - fraction) : undefined
      options.onProgress?.({
        phase: 'rendering',
        fraction,
        etaSeconds,
        message: `Rendering avatar: ${Math.round(fraction * 100)}% (${retired}/${totalFrames} frames)`
      })
      await new Promise<void>((resolve) => { window.setTimeout(resolve, 0) })
    }
  }

  try {
    encodeId = await api.encodeStart({ width, height, fps })
    if (totalFrames >= 60 && typeof Worker !== 'undefined') {
      queue = createSculptQueue(renderer, totalFrames, detail, poseAt, options.signal,
        useStaticDesk ? { skipStaticDesk: true } : undefined)
    }
    for (let i = 0; i < totalFrames; i += 1) {
      throwIfAborted(options.signal)
      if (renderer.isContextLost()) throw new Error('WebGL2 context was lost during avatar render')
      if (queue) await queue.drawNext()
      else renderer.draw(poseAt(i), detail)
      if (exportSession) {
        if (exportSession.asyncPbo && exportSession.pendingCount() >= 2) {
          await sendFrame(await exportSession.waitFrame(options.signal))
        }
        const ready = exportSession.submitFrame()
        if (ready) await sendFrame(ready)
      } else {
        await sendFrame(renderer.readPixelsRgbaView(width, height))
      }
    }
    while (exportSession && exportSession.pendingCount() > 0) {
      await sendFrame(await exportSession.waitFrame(options.signal))
    }
    await flushPendingWrite()
    options.onProgress?.({ phase: 'finalizing', fraction: 1, message: 'Finalizing transparent avatar video…' })
    const output = await api.encodeFinish(encodeId)
    encodeId = null
    if (options.signal?.aborted) {
      await api.releaseRendered?.([output]).catch(() => undefined)
      throw new Error('Avatar rendering cancelled')
    }
    return output
  } catch (error) {
    await flushPendingWrite(true)
    if (encodeId) await api.encodeCancel(encodeId).catch(() => undefined)
    throw error
  } finally {
    queue?.dispose()
  }
}

interface UnpersistedRender {
  output: string
  degraded: boolean
  compactKey: string
  fullKey: string
  fps: number
  cacheOpts: { inputPaths: string[]; includeAiStamp: boolean; leaseId?: string }
}

async function renderAvatarUnpersisted(
  overlay: AvatarOverlay,
  session: EditSession,
  api: NonNullable<typeof window.otc.avatar>,
  fullKey: string,
  compactKey: string,
  cacheOpts: { inputPaths: string[]; includeAiStamp: boolean; leaseId?: string },
  options: RenderAvatarOptions
): Promise<UnpersistedRender> {
  const speechMode = overlay.avatar.speechMode ?? 'ai'
  const { width, height } = avatarExpandedSize(overlay.avatar.neckwear, 512)
  const fps = avatarRenderFps(session, overlay.duration)
  const detail = avatarRenderDetail(overlay.duration)
  const totalFrames = Math.max(1, Math.ceil(overlay.duration * fps))
  throwIfAborted(options.signal)
  if (speechMode === 'ai') await ensureAiModelsForRender(options)
  throwIfAborted(options.signal)
  options.onProgress?.({
    phase: 'analyzing',
    fraction: 0,
    message: speechMode === 'ai'
      ? 'Analyzing speech (OpenVINO AI) and motion…'
      : 'Analyzing speech and gameplay motion…'
  })
  const getGpuDiagnostics = (window.otc as Partial<typeof window.otc>).getGpuDiagnostics
  const [defaults, analysis, gpuDiag] = await Promise.all([
    api.defaults(),
    loadAvatarAnalysis(session, overlay.start, overlay.duration, speechMode),
    getGpuDiagnostics ? getGpuDiagnostics().catch(() => undefined) : Promise.resolve(undefined)
  ])
  throwIfAborted(options.signal)
  const [photoUrl, coatUrl] = await Promise.all([
    window.otc.getPathUrl(overlay.path),
    window.otc.getPathUrl(defaults.coatPath)
  ])
  throwIfAborted(options.signal)
  const box = { x: overlay.x, y: overlay.y, width: overlay.width, height: overlay.height }
  const performance = buildAvatarPerformance(analysis, overlay.avatar.pawReactivity, overlay.avatar.desk !== 'none', {
    presence: overlay.avatar.presence, pet: overlay.avatar.pet, droneSeed: overlay.avatar.droneSeed, spanDuration: overlay.duration, droneBox: box
  })
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const renderer = await createAvatarRenderer(canvas, {
    photoUrl,
    coatUrl,
    preserveDrawingBuffer: true,
    loseContextOnDispose: true
  })
  const poseAt = (i: number) => applyAvatarSettings(performance.pose(i / fps), overlay.avatar, i / fps, overlay.duration, box)
  const softwareWebgl = gpuDiag?.gpuCompositing === 'disabled_off'
  const useStaticDesk = overlay.avatar.desk !== 'none' && Boolean(renderer.enableStaticDesk?.(overlay.avatar.desk))
  let exportSession: AvatarExportSession | null = softwareWebgl
    ? null
    : (renderer.createExportSession?.(width, height, { allowAsyncPbo: true }) ?? null)
  let output: string
  try {
    output = await runAvatarRenderAttempt({
      renderer, api, width, height, fps, detail, totalFrames, poseAt, useStaticDesk, exportSession, options
    })
  } catch (error) {
    if (error instanceof ExportFallbackError && exportSession?.asyncPbo &&
      !options.signal?.aborted && !renderer.isContextLost()) {
      exportSession.dispose()
      exportSession = null
      output = await runAvatarRenderAttempt({
        renderer, api, width, height, fps, detail, totalFrames, poseAt, useStaticDesk, exportSession: null, options
      })
    } else {
      throw error
    }
  } finally {
    exportSession?.dispose()
    renderer.dispose()
    canvas.width = 0
    canvas.height = 0
  }
  return { output, degraded: speechMode === 'ai' && !analysis.aiTrack && analysis.speechTier !== 'ai-precision', compactKey, fullKey, fps, cacheOpts }
}

export async function renderAvatarToWebm(
  overlay: AvatarOverlay,
  session: EditSession,
  options: RenderAvatarOptions = {}
): Promise<string> {
  const api = window.otc.avatar
  if (!api) throw new Error('Avatar export API is unavailable')
  const speechMode = overlay.avatar.speechMode ?? 'ai'
  const fps = avatarRenderFps(session, overlay.duration)
  const fullKey = avatarFullPreviewKey(session, overlay)
  const compactKey = await compactCacheKey(fullKey)
  const cacheOpts = {
    inputPaths: avatarInputPaths(overlay, session),
    includeAiStamp: speechMode === 'ai',
    ...(options.leaseId ? { leaseId: options.leaseId } : {})
  }
  if (!options.forceRender) {
    const cached = await lookupCachedAvatarPath(api, overlay.id, fullKey, compactKey, speechMode, fps, cacheOpts, options.signal)
    if (cached) return cached
  }
  const rendered = await renderAvatarUnpersisted(overlay, session, api, fullKey, compactKey, cacheOpts, options)
  if (options.signal?.aborted) {
    await api.releaseRendered?.([rendered.output]).catch(() => undefined)
    throw new Error('Avatar rendering cancelled')
  }
  const finalPath = rendered.degraded
    ? rendered.output
    : await persistAvatarRender(api, rendered.compactKey, rendered.output, rendered.cacheOpts)
  if (options.signal?.aborted) {
    if (!isPersistedAvatarPath(finalPath)) await api.releaseRendered?.([finalPath]).catch(() => undefined)
    throw new Error('Avatar rendering cancelled')
  }
  if (!options.forceRender && isPersistedAvatarPath(finalPath)) {
    await pinAndHydratePreview(api, overlay.id, fullKey, finalPath, fps, currentAvatarCacheGeneration(), options.signal)
    throwIfAborted(options.signal)
  }
  return finalPath
}

export async function applyAvatarPreview(
  overlay: AvatarOverlay,
  session: EditSession,
  options: Omit<RenderAvatarOptions, 'forceRender'> = {}
): Promise<AppliedAvatarPreview> {
  const api = window.otc.avatar
  if (!api) throw new Error('Avatar export API is unavailable')
  const speechMode = overlay.avatar.speechMode ?? 'ai'
  const fullKey = avatarFullPreviewKey(session, overlay)
  const compactKey = await compactCacheKey(fullKey)
  const cacheOpts = { inputPaths: avatarInputPaths(overlay, session), includeAiStamp: speechMode === 'ai' }
  const generation = currentAvatarCacheGeneration()
  noteLatestOverlayKey(overlay.id, fullKey)
  const rendered = await renderAvatarUnpersisted(overlay, session, api, fullKey, compactKey, cacheOpts, { ...options, forceRender: true })
  let path = rendered.output
  let persisted = false
  let pinned = false
  try {
    throwIfAborted(options.signal)
    if (!isLatestOverlayKey(overlay.id, fullKey, generation)) throw new Error('Avatar rendering cancelled')
    if (!rendered.degraded) {
      path = await persistAvatarRender(api, rendered.compactKey, rendered.output, rendered.cacheOpts)
      persisted = isPersistedAvatarPath(path)
    }
    throwIfAborted(options.signal)
    if (!isLatestOverlayKey(overlay.id, fullKey, generation)) throw new Error('Avatar rendering cancelled')
    if (api.pinPreview) {
      if (!(await api.pinPreview(path))) throw new Error('Rendered avatar preview could not be pinned')
      pinned = true
    }
    throwIfAborted(options.signal)
    const url = await window.otc.getPathUrl(path)
    throwIfAborted(options.signal)
    if (!isLatestOverlayKey(overlay.id, fullKey, generation)) throw new Error('Avatar rendering cancelled')
    const applied: AppliedAvatarPreview = { path, url, key: fullKey, fps: rendered.fps, persisted }
    setAppliedAvatarPreview(overlay.id, applied)
    return applied
  } catch (error) {
    if (persisted && pinned) await api.unpinPreview?.(path).catch(() => undefined)
    else if (!persisted) await api.releaseRendered?.([path]).catch(() => undefined)
    throw error
  }
}
