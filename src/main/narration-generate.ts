import { spawn } from 'node:child_process'
import { open, rename, stat, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { storedNarrationVoiceReference, type NarrationDraft } from './narration-analysis'
import type { NarrationWorker } from './narration-worker'
import { ffmpegPath } from './binaries'
import { narrationFfmpeg, narrationMixGraph, narrationWindowFilter, silenceNarrationTails } from './narration-audio'
import { narrationSpeechTailRanges } from '../narration-subtitles'
import { placeNarration, narrationDurationSamples, narrationSampleRate, narrationMaxSentenceSeconds, NarrationTimingError, type NarrationPlacement } from '../narration'
import { parseNarrationPauses, type NarrationPauseText } from '../narration-pauses'
import { fitNarrationOverruns } from './narration-fit'
import type { NarrationVoiceAnchor } from './narration-voices'

const referenceTailSeconds = 0.2
const voiceCacheVersion = 'voice-fp16-10steps-shared-reference-v6-context6'

interface GeneratedPart {
  text: string
  pauseBefore: number
  output: string
}

interface GeneratedPhrase {
  id: string
  text: string
  revisedText: string
  start: number
  end: number
  needsTimingReview: boolean
  referenceEnd?: number
  referenceText?: string
  generatedTempo?: number
  reference: string
  referenceTextForVoice: string
  output: string
  originalIndex: number
  pauseText?: NarrationPauseText
  parts?: GeneratedPart[]
  generatedDuration?: number
}

interface SynthesisPhrase {
  text: string
  reference: string
  referenceText: string
  output: string
}

function requirePhraseTiming(phrase: NarrationDraft['phrases'][number]): void {
  if (phrase.needsTimingReview || !Number.isFinite(phrase.start) || !Number.isFinite(phrase.end) ||
      phrase.start < 0 || phrase.end <= phrase.start || phrase.end - phrase.start > narrationMaxSentenceSeconds) {
    throw new Error('Review phrase timing before recreating its voice')
  }
}

async function assemblePauseAudio(parts: readonly GeneratedPart[], trailingPause: number, output: string,
  temporaryDirectory: string, version: string, signal: AbortSignal): Promise<void> {
  const inputs: string[] = []
  const filters: string[] = []
  const labels: string[] = []
  const addInput = (path: string, silenceSamples?: number): void => {
    const index = inputs.length
    inputs.push(path)
    const label = `part${index}`
    const trim = silenceSamples === undefined ? '' : `,atrim=end_sample=${silenceSamples}`
    filters.push(`[${index}:a]aresample=${narrationSampleRate},aformat=sample_fmts=fltp:channel_layouts=mono${trim},asetpts=PTS-STARTPTS[${label}]`)
    labels.push(`[${label}]`)
  }
  for (const part of parts) {
    const pauseSamples = Math.round(part.pauseBefore * narrationSampleRate)
    if (pauseSamples) addInput(`anullsrc=r=${narrationSampleRate}:cl=mono:d=${part.pauseBefore}`, pauseSamples)
    addInput(part.output)
  }
  const trailingSamples = Math.round(trailingPause * narrationSampleRate)
  if (trailingSamples) addInput(`anullsrc=r=${narrationSampleRate}:cl=mono:d=${trailingPause}`, trailingSamples)
  if (!labels.length) throw new Error('Narration pause marker has no audio parts')
  const temporary = join(temporaryDirectory, `${version}-pause-assembly.wav`)
  try {
    const graph = `${filters.join(';')};${labels.join('')}concat=n=${labels.length}:v=0:a=1,aresample=${narrationSampleRate},aformat=sample_fmts=fltp:channel_layouts=mono`
    const args: string[] = []
    for (const input of inputs) {
      if (input.startsWith('anullsrc=')) args.push('-f', 'lavfi', '-i', input)
      else args.push('-i', input)
    }
    await narrationFfmpeg([...args, '-filter_complex', graph, '-ac', '1', '-ar', String(narrationSampleRate),
      '-c:a', 'pcm_f32le', '-n', temporary], signal)
    await rename(temporary, output)
  } finally { await unlink(temporary).catch(() => undefined) }
}

interface AlignmentBatchItem {
  phrase: GeneratedPhrase
  placement: NarrationPlacement
  gap: number
}

async function alignPlacementBatch(
  batch: readonly AlignmentBatchItem[],
  batchStart: number,
  batchEnd: number,
  writeChunk: (buffer: Buffer) => Promise<void>,
  signal: AbortSignal
): Promise<void> {
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin']
  const filters: string[] = []
  const labels: string[] = []
  batch.forEach((item, offset) => {
    if (item.gap > 0) {
      filters.push(`anullsrc=r=${narrationSampleRate}:cl=stereo,atrim=end_sample=${item.gap}[g${offset}]`)
      labels.push(`[g${offset}]`)
    }
    args.push('-i', item.phrase.output)
    filters.push(`[${offset}:a:0]${narrationWindowFilter(item.placement)}[w${offset}]`)
    labels.push(`[w${offset}]`)
  })
  const graph = labels.length === 1
    ? `${filters[0] ?? ''};${labels[0] ?? ''}anull[batchout]`
    : `${filters.join(';')};${labels.join('')}concat=n=${labels.length}:v=0:a=1[batchout]`
  args.push('-filter_complex', graph, '-map', '[batchout]', '-ac', '2', '-ar', String(narrationSampleRate), '-f', 'f32le', 'pipe:1')
  const child = spawn(ffmpegPath(), args, { signal, stdio: ['ignore', 'pipe', 'pipe'] })
  let detail = ''
  child.stderr.on('data', (chunk: Buffer) => { detail = (detail + chunk.toString()).slice(-4096) })
  const completion = new Promise<void>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code) => code === 0 ? resolve() : reject(new Error(detail || 'Could not fit narration audio')))
  })
  // Observe failures immediately, including an aborted/failed spawn before the stream ends.
  void completion.catch(() => undefined)
  let writtenBytes = 0
  for await (const chunk of child.stdout) {
    const buffer = chunk as Buffer
    await writeChunk(buffer)
    writtenBytes += buffer.length
  }
  await completion
  if (writtenBytes !== (batchEnd - batchStart) * 8) throw new Error('Incomplete aligned narration batch')
}

async function alignNarrationPlacements(
  phrases: readonly GeneratedPhrase[],
  placements: readonly NarrationPlacement[],
  totalSamples: number,
  writeChunk: (buffer: Buffer) => Promise<void>,
  silence: (samples: number) => Promise<void>,
  progress: (stage: string, fraction: number) => void,
  signal: AbortSignal
): Promise<void> {
  const batchSize = 20
  const maxInlineGap = narrationSampleRate * 30
  let cursor = 0
  progress('Aligning narration', 0)
  for (let start = 0; start < placements.length;) {
    const batch: AlignmentBatchItem[] = []
    let batchCursor = cursor
    while (start + batch.length < placements.length && batch.length < batchSize) {
      const placement = placements[start + batch.length]
      const phrase = phrases[start + batch.length]
      if (!placement || !phrase) throw new Error('Missing narration phrase')
      const gap = placement.startSample - batchCursor
      if (batch.length > 0 && gap > maxInlineGap) break
      const inlineGap = batch.length === 0 ? 0 : gap
      batch.push({ phrase, placement, gap: inlineGap })
      batchCursor = placement.startSample + placement.windowSamples
    }
    const firstItem = batch[0]
    if (!firstItem) throw new Error('Missing narration batch')
    await silence(firstItem.placement.startSample - cursor)
    await alignPlacementBatch(batch, firstItem.placement.startSample, batchCursor, writeChunk, signal)
    cursor = batchCursor
    start += batch.length
    progress('Aligning narration', start / placements.length)
  }
  await silence(totalSamples - cursor)
}

function narrationMixRequest(
  draft: NarrationDraft,
  raw: string,
  placements: readonly NarrationPlacement[]
): { inputs: string[]; muteWindows?: [number, number][] } {
  const inputs = ['-i', draft.backgroundPath, '-f', 'f32le', '-ar', '48000', '-ac', '2', '-i', raw]
  if (!draft.secondarySpeechPreserved || !draft.speechPath || !placements.length) return { inputs }
  return {
    inputs: [...inputs, '-i', draft.speechPath],
    muteWindows: placements.map((placement) => [
      placement.startSample / narrationSampleRate,
      (placement.startSample + placement.windowSamples) / narrationSampleRate
    ])
  }
}

// narration_worker.py reads one JSON line of at most 4,000,000 bytes and takes a longer one for the end of its input. Every
// phrase repeats the reference path and transcript, so a selection of hours is sent in slices; the model stays loaded.
const synthesisRequestBytes = 1_000_000

async function synthesizeInSlices(worker: NarrationWorker, voiceStyle: string, synthesis: SynthesisPhrase[]): Promise<unknown> {
  const durations: unknown[] = []
  for (let first = 0; first < synthesis.length;) {
    let end = first
    for (let bytes = 0; end < synthesis.length && (end === first || bytes < synthesisRequestBytes); end++) {
      bytes += Buffer.byteLength(JSON.stringify(synthesis[end]))
    }
    const result = await worker.request({ action: 'synthesize', voiceStyle, phrases: synthesis.slice(first, end) })
    if (!Array.isArray(result)) return result
    durations.push(...(result as unknown[]))
    first = end
  }
  return durations
}

/** Stream short synthesized windows into one PCM file; never allocate clip-length PCM. */
export async function generateNarrationAudio(draft: NarrationDraft, directory: string,
  worker: NarrationWorker, signal: AbortSignal,
  progress: (stage: string, fraction: number) => void = () => undefined,
  onSubtitleWords?: (words: unknown, placements: readonly NarrationPlacement[]) => void,
  onTempo?: (id: string, tempo: number) => void,
  voiceAnchor?: NarrationVoiceAnchor): Promise<string> {
  const version = randomUUID()
  const parsed = draft.phrases.map((phrase) => parseNarrationPauses(phrase.revisedText))
  const voice = !voiceAnchor && parsed.some((value) => value.text.trim()) ? storedNarrationVoiceReference(draft) : undefined
  const phrases: GeneratedPhrase[] = []
  progress('Preparing phrase voice references', 0)
  for (const [index, phrase] of draft.phrases.entries()) {
    signal.throwIfAborted()
    const pauseText = parsed[index]
    if (!pauseText?.text.trim()) {
      // Empty revised text leaves only background in this fixed window. Keep its
      // anchor in draft.phrases so a preceding utterance cannot borrow its pause.
      progress('Preparing phrase voice references', (index + 1) / draft.phrases.length)
      continue
    }
    requirePhraseTiming(phrase)
    let reference: string
    let referenceText: string
    let referenceKey: string
    if (voiceAnchor) {
      reference = voiceAnchor.path
      referenceText = voiceAnchor.text
      referenceKey = voiceAnchor.key
    } else {
      if (!voice) throw new Error('Re-voice has no original voice sample')
      // All phrases and sections use one immutable, bounded speaker prompt. Only
      // the generated wording and placement change; the reference never follows cuts.
      const { start, end, text } = voice
      referenceText = text
      referenceKey = createHash('sha256').update(JSON.stringify([voice, referenceTailSeconds])).digest('hex')
      reference = join(dirname(voice.path), `reference-${referenceKey}.wav`)
      if (!(await stat(reference).catch(() => undefined))?.isFile()) {
        const temporary = join(directory, `${version}-${index}-reference.wav`)
        try {
          // End the continuation prompt quietly so synthesis does not finish/repeat
          // its last syllable. This pads the reference, never the video or generated speech.
          await narrationFfmpeg(['-ss', String(start), '-t', String(end - start), '-i', voice.path,
            '-af', `apad=pad_dur=${referenceTailSeconds}`, '-ac', '1', '-ar', '48000', '-c:a', 'pcm_f32le', '-n', temporary], signal)
          await rename(temporary, reference)
        } finally { await unlink(temporary).catch(() => undefined) }
      }
    }
    if (!pauseText.hasMarkers) {
      // Changing the shared prompt invalidates older phrase-local synthesis.
      // Editing another phrase still leaves this cached utterance reusable.
      const key = createHash('sha256').update(JSON.stringify([referenceKey, phrase.revisedText, draft.voiceStyle ?? 'original', `${voiceCacheVersion}-trimmed`])).digest('hex')
      phrases.push({ ...phrase, reference, referenceTextForVoice: referenceText, output: join(directory, `utterance-${key}.wav`), originalIndex: index })
    } else {
      const parts = pauseText.parts.map((part) => {
        const text = part.text.trim()
        const key = createHash('sha256').update(JSON.stringify([referenceKey, text, draft.voiceStyle ?? 'original', `${voiceCacheVersion}-pause-part-v1`])).digest('hex')
        return { ...part, text, output: join(directory, `utterance-pause-part-${key}.wav`) }
      })
      const compoundKey = createHash('sha256').update(JSON.stringify([
        referenceKey, parts.map(({ text, pauseBefore }) => ({ text, pauseBefore })), pauseText.trailingPause,
        draft.voiceStyle ?? 'original', `${voiceCacheVersion}-pause-compound-v1`
      ])).digest('hex')
      phrases.push({ ...phrase, reference, referenceTextForVoice: referenceText,
        output: join(directory, `utterance-pause-${compoundKey}.wav`), originalIndex: index, pauseText, parts })
    }
    progress('Preparing phrase voice references', (index + 1) / draft.phrases.length)
  }
  const synthesis: SynthesisPhrase[] = phrases.flatMap((phrase) => phrase.parts?.map((part) => ({
    text: part.text, reference: phrase.reference, referenceText: phrase.referenceTextForVoice, output: part.output
  })) ?? [{ text: phrase.revisedText, reference: phrase.reference, referenceText: phrase.referenceTextForVoice, output: phrase.output }])
  const rawDurations = await synthesizeInSlices(worker, draft.voiceStyle ?? 'original', synthesis)
  if (!Array.isArray(rawDurations) || rawDurations.length !== synthesis.length ||
    rawDurations.some((value) => typeof value !== 'number' || !Number.isFinite(value) || value <= 0)) {
    throw new Error('Voice model returned invalid phrase durations')
  }
  let synthesisIndex = 0
  for (const phrase of phrases) {
    const parts = phrase.parts
    if (!parts) {
      phrase.generatedDuration = rawDurations[synthesisIndex++] as number
      continue
    }
    phrase.generatedDuration = 0
    for (const part of parts) {
      phrase.generatedDuration += (rawDurations[synthesisIndex++] as number) + part.pauseBefore
    }
    phrase.generatedDuration += phrase.pauseText?.trailingPause ?? 0
    if (!(await stat(phrase.output).catch(() => undefined))?.isFile()) {
      await assemblePauseAudio(parts, phrase.pauseText?.trailingPause ?? 0, phrase.output, directory, version, signal)
    }
  }
  const duration = draft.range[1] - draft.range[0]
  const place = (): NarrationPlacement[] => placeNarration(phrases.map((phrase) => ({ id: phrase.id, start: phrase.start,
    end: draft.phrases[phrase.originalIndex + 1]?.start ?? duration, generatedDuration: phrase.generatedDuration ?? 0 })), duration, draft.slowdown)
  let placements = place()
  const fittedFiles = await fitNarrationOverruns(phrases, placements, directory, worker, signal,
    draft.translateToEnglish ? 'en' : draft.language, (fraction) => progress('Checking phrase length', fraction))
  const clearFits = (): Promise<unknown[]> => Promise.all(fittedFiles.map((path) => unlink(path).catch(() => undefined)))
  if (fittedFiles.length) placements = place()
  const overruns = placements.flatMap((placement, index) => placement.needsReview ? [{
    id: placement.id,
    text: phrases[index]?.revisedText ?? '',
    extraSeconds: (placement.generatedSamples / 1.15 - placement.windowSamples) / narrationSampleRate
  }] : [])
  if (overruns.length) { await clearFits(); throw new NarrationTimingError(overruns) }
  const raw = join(directory, `${version}-voice.f32le`)
  const output = join(directory, `${version}-mix.wav`)
  const checkWav = join(directory, `${version}-speech-check.wav`)
  const file = await open(raw, 'wx', 0o600)
  const writeChunk = async (buffer: Buffer): Promise<void> => {
    for (let offset = 0; offset < buffer.length;) {
      const { bytesWritten } = await file.write(buffer, offset, buffer.length - offset)
      if (!bytesWritten) throw new Error('Could not write narration audio')
      offset += bytesWritten
    }
  }
  const zeros = Buffer.alloc(48000 * 8)
  const silence = async (samples: number): Promise<void> => {
    for (let remaining = samples * 8; remaining > 0; remaining -= Math.min(remaining, zeros.length)) {
      signal.throwIfAborted()
      await writeChunk(zeros.subarray(0, Math.min(remaining, zeros.length)))
    }
  }
  let mixed = false
  try {
    try {
      await alignNarrationPlacements(phrases, placements, narrationDurationSamples(duration), writeChunk, silence, progress, signal)
    } finally { await file.close() }
    // VoxCPM can continue speaking after the requested sentence. Check even
    // without captions; reuse this same recognition pass for subtitle timing.
    if (phrases.length) {
      progress('Checking narration', 0)
      await narrationFfmpeg(['-f', 'f32le', '-ar', '48000', '-ac', '2', '-i', raw,
        '-ac', '1', '-ar', '48000', '-c:a', 'pcm_f32le', '-n', checkWav], signal)
      const words = await worker.request({ action: 'transcribe', input: checkWav, language: 'auto' })
      const tails = narrationSpeechTailRanges(draft.phrases, words, duration, placements)
      await silenceNarrationTails(raw, tails, signal)
      onSubtitleWords?.(words, placements)
      progress('Checking narration', 1)
    } else onSubtitleWords?.([], placements)
    progress('Mixing narration and environment', 0)
    const mix = narrationMixRequest(draft, raw, placements)
    await narrationFfmpeg([...mix.inputs,
      '-filter_complex', narrationMixGraph(duration, { levelVoice: draft.levelVoice, backgroundVolume: draft.backgroundVolume }, mix.muteWindows),
      '-map', '[narrationout]', '-map_metadata', '-1', '-c:a', 'pcm_f32le', '-n', output], signal)
    // Once FFmpeg succeeds, preserve the completed mix even if final progress reporting fails.
    mixed = true
    for (const placement of placements) onTempo?.(placement.id, placement.tempo)
    progress('Mixing narration and environment', 1)
    return output
  } finally {
    await clearFits()
    await unlink(raw).catch(() => undefined)
    await unlink(checkWav).catch(() => undefined)
    if (!mixed) await unlink(output).catch(() => undefined)
  }
}
