import { mkdtemp, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { ExportRequest } from '../types'
import { timelineDuration } from '../segment-time'
import { narrationMaxVoiceReferenceSeconds } from '../narration'
import { narrationHasOnlyFillers } from '../narration-cleanup'
import { narrationPhrases } from '../narration-transcript'
import { filterMainSpeakerWords, type NarrationDraft } from './narration-analysis'
import { narrationFfmpeg } from './narration-audio'
import { narrationInputArgs } from './narration-input'
import type { NarrationWorker } from './narration-worker'

/**
 * One candidate per detected main-speaker span. A span already ends at another speaker's turn, transcribed or not,
 * and a voice prompt is one interval of audio, so it must lie inside one span: an interval across a guest clones the
 * guest too. Without detection every word is the speaker's; an empty list (a piece without that speaker) has none.
 */
function mainSpeakerRuns(rawWords: unknown, spans: readonly [number, number][] | undefined): unknown[] {
  if (!spans) return [rawWords]
  return spans.flatMap((span) => {
    const { words, filtered } = filterMainSpeakerWords(rawWords, [span])
    return filtered ? [words] : []
  })
}

function referenceSample(words: unknown, duration: number): { start: number; end: number; text: string } | undefined {
  const phrases = narrationPhrases(words, duration)
  const usable = phrases.filter((phrase) => !phrase.needsTimingReview && !narrationHasOnlyFillers(phrase.text))
  const first = usable[0]
  const last = usable.at(-1)
  if (!first || !last) return undefined
  // The helper deliberately spans the complete captured window. This sample
  // is the original speaker prompt, so real pauses between usable sentences
  // must not trigger the shorter generation-reference heuristics.
  const text = phrases.slice(phrases.indexOf(first), phrases.indexOf(last) + 1)
    .map((phrase) => phrase.text.trim()).filter(Boolean).join(' ').trim()
  if (!text || narrationHasOnlyFillers(text) || last.end <= first.start || last.end - first.start > narrationMaxVoiceReferenceSeconds) {
    return undefined
  }
  return { start: first.start, end: last.end, text }
}

/** Make one shared prompt from immutable original audio; wording edits never enter this path. */
export async function prepareNarrationVoiceReference(request: ExportRequest, draft: NarrationDraft,
  worker: NarrationWorker, signal: AbortSignal): Promise<NonNullable<NarrationDraft['voiceReference']>> {
  // Start at the first usable recognized phrase: a selection may open with more than 60 s of music.
  const firstSpeech = draft.phrases.find((phrase) => !phrase.needsTimingReview && !narrationHasOnlyFillers(phrase.text))
  const offset = Math.max(0, (firstSpeech?.start ?? 0) - 0.5)
  const start = draft.range[0] + offset
  const duration = timelineDuration(request.segments)
  const end = Math.min(start + narrationMaxVoiceReferenceSeconds, duration)
  if (!Number.isFinite(start) || start < 0 || !Number.isFinite(end) || end <= start) {
    throw new Error('Narration reference range is outside the timeline')
  }
  signal.throwIfAborted()
  const directory = await mkdtemp(join(dirname(draft.originalPath), '.narration-reference-'))
  const original = join(directory, 'original.wav')
  const speech = join(directory, 'speech.wav')
  const background = join(directory, 'background.wav')
  let kept = false
  try {
    await narrationFfmpeg(narrationInputArgs(request, [start, end], original), signal)
    signal.throwIfAborted()
    const separated = await worker.request({ action: 'separate', input: original, speech, background }) as { speechPath?: unknown } | null
    signal.throwIfAborted()
    if (separated?.speechPath !== speech) throw new Error('Narration separation did not return its speech output')
    const rawWords = await worker.request({ action: 'transcribe', input: original, vadInput: speech, language: 'auto' })
    signal.throwIfAborted()
    const spans = draft.mainSpeakerSpans?.map(([from, to]): [number, number] => [from - offset, to - offset])
    const samples = mainSpeakerRuns(rawWords, spans).flatMap((words) => referenceSample(words, end - start) ?? [])
    // The longest uninterrupted sample is the best prompt.
    const sample = samples.reduce<(typeof samples)[number] | undefined>((best, item) =>
      !best || item.end - item.start > best.end - best.start ? item : best, undefined)
    if (!sample) throw new Error('No usable original speech was recognized')
    await Promise.all([rm(original, { force: true }), rm(background, { force: true })])
    signal.throwIfAborted()
    kept = true
    return { path: speech, ...sample }
  } finally {
    if (!kept) await rm(directory, { recursive: true, force: true })
  }
}
