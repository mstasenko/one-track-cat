import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createWriteStream } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import type {
  AvatarAiSpeechTrack, AvatarAnalysisResult, AvatarSpeechMode,
  AvatarSwearSpan, AvatarWordCue, ExportRequest, HardwareLabel, SourceSegment
} from '../types'
import type { NarrationPhrase } from '../narration-transcript'
import { segmentOutputDuration, segmentPlaybackRate, timelineDuration } from '../segment-time'
import { audioTempoFilter } from './segment-audio'
import { ffmpegPath } from './binaries'
import { accessibleIntelDecodeDevices, hardwareLabelForRenderNode } from './export-encoder'
import { ffmpegEnvironment } from './ffmpeg-environment'
import {
  AVATAR_MAX_MOTION_FRAMES,
  AVATAR_MOTION_HEIGHT,
  AVATAR_MOTION_WIDTH,
  collectMotionRawFrames,
  finalizeMotionFrames,
  mergeMotionChunks,
  motionPlan,
  motionRawFrameCount,
  pairMotionFrames,
  type MotionPlan,
  type MotionRawChunk
} from './avatar-motion'
import { AVATAR_MAX_AUDIO_SECONDS, analyzeSpeechStream } from './avatar-speech-stream'
import { detectSwearSpansFromNarrationPhrases, mainNarrationSpans, mergeSwearSpans } from './avatar-profanity'
import { detectWordCuesFromNarrationPhrases, filterMainSpeakerWordCues, mergeWordCues } from './avatar-word-cues'
import { defaultAvatarModelsRoot, findAvatarAiRuntimePack, getAvatarAiStatus, voiceSeparatorModelPath } from './avatar-models'
import { runAvatarAiWorker } from './avatar-ai-worker'

export const AVATAR_AUDIO_RATE = 16000
const MAX_CACHE_ENTRIES = 4
const MAX_MOTION_FRAMES = AVATAR_MAX_MOTION_FRAMES
const MAX_AUDIO_SECONDS = AVATAR_MAX_AUDIO_SECONDS

interface TimelinePart {
  segment: SourceSegment
  start: number
  end: number
  outStart: number
  outEnd: number
}

const analysisCache = new Map<string, AvatarAnalysisResult>()
const motionCache = new Map<string, AvatarAnalysisResult['motion']>()
let cacheGeneration = 0

export function clearAvatarAnalysisCache(): void {
  cacheGeneration += 1
  analysisCache.clear()
  motionCache.clear()
}

function motionCacheKey(request: ExportRequest, range: readonly [number, number], plan: MotionPlan): string {
  const hash = createHash('sha256')
  hash.update(JSON.stringify({
    range,
    fps: plan.fps,
    sources: request.sources.map((s) => ({ id: s.id, path: s.metadata.path, size: s.metadata.size, mtime: s.metadata.modifiedAt, dur: s.metadata.duration })),
    segments: request.segments
  }))
  return hash.digest('hex')
}

function selectedParts(request: ExportRequest, start: number, end: number): TimelinePart[] {
  let cursor = 0
  const parts: TimelinePart[] = []
  for (const segment of request.segments) {
    const duration = segmentOutputDuration(segment)
    const localStart = Math.max(0, start - cursor)
    const localEnd = Math.min(duration, end - cursor)
    if (localEnd - localStart > 0.0005) {
      parts.push({
        segment,
        start: localStart,
        end: localEnd,
        outStart: cursor + localStart - start,
        outEnd: cursor + localEnd - start
      })
    }
    cursor += duration
  }
  return parts
}

function activeNarrationOverlays(request: ExportRequest, start: number, end: number) {
  return request.overlays.filter(
    (overlay): overlay is Extract<ExportRequest['overlays'][number], { type: 'audio' }> =>
      overlay.type === 'audio' &&
      Boolean(overlay.narration?.enabled) &&
      overlay.start + overlay.duration > start + 0.0005 &&
      overlay.start < end - 0.0005
  )
}

function cacheKey(request: ExportRequest, range: readonly [number, number], speechMode: AvatarSpeechMode): string {
  const hash = createHash('sha256')
  const narrations = activeNarrationOverlays(request, range[0], range[1]).map((n) => ({
    path: n.path, start: n.start, duration: n.duration, sourceIn: n.sourceIn, draftId: n.narration?.draftId
  }))
  hash.update(JSON.stringify({
    range,
    speechMode,
    sources: request.sources.map((s) => ({ id: s.id, path: s.metadata.path, mtime: s.metadata.modifiedAt, dur: s.metadata.duration, hasAudio: s.metadata.hasAudio })),
    segments: request.segments,
    narrations
  }))
  return hash.digest('hex')
}

export function buildAvatarAudioArgs(request: ExportRequest, range: readonly [number, number]): string[] {
  const [start, rawEnd] = range
  const end = Math.min(rawEnd, start + MAX_AUDIO_SECONDS)
  const parts = selectedParts(request, start, end)
  const totalSamples = Math.max(1, Math.round((end - start) * AVATAR_AUDIO_RATE))
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin']
  const filters: string[] = []
  let inputCount = 0
  for (const [order, part] of parts.entries()) {
    // Cumulative integer sample boundaries prevent multi-segment speed drift.
    const partSamples = Math.max(1, Math.round(part.outEnd * AVATAR_AUDIO_RATE) - Math.round(part.outStart * AVATAR_AUDIO_RATE))
    const source = request.sources.find((s) => s.id === part.segment.sourceId)?.metadata
    if (!source) throw new Error('Avatar audio source is missing')
    if (part.segment.kind === 'freeze' || !source.hasAudio) {
      filters.push(`anullsrc=r=${AVATAR_AUDIO_RATE}:cl=mono,atrim=end_sample=${partSamples}[aa${order}]`)
      continue
    }
    const rate = segmentPlaybackRate(part.segment)
    const seek = part.segment.sourceStart + part.start * rate
    const sourceSpan = (part.end - part.start) * rate
    args.push('-ss', seek.toFixed(6), '-t', sourceSpan.toFixed(6), '-vn', '-sn', '-dn', '-threads', '2', '-i', source.path)
    // As in the export: a late track keeps its place, and padding of a part without audio gets timestamps for concat.
    filters.push(`[${inputCount}:a:0]aresample=async=1:first_pts=0,${audioTempoFilter(rate)},aresample=${AVATAR_AUDIO_RATE},aformat=sample_fmts=flt:channel_layouts=mono,apad=whole_len=${partSamples},atrim=end_sample=${partSamples},asetpts=N/SR/TB[aa${order}]`)
    inputCount += 1
  }
  const labels = parts.map((_, i) => `[aa${i}]`).join('')
  filters.push(parts.length > 1
    ? `${labels}concat=n=${parts.length}:v=0:a=1,apad=whole_len=${totalSamples},atrim=end_sample=${totalSamples}[basea]`
    : `${labels}apad=whole_len=${totalSamples},atrim=end_sample=${totalSamples}[basea]`)

  // Prefer enabled Re-voice narration audio over the base track where it applies.
  const narrations = activeNarrationOverlays(request, start, end)
  if (narrations.length === 0) {
    filters.push('[basea]anull[aout]')
  } else {
    const mixInputs = ['[basea]']
    const muteExprs: string[] = []
    for (const [idx, nar] of narrations.entries()) {
      const clipStart = Math.max(start, nar.start)
      const clipEnd = Math.min(end, nar.start + nar.duration)
      const relStart = clipStart - start
      const relDur = Math.max(0.001, clipEnd - clipStart)
      const seekIn = nar.sourceIn + (clipStart - nar.start)
      const delayMs = Math.round(relStart * 1000)
      args.push('-ss', seekIn.toFixed(6), '-t', relDur.toFixed(6), '-vn', '-sn', '-dn', '-threads', '2', '-i', nar.path)
      filters.push(`[${inputCount}:a:0]asetpts=PTS-STARTPTS,aresample=${AVATAR_AUDIO_RATE},aformat=sample_fmts=flt:channel_layouts=mono,adelay=${delayMs}|${delayMs}[na${idx}]`)
      inputCount += 1
      mixInputs.push(`[na${idx}]`)
      muteExprs.push(`between(t,${relStart.toFixed(6)},${(relStart + relDur).toFixed(6)})`)
    }
    filters.push(`[basea]volume='if(${muteExprs.join('+')},0,1)':eval=frame[mutedbase]`)
    mixInputs[0] = '[mutedbase]'
    filters.push(`${mixInputs.join('')}amix=inputs=${mixInputs.length}:duration=first:normalize=0,apad=whole_len=${totalSamples},atrim=end_sample=${totalSamples}[aout]`)
  }
  return [...args, '-filter_complex_threads', '2', '-filter_complex', filters.join(';'),
    '-map', '[aout]', '-f', 'f32le', '-ac', '1', '-ar', String(AVATAR_AUDIO_RATE), 'pipe:1']
}

export function buildAvatarMotionArgs(
  request: ExportRequest,
  range: readonly [number, number],
  plan: MotionPlan,
  vaapiDevice?: string
): string[] {
  const [start, rawEnd] = range
  // The cap counts motion frames (pairs), not decoded frames.
  const maxSpan = Math.min(MAX_AUDIO_SECONDS, MAX_MOTION_FRAMES / Math.max(1, plan.fps))
  const end = Math.min(rawEnd, start + maxSpan)
  const parts = selectedParts(request, start, end)
  const fps = plan.fps * plan.stride
  const totalFrames = Math.max(1, Math.round((end - start) * plan.fps)) * plan.stride
  // Contiguous timestamps after the selection: the raw muxer is constant rate and would repeat frames into the gaps.
  const keepPairs = plan.stride > 1 ? `,select='lt(mod(n,${plan.stride}),2)',setpts=N/${fps.toFixed(4)}/TB` : ''
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin']
  const filters: string[] = []
  let inputCount = 0
  const scale = vaapiDevice
    ? `scale_vaapi=w=${AVATAR_MOTION_WIDTH}:h=${AVATAR_MOTION_HEIGHT}:format=nv12,hwdownload,format=nv12,format=gray,setsar=1`
    : `scale=${AVATAR_MOTION_WIDTH}:${AVATAR_MOTION_HEIGHT}:flags=area,format=gray,setsar=1`
  const hwaccelArgs = vaapiDevice
    ? ['-hwaccel', 'vaapi', '-hwaccel_device', vaapiDevice, '-hwaccel_output_format', 'vaapi']
    : []
  // Scale only kept frames for single clips or strictly homogeneous ordinary multi-cut sequences.
  const firstMeta = request.sources.find((s) => s.id === parts[0]?.segment.sourceId)?.metadata
  const lateScale = parts.length > 0 && Boolean(firstMeta) && parts.every((part) => {
    if (part.segment.kind === 'freeze' || !firstMeta) return false
    const meta = request.sources.find((s) => s.id === part.segment.sourceId)?.metadata
    if (!meta) return false
    return meta.width === firstMeta.width && meta.height === firstMeta.height &&
      meta.fps === firstMeta.fps && meta.videoCodec === firstMeta.videoCodec
  })
  for (const [order, part] of parts.entries()) {
    const duration = part.end - part.start
    const source = request.sources.find((s) => s.id === part.segment.sourceId)?.metadata
    if (!source) throw new Error('Avatar video source is missing')
    if (part.segment.kind === 'freeze') {
      args.push(...hwaccelArgs, '-ss', part.segment.sourceTime.toFixed(6), '-t', '0.1', '-an', '-sn', '-dn', '-threads', '2', '-i', source.path)
      filters.push(`[${inputCount}:v:0]select='eq(n,0)',${scale},fps=${fps.toFixed(4)},tpad=stop_mode=clone:stop_duration=${duration.toFixed(6)},trim=duration=${duration.toFixed(6)},setpts=PTS-STARTPTS[mv${order}]`)
      inputCount += 1
      continue
    }
    const rate = segmentPlaybackRate(part.segment)
    const seek = part.segment.sourceStart + part.start * rate
    const sourceSpan = duration * rate
    // On CPU, skip deblocking loop filter and allow multi-thread decode for fast 96x54 optical flow.
    const decodeArgs = vaapiDevice ? hwaccelArgs : ['-skip_loop_filter', 'all', '-threads', '0']
    args.push(...decodeArgs, '-ss', seek.toFixed(6), '-t', sourceSpan.toFixed(6), '-an', '-sn', '-dn', '-i', source.path)
    // Preserve continuous PTS across speed cuts, resample once after concat for exact timing.
    filters.push(`[${inputCount}:v:0]setpts=(PTS-STARTPTS)/${rate},${lateScale ? '' : scale + ','}trim=duration=${duration.toFixed(6)},setpts=PTS-STARTPTS[mv${order}]`)
    inputCount += 1
  }
  const labels = parts.map((_, i) => `[mv${i}]`).join('')
  const lateScaleSuffix = lateScale ? ',' + scale : ''
  filters.push(parts.length > 1
    ? `${labels}concat=n=${parts.length}:v=1:a=0,fps=${fps.toFixed(4)},trim=end_frame=${totalFrames}${keepPairs}${lateScaleSuffix}[vout]`
    : `${labels}fps=${fps.toFixed(4)},trim=end_frame=${totalFrames}${keepPairs}${lateScaleSuffix}[vout]`)
  return [...args, '-filter_complex_threads', '2', '-filter_complex', filters.join(';'),
    '-map', '[vout]', '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1']
}

function killIfAlive(child: ChildProcess | undefined): void {
  if (child?.exitCode === null) child.kill('SIGKILL')
}

async function collectNarrationTextSignals(
  request: ExportRequest, start: number, end: number
): Promise<{ swears: AvatarSwearSpan[]; wordCues: AvatarWordCue[] }> {
  const narrations = activeNarrationOverlays(request, start, end)
  if (narrations.length === 0) return { swears: [], wordCues: [] }
  let userData: string
  try { userData = app.getPath('userData') } catch { return { swears: [], wordCues: [] } }
  const swears: AvatarSwearSpan[] = [], wordCues: AvatarWordCue[] = []
  for (const nar of narrations) {
    const draftId = nar.narration?.draftId
    if (!draftId || !/^[a-f0-9-]{36}$/.test(draftId)) continue
    try {
      const raw = JSON.parse(await readFile(join(userData, 'narration', draftId, 'draft.json'), 'utf8')) as { phrases?: NarrationPhrase[] }
      if (!Array.isArray(raw.phrases)) continue
      const offset = nar.start - nar.sourceIn
      swears.push(...detectSwearSpansFromNarrationPhrases(raw.phrases, offset, start, end, nar.start, nar.start + nar.duration))
      wordCues.push(...detectWordCuesFromNarrationPhrases(raw.phrases, offset, start, end, nar.start, nar.start + nar.duration))
    } catch {
      // Missing or unreadable narration draft falls back cleanly without blocking avatar analysis.
    }
  }
  return { swears, wordCues }
}

async function runSpeechExtractWithOptionalPcm(
  args: string[],
  children: ChildProcess[],
  pcmPath?: string
): Promise<AvatarAnalysisResult['speechFrames']> {
  const executable = ffmpegPath()
  const child = spawn(executable, args, { stdio: ['ignore', 'pipe', 'pipe'], env: ffmpegEnvironment(executable) })
  children.push(child)
  let stderr = ''
  child.stderr.on('data', (chunk: Buffer) => {
    stderr = (stderr + chunk.toString('utf8')).slice(-2000)
  })
  const done = new Promise<number | null>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
  })
  const drainAbort = new AbortController()
  const writer = pcmPath ? createWriteStream(pcmPath, { mode: 0o600 }) : null
  const writeDone = writer
    ? new Promise<void>((resolve, reject) => {
      writer.once('finish', resolve)
      writer.on('error', (err) => {
        reject(err)
        drainAbort.abort(err)
      })
    })
    : Promise.resolve()
  const writeChunk = writer
    ? async (chunk: Buffer): Promise<void> => {
      if (writer.errored) throw writer.errored
      if (!writer.destroyed && !writer.write(chunk)) {
        await once(writer, 'drain', { signal: drainAbort.signal })
      }
    }
    : undefined
  try {
    const speechTask = analyzeSpeechStream(child.stdout, AVATAR_AUDIO_RATE, undefined, writeChunk)
      .finally(() => { if (writer && !writer.destroyed) writer.end() })
    const [speechFrames, code] = await Promise.all([speechTask, done, writeDone])
    if (code !== 0) throw new Error(`Avatar audio analysis failed: ${stderr.trim() || `exit ${code}`}`)
    return speechFrames
  } finally {
    drainAbort.abort()
    writer?.destroy()
    killIfAlive(child)
  }
}

async function resolveAiSpeechContext(): Promise<{ packDir: string; separatorAvailable: boolean } | null> {
  const packDir = await findAvatarAiRuntimePack()
  if (!packDir) return null
  const status = await getAvatarAiStatus({ runtimePack: packDir }).catch(() => undefined)
  if (!status?.runtimeAvailable || !status.modelsInstalled) return null
  return { packDir, separatorAvailable: status.separatorAvailable }
}

async function maybeRunAiSpeech(
  pcmPath: string,
  hasNarration: boolean,
  aiContext: { packDir: string; separatorAvailable: boolean },
  signal?: AbortSignal
): Promise<AvatarAiSpeechTrack | undefined> {
  return runAvatarAiWorker({
    packDir: aiContext.packDir,
    modelsDir: defaultAvatarModelsRoot(),
    audioPath: pcmPath,
    enableEmotion: true,
    enableSeparator: !hasNarration && aiContext.separatorAvailable,
    separatorXml: aiContext.separatorAvailable ? voiceSeparatorModelPath() : null,
    signal
  }).catch(() => undefined)
}

/** Parallel dual-VDBOX split is beneficial only on discrete Intel GPUs for spans >= 60 s. */
export function motionSplitPlan(
  range: readonly [number, number],
  fps: number,
  hardwareLabel: HardwareLabel | undefined
): { mid: number; firstFrames: number; secondFrames: number } | null {
  const [start, end] = range
  if (hardwareLabel !== 'dGPU' || end - start < 60) return null
  const totalFrames = Math.max(1, Math.round((end - start) * fps))
  if (totalFrames < 2) return null
  const firstFrames = Math.floor(totalFrames / 2)
  return { mid: start + firstFrames / fps, firstFrames, secondFrames: totalFrames - firstFrames }
}

async function runMotionChunk(args: string[], maxFrames: number, children: ChildProcess[]): Promise<MotionRawChunk> {
  const executable = ffmpegPath()
  const child = spawn(executable, args, { stdio: ['ignore', 'pipe', 'pipe'], env: ffmpegEnvironment(executable) })
  children.push(child)
  let stderr = ''
  child.stderr.on('data', (chunk: Buffer) => {
    stderr = (stderr + chunk.toString('utf8')).slice(-2000)
  })
  const done = new Promise<number | null>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
  })
  try {
    const [rawChunk, code] = await Promise.all([collectMotionRawFrames(child.stdout, maxFrames), done])
    if (code !== 0) throw new Error(`Avatar motion analysis failed: ${stderr.trim() || `exit ${code}`}`)
    return rawChunk
  } finally {
    killIfAlive(child)
  }
}

async function runMotionExtract(args: string[], plan: MotionPlan, children: ChildProcess[]): Promise<AvatarAnalysisResult['motion']> {
  const { rawFrames } = await runMotionChunk(args, motionRawFrameCount(MAX_MOTION_FRAMES, plan.stride), children)
  return finalizeMotionFrames(pairMotionFrames(rawFrames, plan.stride), plan.fps)
}

async function runParallelVaapiMotion(
  request: ExportRequest,
  range: readonly [number, number],
  motion: MotionPlan,
  vaapiDevice: string,
  plan: { mid: number; firstFrames: number; secondFrames: number },
  children: ChildProcess[]
): Promise<AvatarAnalysisResult['motion'] | null> {
  const localChildren: ChildProcess[] = []
  const chunk = (from: number, to: number, frames: number): Promise<MotionRawChunk> =>
    runMotionChunk(buildAvatarMotionArgs(request, [from, to], motion, vaapiDevice), motionRawFrameCount(frames, motion.stride), localChildren)
  try {
    const [first, second] = await Promise.all([
      chunk(range[0], plan.mid, plan.firstFrames),
      chunk(plan.mid, range[1], plan.secondFrames)
    ]).finally(() => { children.push(...localChildren) })
    if (first.rawFrames.length === 0 || second.rawFrames.length === 0) return null
    return mergeMotionChunks(first, second, motion.fps, motion.stride)
  } catch {
    localChildren.forEach(killIfAlive)
    return null
  }
}

async function runMotionExtractPreferred(
  request: ExportRequest,
  range: readonly [number, number],
  plan: MotionPlan,
  children: ChildProcess[]
): Promise<AvatarAnalysisResult['motion']> {
  for (const vaapiDevice of await accessibleIntelDecodeDevices()) {
    const split = motionSplitPlan(range, plan.fps, await hardwareLabelForRenderNode(vaapiDevice))
    if (split) {
      const merged = await runParallelVaapiMotion(request, range, plan, vaapiDevice, split, children)
      if (merged) return merged
    }
    try {
      const motion = await runMotionExtract(buildAvatarMotionArgs(request, range, plan, vaapiDevice), plan, children)
      if (motion.frames.length > 0) return motion
    } catch {
      // Unsupported node, codec, or surface format falls through to the next Intel node, then CPU.
    }
  }
  return runMotionExtract(buildAvatarMotionArgs(request, range, plan), plan, children)
}

/** Inserts into a bounded cache, evicting its oldest entry when it is full. */
function remember<V>(cache: Map<string, V>, key: string, value: V): void {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(key, value)
}

export async function analyzeAvatarTimeline(
  request: ExportRequest,
  range: readonly [number, number],
  speechMode: AvatarSpeechMode = 'ai'
): Promise<AvatarAnalysisResult> {
  const total = timelineDuration(request.segments)
  const start = Math.max(0, Math.min(total, range[0]))
  const end = Math.max(start, Math.min(total, range[1]))
  if (end - start <= 0.001) {
    return { sampleRate: AVATAR_AUDIO_RATE, speechFrames: [], motion: { fps: 25, width: AVATAR_MOTION_WIDTH, frames: [] }, speechTier: 'dsp' }
  }
  const generation = cacheGeneration
  const key = cacheKey(request, [start, end], speechMode)
  const cached = analysisCache.get(key)
  if (cached) return cached
  const plan = motionPlan(end - start)
  const motionKey = motionCacheKey(request, [start, end], plan)
  const cachedMotion = motionCache.get(motionKey)
  const audioArgs = buildAvatarAudioArgs(request, [start, end])
  const hasNarration = activeNarrationOverlays(request, start, end).length > 0
  // Check AI runtime & model availability before allocating tmpfs PCM storage.
  const aiContext = speechMode === 'ai' ? await resolveAiSpeechContext() : null
  const tempDir = aiContext ? await mkdtemp(join(tmpdir(), 'otc-avatar-ai-')) : null
  const pcmPath = tempDir ? join(tempDir, 'speech.f32') : undefined
  const children: ChildProcess[] = []
  const aiAbort = new AbortController()
  try {
    // Overlap AI speech inference with hardware VAAPI motion decode so long videos finish faster.
    const speechAndAi = (async () => {
      const speechFrames = await runSpeechExtractWithOptionalPcm(audioArgs, children, pcmPath)
      const aiTrack = pcmPath && aiContext
        ? await maybeRunAiSpeech(pcmPath, hasNarration, aiContext, aiAbort.signal)
        : undefined
      return { speechFrames, aiTrack }
    })()
    const [{ speechFrames, aiTrack }, motion, narrationText] = await Promise.all([
      speechAndAi,
      cachedMotion ? Promise.resolve(cachedMotion) : runMotionExtractPreferred(request, [start, end], plan, children),
      collectNarrationTextSignals(request, start, end)
    ])
    const swearSpans = mergeSwearSpans([...mainNarrationSpans(narrationText.swears, aiTrack), ...(aiTrack?.swearSpans ?? [])])
    const wordCues = mergeWordCues([...filterMainSpeakerWordCues(narrationText.wordCues, aiTrack), ...(aiTrack?.wordCues ?? [])])
    const speechTier = aiTrack ? 'ai-precision' : (hasNarration ? 'voice-reused' : 'dsp')
    const result: AvatarAnalysisResult = {
      sampleRate: AVATAR_AUDIO_RATE, speechFrames, motion, speechTier,
      ...(swearSpans.length > 0 ? { swearSpans } : {}),
      ...(wordCues.length > 0 ? { wordCues } : {}),
      ...(aiTrack ? { aiTrack } : {})
    }
    if (generation === cacheGeneration) {
      if (!cachedMotion) remember(motionCache, motionKey, motion)
      if (speechMode !== 'ai' || aiTrack) remember(analysisCache, key, result)
    }
    return result
  } catch (error) {
    aiAbort.abort()
    children.forEach(killIfAlive)
    throw error
  } finally {
    if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
  }
}
