import { describe, expect, it } from 'vitest'
import { storedNarrationVoiceReference, type NarrationDraft } from './narration-analysis'

const stored = { path: '/shared-speech.wav', start: 1, end: 2, text: 'Stored.' }

function voiceDraft(voiceReference?: unknown): NarrationDraft {
  return { contentKey: 'key', range: [0, 20], language: 'en', strength: 'balanced', originalPath: '/original.wav',
    speechPath: '/speech.wav', backgroundPath: '/background.wav', approved: true,
    phrases: [{ id: 'phrase', start: 3, end: 4, text: 'Phrase.', revisedText: 'Phrase.', needsTimingReview: false }],
    ...(voiceReference === undefined ? {} : { voiceReference: voiceReference as NarrationDraft['voiceReference'] }) }
}

describe('Narration voice reference', () => {
  it('returns a copy of a valid stored reference up to the 60-second bound', () => {
    const selected = storedNarrationVoiceReference(voiceDraft(stored))
    expect(selected).toEqual(stored)
    expect(selected).not.toBe(stored)
    expect(storedNarrationVoiceReference(voiceDraft({ ...stored, end: 61 }))).toEqual({ ...stored, end: 61 })
  })

  it.each([
    ['no reference', undefined], ['not an object', 'speech.wav'], ['an empty path', { ...stored, path: ' ' }],
    ['empty text', { ...stored, text: '' }], ['a negative start', { ...stored, start: -1 }], ['an end before its start', { ...stored, end: 1 }],
    ['a non-finite end', { ...stored, end: Number.POSITIVE_INFINITY }], ['more than 60 seconds', { ...stored, end: 62 }]
  ])('takes no reference from phrases when the stored one has %s', (_name, reference) => {
    expect(storedNarrationVoiceReference(voiceDraft(reference))).toBeUndefined()
  })
})
