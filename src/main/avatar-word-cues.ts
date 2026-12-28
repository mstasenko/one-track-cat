import type { AvatarAiSpeechTrack, AvatarWordCue, AvatarWordCueKind } from '../avatar-types'
import { normalizeNarrationMood } from '../narration-cleanup'
import type { NarrationPhrase } from '../narration-transcript'
import { normalizeProfanityToken, type TimedWord } from './avatar-profanity'

const MAX_WORD_CUES = 500
const MAX_TOKEN_LENGTH = 160
const REPEAT_GAP_SECONDS = 0.65
const PHRASE_GAP_SECONDS = 0.45
const MOOD_ONSET_CAP_SECONDS = 1.2
const PAUSE_MARKER_RE = /\[\s*\d+(?:\.\d+)?\s*(?:ms|s)\s*\]/giu

const SINGLE_WORD_CUES: Record<AvatarWordCueKind, ReadonlySet<string>> = {
  sixSeven: new Set(['67', 'sixseven']),
  cinema: new Set(['cinema', 'masterpiece', 'legendary', 'peak', 'шедевр', 'легенда']),
  sus: new Set(['sus', 'suspicious', 'impostor', 'подозрительно']),
  cook: new Set(['cooking', 'cooked']),
  aura: new Set(['aura', 'sigma', 'аура', 'сигма']),
  skull: new Set(['skull']),
  mindblown: new Set(['mindblown', 'impossible', 'insane', 'unreal', 'невозможно', 'нереально']),
  sarcasm: new Set(['sarcastically', 'obviously', 'конечно']),
  salty: new Set(['lag', 'lagging', 'laggy', 'hacker', 'cheater', 'unfair', 'scam', 'rigged', 'лаги', 'читер']),
  nervous: new Set(['oops', 'whoops', 'sorry', 'awkward', 'упс', 'ой']),
  disgust: new Set(['ew', 'eww', 'gross', 'yuck', 'cringe', 'disgusting', 'фу', 'кринж']),
  thinking: new Set(['hmm', 'hmmm', 'maybe', 'wonder', 'thinking', 'хмм', 'может']),
  smug: new Set(['ez', 'easy', 'calculated', 'clutch', 'clutched', 'outplayed', 'destroyed', 'dominated', 'clean', 'goated', 'изи', 'красава']),
  panic: new Set(['help', 'run', 'running', 'behind', 'panic', 'panicking', 'flee', 'бежим', 'помогите', 'спасите']),
  cry: new Set(['rip', 'oof', 'unlucky', 'noo', 'nooo', 'doomed', 'tragic', 'pain', 'обидно', 'жесть']),
  deadpan: new Set(['bruh', 'seriously', 'really', 'whatever', 'ugh', 'meh', 'серьезно', 'реально']),
  love: new Set(['aww', 'awww', 'cute', 'adorable', 'lovely', 'sweet', 'kitty', 'puppy', 'gg', 'ggs', 'мило', 'милашка', 'люблю']),
  scheme: new Set(['sneaky', 'prank', 'ambush', 'bait', 'baited', 'flank', 'flanking', 'trap', 'trapped', 'секрет', 'ловушка']),
  praise: new Set(['great', 'awesome', 'amazing', 'wonderful', 'perfect', 'brilliant', 'genius', 'nice', 'fantastic', 'отлично', 'супер', 'гений'])
}

const TRIGRAM_CUES: readonly (readonly [string, string, string, AvatarWordCueKind])[] = [
  ['wait', 'a', 'minute', 'sus'],
  ['let', 'me', 'cook', 'cook'], ['let', 'him', 'cook', 'cook'], ['let', 'her', 'cook', 'cook'], ['let', 'us', 'cook', 'cook'],
  ['aint', 'no', 'way', 'skull'], ['aint', 'no', 'shot', 'skull'],
  ['let', 'me', 'think', 'thinking'], ['let', 'us', 'think', 'thinking'],
  ['are', 'you', 'serious', 'deadpan'], ['are', 'you', 'kidding', 'deadpan']
]

const BIGRAM_CUES: readonly (readonly [string, string, AvatarWordCueKind])[] = [
  ['six', 'seven', 'sixSeven'], ['6', '7', 'sixSeven'], ['шесть', 'семь', 'sixSeven'],
  ['absolute', 'cinema', 'cinema'], ['pure', 'cinema', 'cinema'], ['pure', 'art', 'cinema'],
  ['side', 'eye', 'sus'], ['hold', 'on', 'sus'], ['thats', 'sus', 'sus'],
  ['locked', 'in', 'aura'], ['im', 'him', 'aura'], ['plus', 'aura', 'aura'], ['max', 'aura', 'aura'],
  ['no', 'shot', 'skull'], ['bro', 'what', 'skull'], ['no', 'way', 'skull'],
  ['mind', 'blown', 'mindblown'],
  ['oh', 'great', 'sarcasm'], ['yeah', 'right', 'sarcasm'], ['sure', 'bro', 'sarcasm'], ['good', 'job', 'sarcasm'], ['nice', 'one', 'sarcasm'],
  ['uh', 'oh', 'nervous'], ['my', 'bad', 'nervous'], ['oh', 'boy', 'nervous'],
  ['what', 'if', 'thinking'], ['not', 'sure', 'thinking'],
  ['so', 'unfair', 'salty'], ['no', 'fair', 'salty'], ['bad', 'lag', 'salty'],
  ['too', 'good', 'smug'], ['too', 'easy', 'smug'], ['gg', 'ez', 'smug'], ['not', 'even', 'smug'],
  ['oh', 'no', 'panic'], ['watch', 'out', 'panic'], ['behind', 'me', 'panic'], ['behind', 'you', 'panic'],
  ['im', 'dead', 'cry'], ['so', 'sad', 'cry'], ['why', 'me', 'cry'],
  ['what', 'the', 'deadpan'], ['excuse', 'me', 'deadpan'],
  ['love', 'it', 'love'], ['love', 'this', 'love'], ['so', 'cute', 'love'], ['good', 'boy', 'love'], ['thank', 'you', 'love'],
  ['watch', 'this', 'scheme'], ['dont', 'tell', 'scheme'], ['secret', 'plan', 'scheme'], ['doesnt', 'know', 'scheme']
]

const REPEAT_PANIC_WORDS = new Set(['no', 'wait', 'stop', 'run', 'help', 'go', 'нет', 'стой', 'беги'])

const CUE_ORDER: readonly AvatarWordCueKind[] = [
  'sixSeven', 'cinema', 'skull', 'sus', 'cook', 'aura', 'mindblown',
  'sarcasm', 'panic', 'cry', 'salty', 'disgust', 'nervous', 'smug', 'love', 'scheme', 'thinking', 'deadpan', 'praise'
]

function normalizeCueToken(raw: string): string {
  const outerTrimmed = raw.trim().replace(/^['"“”‘’([{]+|['"“”‘’)\]}.,!?;:—–]+$/gu, '')
  if (outerTrimmed === '6' || outerTrimmed === '7' || outerTrimmed === '67') return outerTrimmed
  return normalizeProfanityToken(raw).replace(/ё/g, 'е')
}

function matchSingleToken(token: string): AvatarWordCueKind | null {
  if (!token) return null
  const collapsed = token.replace(/(.)\1{2,}/gu, '$1$1')
  for (const kind of CUE_ORDER) {
    if (SINGLE_WORD_CUES[kind].has(token) || SINGLE_WORD_CUES[kind].has(collapsed)) return kind
  }
  return null
}

function matchTrigram(a: string, b: string, c: string): AvatarWordCueKind | null {
  for (const [first, second, third, kind] of TRIGRAM_CUES) {
    if (a === first && b === second && c === third) return kind
  }
  return null
}

function matchBigram(a: string, b: string): AvatarWordCueKind | null {
  for (const [first, second, kind] of BIGRAM_CUES) {
    if (a === first && b === second) return kind
  }
  return null
}

export function mergeWordCues(cues: readonly AvatarWordCue[], mergeGap = 0.85): AvatarWordCue[] {
  if (cues.length === 0) return []
  const sorted = cues
    .filter((c) => Number.isFinite(c.start) && Number.isFinite(c.end) && c.start >= 0 && c.end > c.start)
    .sort((a, b) => a.start - b.start)
  const merged: AvatarWordCue[] = []
  const lastByKind = new Map<AvatarWordCueKind, AvatarWordCue>()
  for (const cue of sorted) {
    const prev = lastByKind.get(cue.kind)
    if (prev && cue.start <= prev.end + mergeGap) {
      prev.end = Math.max(prev.end, cue.end)
      if (cue.llm) prev.llm = true
    } else if (merged.length < MAX_WORD_CUES) {
      const next: AvatarWordCue = { start: cue.start, end: cue.end, kind: cue.kind, ...(cue.llm ? { llm: true } : {}) }
      merged.push(next)
      lastByKind.set(cue.kind, next)
    }
  }
  return merged
}

export function filterMainSpeakerWordCues(cues: readonly AvatarWordCue[], track?: AvatarAiSpeechTrack): AvatarWordCue[] {
  const gate = track?.mainVoice
  if (!track || !gate?.length) return [...cues]
  const rate = track.frameRate
  return cues.filter(({ start, end }) => {
    const first = Math.max(0, Math.floor(start * rate))
    const last = Math.min(gate.length, Math.ceil(end * rate))
    for (let i = first; i < last; i += 1) if ((gate[i] ?? 0) < 0.8) return false
    return first < last
  })
}

function matchPhraseAt(
  valid: readonly { start: number; end: number; token: string }[],
  i: number
): { hit: AvatarWordCue; advance: number } | null {
  const cur = valid[i]
  const next = valid[i + 1]
  if (!cur || !next) return null
  if (next.start - cur.end <= REPEAT_GAP_SECONDS && cur.token === next.token && REPEAT_PANIC_WORDS.has(cur.token)) {
    return { hit: { start: cur.start, end: next.end, kind: 'panic' }, advance: 1 }
  }
  if (next.start - cur.end > PHRASE_GAP_SECONDS) return null
  const third = valid[i + 2]
  if (third && third.start - next.end <= PHRASE_GAP_SECONDS) {
    const tri = matchTrigram(cur.token, next.token, third.token)
    if (tri) return { hit: { start: cur.start, end: third.end, kind: tri }, advance: 2 }
  }
  const bigram = matchBigram(cur.token, next.token)
  return bigram ? { hit: { start: cur.start, end: next.end, kind: bigram }, advance: 1 } : null
}

export function detectWordCuesFromWords(words: readonly TimedWord[], mergeGap = 0.85): AvatarWordCue[] {
  const valid: { start: number; end: number; token: string }[] = []
  for (const w of words) {
    if (!Number.isFinite(w.start) || !Number.isFinite(w.end) || w.text.length > MAX_TOKEN_LENGTH) continue
    const start = Math.max(0, w.start)
    if (w.end <= start) continue
    const token = normalizeCueToken(w.text)
    if (token.length >= 1) valid.push({ start, end: Math.max(w.end, start + 0.16), token })
  }
  const hits: AvatarWordCue[] = []
  for (let i = 0; i < valid.length; i += 1) {
    const phrase = matchPhraseAt(valid, i)
    if (phrase) {
      hits.push(phrase.hit)
      i += phrase.advance
      continue
    }
    const cur = valid[i]
    const single = cur ? matchSingleToken(cur.token) : null
    if (cur && single) hits.push({ start: cur.start, end: cur.end, kind: single })
  }
  return mergeGap > 0 ? mergeWordCues(hits, mergeGap) : hits
}

function tokenizePhraseWords(
  text: string,
  phraseAbsStart: number,
  phraseDur: number,
  winStart: number,
  winEnd: number,
  rangeStart: number
): TimedWord[] {
  const tokens = text.split(/\s+/u).filter(Boolean)
  const totalChars = Math.max(1, tokens.reduce((sum, tok) => sum + tok.length, 0))
  const timed: TimedWord[] = []
  let cursor = 0
  for (const tok of tokens) {
    const absStart = phraseAbsStart + phraseDur * (cursor / totalChars)
    cursor += tok.length
    const absEnd = phraseAbsStart + phraseDur * (cursor / totalChars)
    if (absEnd <= winStart || absStart >= winEnd) continue
    timed.push({ start: Math.max(winStart, absStart) - rangeStart, end: Math.min(winEnd, absEnd) - rangeStart, text: tok })
  }
  return timed
}

function collectPhraseCues(
  rawPhrase: unknown,
  timelineOffset: number,
  winStart: number,
  winEnd: number,
  rangeStart: number
): AvatarWordCue[] {
  if (!rawPhrase || typeof rawPhrase !== 'object') return []
  const phrase = rawPhrase as Partial<NarrationPhrase>
  if (typeof phrase.start !== 'number' || typeof phrase.end !== 'number') return []
  if (!Number.isFinite(phrase.start) || !Number.isFinite(phrase.end) || phrase.start < 0) return []
  const phraseDur = phrase.end - phrase.start
  const rawText = typeof phrase.revisedText === 'string' ? phrase.revisedText : (typeof phrase.text === 'string' ? phrase.text : '')
  const text = rawText.replace(PAUSE_MARKER_RE, ' ').trim()
  if (!text || !Number.isFinite(phraseDur) || phraseDur <= 0.01) return []
  const phraseAbsStart = timelineOffset + phrase.start
  if (timelineOffset + phrase.end <= winStart || phraseAbsStart >= winEnd) return []
  const out: AvatarWordCue[] = []
  const mood = normalizeNarrationMood(phrase.mood)
  if (mood && phraseAbsStart >= winStart - 0.35) {
    const onsetStart = Math.max(winStart, phraseAbsStart) - rangeStart
    const onsetEnd = Math.min(winEnd, phraseAbsStart + Math.min(phraseDur, MOOD_ONSET_CAP_SECONDS)) - rangeStart
    if (onsetEnd > onsetStart) out.push({ start: onsetStart, end: onsetEnd, kind: mood, llm: true })
  }
  out.push(...detectWordCuesFromWords(tokenizePhraseWords(text, phraseAbsStart, phraseDur, winStart, winEnd, rangeStart), 0))
  return out
}

export function detectWordCuesFromNarrationPhrases(
  phrases: readonly NarrationPhrase[],
  timelineOffset: number,
  rangeStart: number,
  rangeEnd: number,
  clipStart = rangeStart,
  clipEnd = rangeEnd
): AvatarWordCue[] {
  const winStart = Math.max(rangeStart, clipStart)
  const winEnd = Math.min(rangeEnd, clipEnd)
  if (!Number.isFinite(timelineOffset) || !Number.isFinite(winStart) || !Number.isFinite(winEnd) || winEnd <= winStart) return []
  const hits: AvatarWordCue[] = []
  for (const phrase of phrases) {
    hits.push(...collectPhraseCues(phrase, timelineOffset, winStart, winEnd, rangeStart))
    if (hits.length >= MAX_WORD_CUES) break
  }
  return hits.slice(0, MAX_WORD_CUES)
}
