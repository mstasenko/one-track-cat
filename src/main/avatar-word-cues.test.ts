import { describe, expect, it } from 'vitest'
import type { AvatarAiSpeechTrack } from '../avatar-types'
import {
  detectWordCuesFromNarrationPhrases,
  detectWordCuesFromWords,
  filterMainSpeakerWordCues,
  mergeWordCues
} from './avatar-word-cues'

describe('avatar word cues', () => {
  it('detects single words, stretched tokens, bigrams, and repeated panic bursts without false positives', () => {
    const cues = detectWordCuesFromWords([
      { start: 0.5, end: 0.8, text: 'Easy!' },
      { start: 2.0, end: 2.2, text: 'No' },
      { start: 2.3, end: 2.5, text: 'no!' },
      { start: 4.0, end: 4.4, text: 'Nooooo' },
      { start: 6.0, end: 6.3, text: 'bruh' },
      { start: 8.0, end: 8.2, text: 'so' },
      { start: 8.3, end: 8.6, text: 'cute' },
      { start: 10.0, end: 10.2, text: 'watch' },
      { start: 10.3, end: 10.6, text: 'this' },
      { start: 12.0, end: 12.5, text: 'assessment' }
    ])
    expect(cues.map((c) => c.kind)).toEqual(['smug', 'panic', 'cry', 'deadpan', 'love', 'scheme'])

    const memeCues = detectWordCuesFromWords([
      { start: 0.5, end: 0.7, text: 'six' }, { start: 0.8, end: 1.0, text: 'seven' },
      { start: 2.0, end: 2.3, text: 'absolute' }, { start: 2.4, end: 2.7, text: 'cinema' },
      { start: 4.0, end: 4.2, text: 'wait' }, { start: 4.3, end: 4.4, text: 'a' }, { start: 4.5, end: 4.7, text: 'minute' },
      { start: 6.0, end: 6.2, text: 'let' }, { start: 6.3, end: 6.5, text: 'me' }, { start: 6.6, end: 6.8, text: 'cook' },
      { start: 8.0, end: 8.2, text: 'locked' }, { start: 8.3, end: 8.5, text: 'in' },
      { start: 10.0, end: 10.2, text: 'aint' }, { start: 10.3, end: 10.5, text: 'no' }, { start: 10.6, end: 10.8, text: 'way' },
      { start: 12.0, end: 12.4, text: 'Awesome' },
      { start: 14.0, end: 14.4, text: 'серьёзно' }
    ])
    expect(memeCues.map((c) => c.kind)).toEqual(['sixSeven', 'cinema', 'sus', 'cook', 'aura', 'skull', 'praise', 'deadpan'])
    // Explicit false-positive guards: decimals/units/brackets, neutral questions, and wrong middle words must not trigger.
    const noFalsePositives = detectWordCuesFromWords([
      { start: 0.5, end: 0.8, text: '6.7' }, { start: 1.0, end: 1.3, text: '67%' }, { start: 1.5, end: 1.8, text: '67ms' },
      { start: 2.0, end: 2.2, text: '6mm' }, { start: 2.3, end: 2.5, text: '7mm' },
      { start: 3.0, end: 3.2, text: 'made' }, { start: 3.3, end: 3.5, text: 'me' }, { start: 3.6, end: 3.8, text: 'cook' },
      { start: 5.0, end: 5.2, text: 'aint' }, { start: 5.3, end: 5.5, text: 'that' }, { start: 5.6, end: 5.8, text: 'way' },
      { start: 7.0, end: 7.2, text: 'how' }, { start: 7.3, end: 7.5, text: 'did' }, { start: 7.6, end: 7.8, text: 'you' },
      { start: 9.0, end: 9.2, text: 'are' }, { start: 9.3, end: 9.5, text: 'you' }, { start: 9.6, end: 9.8, text: 'ready' }
    ])
    expect(noFalsePositives).toEqual([])
  })

  it('extracts cues and Qwen LLM mood tags from Re-voice narration phrases and filters suppressed speakers', () => {
    const phrases = [
      { id: '1', start: 1.0, end: 6.0, text: 'Too good!', revisedText: 'Too good!', mood: 'sarcasm' as const, needsTimingReview: false },
      { id: '2', start: 7.0, end: 8.0, text: 'Oh no watch out', revisedText: 'Oh no watch out', needsTimingReview: false },
      { id: '3', start: 9.0, end: 10.0, text: '[500ms][1s]', revisedText: '[500ms][1s]', mood: 'salty' as const, needsTimingReview: false },
      { id: '4', start: '11' as unknown as number, end: '12' as unknown as number, text: 'bad', revisedText: 'bad', needsTimingReview: false }
    ]
    expect(detectWordCuesFromNarrationPhrases(phrases, 0, 5, 5)).toEqual([])
    const cues = detectWordCuesFromNarrationPhrases(phrases, 0, 0, 12)
    const llmCue = cues.find((c) => c.kind === 'sarcasm' && c.llm === true)
    expect(llmCue).toEqual({ start: 1.0, end: 2.2, kind: 'sarcasm', llm: true })
    expect(cues.some((c) => c.kind === 'panic')).toBe(true)
    expect(cues.some((c) => c.kind === 'salty')).toBe(false)
    expect(filterMainSpeakerWordCues(cues)).toEqual(cues)
    const track: AvatarAiSpeechTrack = {
      frameRate: 10, hardware: 'CPU', separated: false,
      mainVoice: Array.from({ length: 120 }, (_, i) => (i >= 65 ? 0 : 1)),
      vad: [], seal: [], open: [], spread: [], round: [], hap: [], ang: [], sad: [], swearSpans: []
    }
    expect(filterMainSpeakerWordCues(cues, track).some((c) => c.kind === 'panic')).toBe(false)
    expect(filterMainSpeakerWordCues(cues, track).some((c) => c.kind === 'sarcasm')).toBe(true)
    expect(mergeWordCues([
      { start: -1, end: 0.5, kind: 'smug' },
      { start: 1, end: 1.3, kind: 'smug' },
      { start: 1.6, end: 2.0, kind: 'smug', llm: true }
    ])).toEqual([{ start: 1, end: 2.0, kind: 'smug', llm: true }])
    expect(mergeWordCues([])).toEqual([])
  })
})
