import { describe, expect, it } from 'vitest'
import {
  detectSwearSpansFromNarrationPhrases,
  detectSwearSpansFromWords,
  isProfaneWord,
  mergeSwearSpans,
  normalizeProfanityToken
} from './avatar-profanity'

describe('avatar profanity detection', () => {
  it('normalizes punctuation and avoids Scunthorpe false positives', () => {
    expect(normalizeProfanityToken("F*ck's!")).toBe('fcks')
    expect(isProfaneWord('fuck')).toBe(true)
    expect(isProfaneWord('Fucking!')).toBe(true)
    expect(isProfaneWord('bullshit')).toBe(true)
    expect(isProfaneWord('dammit')).toBe(true)
    expect(isProfaneWord('блять')).toBe(true)
    expect(isProfaneWord('сука')).toBe(true)
    // Safe words that contain profane substrings must NEVER trigger
    expect(isProfaneWord('class')).toBe(false)
    expect(isProfaneWord('grass')).toBe(false)
    expect(isProfaneWord('assessment')).toBe(false)
    expect(isProfaneWord('cockpit')).toBe(false)
    expect(isProfaneWord('scrap')).toBe(false)
    expect(isProfaneWord('hello')).toBe(false)
    expect(isProfaneWord('a')).toBe(false)
  })

  it('detects and merges nearby timed swear words', () => {
    const spans = detectSwearSpansFromWords([
      { start: 0.2, end: 0.5, text: 'OH' },
      { start: 0.6, end: 0.9, text: 'SHIT' },
      { start: 1.2, end: 1.5, text: 'FUCKING' },
      { start: 4.0, end: 4.3, text: 'CLASS' },
      { start: 5.0, end: 5.2, text: 'DAMN' }
    ])
    expect(spans).toHaveLength(2)
    expect(spans[0]?.start).toBeCloseTo(0.6, 3)
    expect(spans[0]?.end).toBeCloseTo(1.5, 3)
    expect(spans[1]?.start).toBeCloseTo(5.0, 3)
    expect(spans[1]?.end).toBeCloseTo(5.2, 3)
  })

  it('estimates word timestamps inside Re-voice narration phrases', () => {
    const spans = detectSwearSpansFromNarrationPhrases([
      {
        id: 'phrase-0',
        start: 1.0,
        end: 3.0,
        text: 'Oh shit that was wild',
        revisedText: 'Oh shit that was wild',
        needsTimingReview: false
      },
      {
        id: 'phrase-1',
        start: 4.0,
        end: 5.0,
        text: 'What a great class',
        revisedText: 'What a great class',
        needsTimingReview: false
      }
    ], 0.5, 0.0, 10.0)
    expect(spans).toHaveLength(1)
    expect(spans[0]?.word).toBe('shit')
    expect(spans[0]?.start).toBeGreaterThan(1.5)
    expect(spans[0]?.end).toBeLessThan(3.5)
  })

  it('filters invalid ranges in mergeSwearSpans', () => {
    expect(mergeSwearSpans([])).toEqual([])
    expect(mergeSwearSpans([
      { start: 2, end: 1, word: 'bad' },
      { start: Number.NaN, end: 3, word: 'nan' },
      { start: 1.0, end: 1.2, word: 'shit' }
    ])).toEqual([{ start: 1.0, end: 1.2, word: 'shit' }])
  })
})
