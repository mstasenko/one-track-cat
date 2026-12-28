import { join } from 'node:path'
import type { AvatarAiSpeechTrack } from '../avatar-types'
import { avatarWorkerScriptPath } from './avatar-models'
import { detectSwearSpansFromWords, type TimedWord } from './avatar-profanity'
import { detectWordCuesFromWords } from './avatar-word-cues'
import { accessibleIntelDecodeDevices, hardwareLabelForRenderNode } from './export-encoder'
import { restrictedIntelRenderNode } from './intel-device'
import { authorizationUnavailable, readJsonLines, spawnPackPython } from './pack-python'

const MAX_LINE_BYTES = 64_000_000

export interface AvatarAiAnalyzeOptions {
  packDir: string
  modelsDir: string
  audioPath: string
  enableEmotion?: boolean
  enableSeparator?: boolean
  separatorXml?: string | null
  workerScript?: string
  cpuOnly?: boolean
  signal?: AbortSignal
  onProgress?: (stage: string, fraction: number) => void
}

interface WorkerRawResult {
  frameRate?: number
  hardware?: string
  separated?: boolean
  mainVoice?: number[]
  vad?: number[]
  seal?: number[]
  open?: number[]
  spread?: number[]
  round?: number[]
  hap?: number[]
  ang?: number[]
  sad?: number[]
  words?: unknown[]
}

function normalizedArray(value: unknown, maxLen: number): number[] {
  if (!Array.isArray(value)) return []
  const count = Math.min(value.length, maxLen)
  const out: number[] = Array.from({ length: count }, () => 0)
  for (let i = 0; i < count; i += 1) {
    const n = Number(value[i])
    out[i] = Number.isFinite(n) ? Math.max(0, Math.min(1, n / 1000)) : 0
  }
  return out
}

function parseWorkerWords(rawWords: unknown, maxDuration: number): TimedWord[] {
  if (!Array.isArray(rawWords)) return []
  const words: TimedWord[] = []
  for (const w of rawWords.slice(0, 40_000)) {
    if (w === null || typeof w !== 'object') continue
    const item = w as Partial<TimedWord>
    if (typeof item.start !== 'number' || typeof item.end !== 'number' || typeof item.text !== 'string') continue
    if (!Number.isFinite(item.start) || !Number.isFinite(item.end) || item.text.length > 160) continue
    const start = Math.max(0, item.start)
    const end = Math.min(maxDuration, item.end)
    if (end > start) words.push({ start, end, text: item.text })
  }
  return words
}

function parseWorkerResult(raw: WorkerRawResult): { track: AvatarAiSpeechTrack; words: TimedWord[] } {
  const maxFrames = 720_005
  const frameRate = typeof raw.frameRate === 'number' && Number.isFinite(raw.frameRate) && raw.frameRate > 0 ? raw.frameRate : 100
  const words = parseWorkerWords(raw.words, maxFrames / frameRate)
  const swearSpans = detectSwearSpansFromWords(words)
  const wordCues = detectWordCuesFromWords(words)
  return {
    words,
    track: {
      frameRate,
      hardware: raw.hardware === 'dGPU' ? 'dGPU' : 'CPU',
      separated: Boolean(raw.separated),
      ...(Array.isArray(raw.mainVoice) && raw.mainVoice.length === raw.vad?.length
        ? { mainVoice: normalizedArray(raw.mainVoice, maxFrames) } : {}),
      vad: normalizedArray(raw.vad, maxFrames),
      seal: normalizedArray(raw.seal, maxFrames),
      open: normalizedArray(raw.open, maxFrames),
      spread: normalizedArray(raw.spread, maxFrames),
      round: normalizedArray(raw.round, maxFrames),
      hap: normalizedArray(raw.hap, maxFrames),
      ang: normalizedArray(raw.ang, maxFrames),
      sad: normalizedArray(raw.sad, maxFrames),
      swearSpans,
      ...(wordCues.length > 0 ? { wordCues } : {})
    }
  }
}

export async function resolveElevatedAvatarNode(useCpuOnly: boolean): Promise<string | undefined> {
  if (useCpuOnly) return undefined
  for (const node of await accessibleIntelDecodeDevices()) {
    if ((await hardwareLabelForRenderNode(node)) === 'dGPU') return undefined
  }
  return restrictedIntelRenderNode()
}

async function runAvatarAiWorkerAttempt(
  options: AvatarAiAnalyzeOptions,
  cpuFallback: boolean
): Promise<AvatarAiSpeechTrack> {
  const python = join(options.packDir, 'runtime', 'bin', 'python')
  const script = options.workerScript ?? avatarWorkerScriptPath()
  const useCpuOnly = (options.cpuOnly ?? false) || cpuFallback || process.env.otc_CPU_ONLY === '1'
  const args = ['-B', script, '--pack', options.packDir, '--models', options.modelsDir]
  if (useCpuOnly) args.push('--cpu')
  const elevated = await resolveElevatedAvatarNode(useCpuOnly)
  if (options.signal?.aborted) throw new Error('Avatar AI analysis cancelled')
  const child = spawnPackPython(python, args, Boolean(elevated))
  let readyReceived = false
  let settled = false
  const cleanup = (): void => {
    // EOF triggers cooperative worker exit; never SIGKILL a pkexec wrapper and orphan its root child.
    try { child.stdin.end() } catch { /* ignore */ }
    if (!elevated && child.exitCode === null) child.kill('SIGKILL')
  }
  const onAbort = (): void => cleanup()
  options.signal?.addEventListener('abort', onAbort, { once: true })

  return new Promise<AvatarAiSpeechTrack>((resolve, reject) => {
    const finish = (error: Error | null, result?: AvatarAiSpeechTrack): void => {
      if (settled) return
      settled = true
      options.signal?.removeEventListener('abort', onAbort)
      if (error) {
        cleanup()
        reject(error)
      } else if (result) {
        try { child.stdin.write(`${JSON.stringify({ action: 'close' })}\n`) } catch { /* ignore */ }
        try { child.stdin.end() } catch { /* ignore */ }
        resolve(result)
      }
    }
    const diagnostic = readJsonLines(child, MAX_LINE_BYTES, (message) => {
      const msg = message as {
        ready?: boolean
        progress?: { stage?: string; fraction?: number }
        result?: WorkerRawResult
        error?: string
      }
      if (msg.ready) {
        if (options.signal?.aborted) {
          finish(new Error('Avatar AI analysis cancelled'))
          return
        }
        readyReceived = true
        const payload = {
          action: 'analyze',
          audioPath: options.audioPath,
          modelsDir: options.modelsDir,
          enableEmotion: options.enableEmotion ?? true,
          enableSeparator: Boolean(options.enableSeparator && options.separatorXml),
          separatorXml: options.separatorXml ?? null
        }
        child.stdin.write(`${JSON.stringify(payload)}\n`, (err) => {
          if (err) finish(err)
        })
      } else if (msg.progress) {
        options.onProgress?.(msg.progress.stage ?? 'Analyzing speech', msg.progress.fraction ?? 0)
      } else if (typeof msg.error === 'string') {
        // An exception without text (MemoryError()) arrives as an empty error and must still end the analysis.
        finish(new Error(msg.error || 'Avatar AI worker failed'))
      } else if (msg.result) {
        finish(null, parseWorkerResult(msg.result).track)
      }
    }, (tooLarge) => {
      finish(new Error(tooLarge ? 'Avatar AI worker response exceeded size limit' : 'Invalid Avatar AI worker response'))
    })
    child.stdin.on('error', (err) => finish(err))
    child.once('error', (err) => finish(err))
    child.once('close', (code) => {
      if (settled) return
      const aborted = Boolean(options.signal?.aborted)
      if (!aborted && authorizationUnavailable(Boolean(elevated), readyReceived, code)) {
        settled = true
        options.signal?.removeEventListener('abort', onAbort)
        options.onProgress?.('GPU authorization unavailable; continuing using CPU', 0)
        runAvatarAiWorkerAttempt(options, true).then(resolve, reject)
        return
      }
      finish(new Error(aborted
        ? 'Avatar AI analysis cancelled'
        : `Avatar AI worker exited (${code}): ${diagnostic().trim()}`))
    })
  })
}

export async function runAvatarAiWorker(options: AvatarAiAnalyzeOptions): Promise<AvatarAiSpeechTrack> {
  return runAvatarAiWorkerAttempt(options, false)
}
