import type { AvatarAiSpeechTrack, AvatarSwearSpan } from '../avatar-types'
import type { NarrationPhrase } from '../narration-transcript'

export interface TimedWord {
  start: number
  end: number
  text: string
}

// Explicit whole-word and clear compound profanity terms (avoiding broad substring stems
// that trigger Scunthorpe false positives such as "class", "grass", "assessment", or "cockpit").
const EXACT_PROFANITY = new Set([
  'fuck', 'fucked', 'fucker', 'fuckers', 'fucking', 'fuckin', 'fucks', 'motherfucker', 'motherfucking', 'wtf',
  'shit', 'shits', 'shitty', 'shitting', 'bullshit', 'horseshit', 'dipshit', 'batshit', 'apeshit', 'shithead',
  'bitch', 'bitches', 'bitchy', 'bitching', 'sonofabitch',
  'asshole', 'assholes', 'dumbass', 'jackass', 'badass', 'smartass', 'fatass', 'kickass', 'arsehole', 'arse',
  'bastard', 'bastards',
  'damn', 'damned', 'dammit', 'goddamn', 'goddammit', 'goddamned',
  'crap', 'crappy', 'hell',
  'dick', 'dicks', 'dickhead', 'dickheads', 'cock', 'cocks', 'cocksucker',
  'piss', 'pissed', 'pissing', 'pissedoff',
  'cunt', 'cunts', 'twat', 'wanker', 'wankers', 'bollocks', 'prick', 'pricks',
  'slut', 'whore', 'douche', 'douchebag',
  // Common Russian profanity tokens (for bilingual Re-voice / caption tracks)
  'блять', 'блядь', 'бля', 'сука', 'суки', 'хуй', 'хуя', 'хуе', 'нахуй', 'похуй',
  'пизда', 'пиздец', 'пизду', 'ебать', 'ебаный', 'ебал', 'ебанутый', 'заебал', 'уебан', 'мудак', 'долбоеб', 'хер', 'херня'
])

// Short CTC spelling slips (e.g. Wav2Vec2 dropping trailing G or doubling a letter)
const PREFIX_PROFANITY = [
  'fuck', 'shit', 'bitch', 'asshol', 'bastard', 'goddamn', 'bullshit', 'motherfuck',
  'блять', 'блядь', 'пиздец', 'ебан', 'хуйн'
]

export function normalizeProfanityToken(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/['’`*_-]/g, '')
    .replace(/[^a-zа-яё]/gu, '')
}

export function isProfaneWord(raw: string): boolean {
  const token = normalizeProfanityToken(raw)
  if (token.length < 3) return false
  if (EXACT_PROFANITY.has(token)) return true
  return PREFIX_PROFANITY.some((prefix) => token.startsWith(prefix) && token.length <= prefix.length + 5)
}

/** Re-voice narration bypasses CTC. Apply the same speaker ownership before joining reactions. */
export function mainNarrationSpans(spans: AvatarSwearSpan[], track?: AvatarAiSpeechTrack): AvatarSwearSpan[] {
  const gate = track?.mainVoice
  if (!track || !gate?.length) return spans
  const rate = track.frameRate
  return spans.filter(({ start, end }) => {
    const first = Math.max(0, Math.floor(start * rate))
    const last = Math.min(gate.length, Math.ceil(end * rate))
    for (let i = first; i < last; i++) if ((gate[i] ?? 0) < 0.8) return false
    return first < last
  })
}

export function mergeSwearSpans(spans: readonly AvatarSwearSpan[], mergeGap = 0.6): AvatarSwearSpan[] {
  if (spans.length === 0) return []
  const sorted = [...spans]
    .filter((s) => Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start)
    .sort((a, b) => a.start - b.start)
  const merged: AvatarSwearSpan[] = []
  for (const span of sorted) {
    const prev = merged[merged.length - 1]
    if (prev && span.start <= prev.end + mergeGap) {
      prev.end = Math.max(prev.end, span.end)
    } else {
      merged.push({ start: span.start, end: span.end, word: span.word })
    }
  }
  return merged
}

export function detectSwearSpansFromWords(words: readonly TimedWord[]): AvatarSwearSpan[] {
  const hits: AvatarSwearSpan[] = []
  for (const word of words) {
    if (!Number.isFinite(word.start) || !Number.isFinite(word.end) || word.end <= word.start) continue
    if (isProfaneWord(word.text)) {
      hits.push({ start: word.start, end: Math.max(word.end, word.start + 0.18), word: normalizeProfanityToken(word.text) })
    }
  }
  return mergeSwearSpans(hits)
}

/** Estimate word-level swear timestamps inside Re-voice narration phrases for instant zero-download reaction. */
export function detectSwearSpansFromNarrationPhrases(
  phrases: readonly NarrationPhrase[],
  timelineOffset: number,
  rangeStart: number,
  rangeEnd: number,
  clipStart = rangeStart,
  clipEnd = rangeEnd
): AvatarSwearSpan[] {
  const winStart = Math.max(rangeStart, clipStart)
  const winEnd = Math.min(rangeEnd, clipEnd)
  if (winEnd <= winStart) return []
  const hits: AvatarSwearSpan[] = []
  for (const phrase of phrases) {
    // Respect explicitly cleared blank revised lines instead of falling back to removed original text.
    const rawText = typeof phrase.revisedText === 'string' ? phrase.revisedText : (phrase.text || '')
    const text = rawText.trim()
    if (!text) continue
    const phraseDur = phrase.end - phrase.start
    if (!Number.isFinite(phraseDur) || phraseDur <= 0.01) continue
    const tokens = text.split(/\s+/u).filter(Boolean)
    const totalChars = Math.max(1, tokens.reduce((sum, tok) => sum + tok.length, 0))
    let charCursor = 0
    for (const tok of tokens) {
      const fracStart = charCursor / totalChars
      charCursor += tok.length
      const fracEnd = charCursor / totalChars
      if (!isProfaneWord(tok)) continue
      const absStart = timelineOffset + phrase.start + phraseDur * fracStart
      const absEnd = timelineOffset + phrase.start + phraseDur * fracEnd
      if (absEnd <= winStart || absStart >= winEnd) continue
      const relStart = Math.max(0, Math.max(winStart, absStart) - rangeStart)
      const relEnd = Math.max(relStart + 0.18, Math.min(winEnd, absEnd) - rangeStart)
      hits.push({ start: relStart, end: relEnd, word: normalizeProfanityToken(tok) })
    }
  }
  return mergeSwearSpans(hits)
}
