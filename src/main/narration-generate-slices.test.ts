import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NarrationDraft } from './narration-analysis'
import type { NarrationWorker } from './narration-worker'
import { generateNarrationAudio } from './narration-generate'

vi.mock('./binaries', () => ({ ffmpegPath: () => join(process.cwd(), 'node_modules/ffmpeg-static/ffmpeg') }))
let directory = ''
afterEach(async () => { await rm(directory, { recursive: true, force: true }) })

describe('Narration synthesis requests', () => {
  it('splits a very long selection into requests the worker can read', async () => {
    directory = await mkdtemp(join(tmpdir(), 'otc-narration-slices-'))
    const count = 3000
    const phrases = Array.from({ length: count }, (_, index) => ({ id: `p${index}`, text: `Original ${index}.`,
      revisedText: `Spoken phrase ${index}.`, start: index * 4, end: index * 4 + 2, needsTimingReview: false }))
    const draft: NarrationDraft = { approved: true, contentKey: 'long', range: [0, count * 4], language: 'en', strength: 'balanced',
      originalPath: join(directory, 'original.wav'), speechPath: join(directory, 'speech.wav'),
      backgroundPath: join(directory, 'background.wav'), phrases }
    // A one-minute reference transcript is repeated in every phrase of a request.
    const anchor = { path: join(directory, 'anchor.wav'), text: 'word '.repeat(280), key: 'anchor' }
    const controller = new AbortController()
    const sizes: number[] = []
    const slices: string[][] = []
    const request = vi.fn((value: Record<string, unknown>): Promise<unknown> => {
      const size = Buffer.byteLength(JSON.stringify(value))
      // narration_worker.py treats a longer line as the end of its input.
      if (size > 4_000_000) return Promise.reject(new Error('Narration worker exited (0)'))
      sizes.push(size)
      const slice = value.phrases as { text: string }[]
      slices.push(slice.map((phrase) => phrase.text))
      if (slices.flat().length === count) controller.abort()
      return Promise.resolve(slice.map(() => 1))
    })
    const worker = { request } as unknown as NarrationWorker

    await expect(generateNarrationAudio(draft, directory, worker, controller.signal, undefined, undefined, undefined, anchor))
      .rejects.toThrow()
    // Every phrase once, in timeline order, in slices that each hold some phrases and stay far below the line limit.
    expect(slices.flat()).toEqual(phrases.map((phrase) => phrase.revisedText))
    expect(slices.length).toBeGreaterThan(1)
    expect(Math.min(...slices.map((slice) => slice.length))).toBeGreaterThan(0)
    expect(Math.max(...sizes)).toBeLessThan(1_100_000)
  })
})
