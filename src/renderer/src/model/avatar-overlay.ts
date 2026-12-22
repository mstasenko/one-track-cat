import { createSculptQueue, type SculptQueue } from '../avatar/sculpt-queue'
import { avatarExpandedSize, defaultAvatarSettings, randomDroneSeed } from '@shared/avatar-types'
import { isShortCanvas } from '@shared/short-frame'
import type { AvatarAnalysisResult, AvatarOverlay, AvatarSpeechMode, EditSession } from '@shared/types'
import { deletionRange, makeId, timelineDuration } from './timeline'
import { segmentOutputDuration, segmentPlaybackRate } from '@shared/segment-time'
import { applyAvatarSettings, performFromRawFrames, type AvatarPerformance } from '../avatar/speech'
import { controller } from '../avatar/gaming'
import { createAvatarRenderer, type AvatarExportSession, type AvatarRenderer } from '../avatar/webgl'
import { ExportFallbackError } from '../avatar/pixel-pack'
import {
  avatarRenderDetail,
  avatarRenderFps,
  avatarRenderKey,
  clearAppliedAvatarPreviews,
  getAppliedAvatarPreview,
  setAppliedAvatarPreview,
  type AppliedAvatarPreview,
  type AvatarRenderProgress
} from './avatar-preview-cache'

export type { AppliedAvatarPreview, AvatarRenderProgress } from './avatar-preview-cache'
export {
  avatarRenderKey,
  clearAppliedAvatarPreviews,
  getAppliedAvatarPreview,
  subscribeAvatarPreviews
} from './avatar-preview-cache'

const ANALYSIS_CACHE_LIMIT = 4
const analysisCache = new Map<string, Promise<AvatarAnalysisResult>>()
const completedCacheKeys = new Set<string>()
let cacheGeneration = 0

export function clearAvatarRendererCache(): void {
  cacheGeneration += 1
  analysisCache.clear()
  completedCacheKeys.clear()
  clearAppliedAvatarPreviews()
}

export function defaultAvatarOverlay(session: EditSession, photoPath: string): AvatarOverlay {
  const total = Math.max(0.1, timelineDuration(session.segments))
  const range = deletionRange(session)
  const start = range ? range[0] : 0
  const duration = range ? Math.max(0.1, range[1] - range[0]) : total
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
    animation: 'fade',
    avatar: { ...defaultAvatarSettings, droneSeed: randomDroneSeed() }
  }
}

export function avatarTimelineKey(
  session: EditSession,
  start: number,
  duration: number,
  speechMode: AvatarSpeechMode = 'ai'
): string {
  const end = start + duration
  const sourceById = new Map(session.sources.map((s) => [s.id, `${s.metadata.path}:${s.metadata.modifiedAt}`]))
  // Clip segments and narrations to [start, end] so edits outside this Avatar span never invalidate its render (M4).
  let cursor = 0
  const clippedSegments: string[] = []
  for (const seg of session.segments) {
    const segDur = segmentOutputDuration(seg)
    const localStart = Math.max(0, start - cursor)
    const localEnd = Math.min(segDur, end - cursor)
    if (localEnd - localStart > 0.0005) {
      const src = sourceById.get(seg.sourceId) ?? seg.sourceId
      if (seg.kind === 'freeze') {
        clippedSegments.push(`f:${src}:${seg.sourceTime.toFixed(3)}:${(localEnd - localStart).toFixed(3)}`)
      } else {
        const rate = segmentPlaybackRate(seg)
        const s0 = seg.sourceStart + localStart * rate
        const s1 = seg.sourceStart + localEnd * rate
        clippedSegments.push(`v:${src}:${s0.toFixed(3)}:${s1.toFixed(3)}:${rate}`)
      }
    }
    cursor += segDur
  }
  const narrations = session.overlays
    .filter((o): o is Extract<EditSession['overlays'][number], { type: 'audio' }> =>
      o.type === 'audio' && Boolean(o.narration?.enabled) && o.start + o.duration > start + 0.0005 && o.start < end - 0.0005)
    .map((o) => `${o.id}:${o.path}:${o.start.toFixed(3)}:${o.duration.toFixed(3)}:${o.sourceIn.toFixed(3)}:${o.narration?.draftId ?? ''}`)
    .join('|')
  return `${clippedSegments.join('|')}#${narrations}#${speechMode}#${duration.toFixed(3)}`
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
  const generation = cacheGeneration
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
    if (generation === cacheGeneration && analysisCache.get(key) === pending) {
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
  pawReactivity: number
): AvatarPerformance {
  const controls = controller(analysis.motion, pawReactivity)
  return performFromRawFrames(analysis.speechFrames, controls, undefined, {
    swearSpans: analysis.swearSpans,
    aiTrack: analysis.aiTrack
  })
}

export interface RenderAvatarOptions {
  onProgress?: (progress: AvatarRenderProgress) => void
  signal?: AbortSignal
  forceRender?: boolean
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
    // Clear cached standard/fallback analyses so the fresh AI models are used immediately.
    cacheGeneration += 1
    analysisCache.clear()
    completedCacheKeys.clear()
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

export async function renderAvatarToWebm(
  overlay: AvatarOverlay,
  session: EditSession,
  options: RenderAvatarOptions = {}
): Promise<string> {
  const api = window.otc.avatar
  if (!api) throw new Error('Avatar export API is unavailable')
  const speechMode = overlay.avatar.speechMode ?? 'ai'
  const timelineKey = avatarTimelineKey(session, overlay.start, overlay.duration, speechMode)
  const renderKey = avatarRenderKey(timelineKey, overlay)
  if (!options.forceRender) {
    const existing = getAppliedAvatarPreview(overlay.id, renderKey)
    if (existing) return existing.path
  }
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
  const performance = buildAvatarPerformance(analysis, overlay.avatar.pawReactivity)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const renderer = await createAvatarRenderer(canvas, { photoUrl, coatUrl, preserveDrawingBuffer: true })
  const box = { x: overlay.x, y: overlay.y, width: overlay.width, height: overlay.height }
  const poseAt = (i: number) => applyAvatarSettings(performance.pose(i / fps), overlay.avatar, i / fps, overlay.duration, box)
  const softwareWebgl = gpuDiag?.gpuCompositing === 'disabled_off'
  const useStaticDesk = overlay.avatar.desk === 'gaming' && Boolean(renderer.enableStaticDesk?.())
  let exportSession: AvatarExportSession | null = softwareWebgl
    ? null
    : (renderer.createExportSession?.(width, height, { allowAsyncPbo: true }) ?? null)
  try {
    return await runAvatarRenderAttempt({
      renderer, api, width, height, fps, detail, totalFrames, poseAt, useStaticDesk, exportSession, options
    })
  } catch (error) {
    if (error instanceof ExportFallbackError && exportSession?.asyncPbo &&
      !options.signal?.aborted && !renderer.isContextLost()) {
      exportSession.dispose()
      exportSession = null
      return await runAvatarRenderAttempt({
        renderer, api, width, height, fps, detail, totalFrames, poseAt, useStaticDesk, exportSession: null, options
      })
    }
    throw error
  } finally {
    exportSession?.dispose()
    renderer.dispose()
    canvas.width = 0
    canvas.height = 0
  }
}

export async function applyAvatarPreview(
  overlay: AvatarOverlay,
  session: EditSession,
  options: Omit<RenderAvatarOptions, 'forceRender'> = {}
): Promise<AppliedAvatarPreview> {
  const speechMode = overlay.avatar.speechMode ?? 'ai'
  const timelineKey = avatarTimelineKey(session, overlay.start, overlay.duration, speechMode)
  const key = avatarRenderKey(timelineKey, overlay)
  const path = await renderAvatarToWebm(overlay, session, { ...options, forceRender: true })
  try {
    throwIfAborted(options.signal)
    const pinApi = window.otc.avatar?.pinPreview
    if (pinApi && !(await pinApi(path))) {
      throw new Error('Rendered avatar preview could not be pinned')
    }
    throwIfAborted(options.signal)
    const url = await window.otc.getPathUrl(path)
    throwIfAborted(options.signal)
    const applied: AppliedAvatarPreview = { path, url, key, fps: avatarRenderFps(session, overlay.duration) }
    setAppliedAvatarPreview(overlay.id, applied)
    return applied
  } catch (error) {
    await window.otc.avatar?.releaseRendered?.([path]).catch(() => undefined)
    throw error
  }
}
