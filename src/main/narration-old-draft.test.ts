import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AudioOverlay, ExportRequest } from '../types'
import { narrationContentKey, requireCurrentNarration, type NarrationDraft } from './narration-analysis'
import { narrationInputArgs } from './narration-input'
import { prepareNarrationSlice, upgradeLegacyDraft } from './narration-slice'

vi.mock('./binaries', () => ({ ffmpegPath: () => join(process.cwd(), 'node_modules/ffmpeg-static/ffmpeg') }))
const ffmpeg = join(process.cwd(), 'node_modules/ffmpeg-static/ffmpeg')
const signal = new AbortController().signal
let directory: string
let request: ExportRequest

// The selected-audio recipe before 2e3b3f8 reset each part to its first decoded sample. That placed join fades by
// packet timestamps: on a source whose AAC packets are off the 1024-sample grid a fade moves by up to one frame.
// This exact-timestamp fixture gives both recipes the same samples, so the saved fade is moved 96 samples here.
function oldRecipeArgs(output: string): string[] {
  return narrationInputArgs(request, [0, 4], output).map((arg) => arg
    .replaceAll('aresample=async=1:first_pts=0,', 'asetpts=PTS-STARTPTS,').replaceAll(',asetpts=N/SR/TB[', '[')
    .replace('afade=t=out:st=2.190000', 'afade=t=out:st=2.188000'))
}

function oldRecipeKey(): string {
  const args = oldRecipeArgs('')
  const sources = request.sources.map(({ metadata: { path, size, modifiedAt, hasAudio } }) => ({ path, size, modifiedAt, hasAudio }))
  return 'audio-v2:' + createHash('sha256').update(JSON.stringify({ models: 'models', range: [0, 4], sources, args })).digest('hex')
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'otc-narration-old-draft-'))
  const source = join(directory, 'source.m4a')
  // Compressed audio with a cut: the decoder's first sample after a seek is not on the seek point.
  execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000:duration=8',
    '-f', 'lavfi', '-i', 'anoisesrc=sample_rate=48000:duration=8:amplitude=0.2', '-filter_complex', 'amix=inputs=2',
    '-ac', '2', '-c:a', 'aac', '-b:a', '128k', source])
  request = { outputPath: '', canvas: { width: 64, height: 36, fps: 30, fit: 'contain' }, overlays: [],
    sources: [{ id: 's', metadata: { path: source, name: 'source', size: 1, modifiedAt: 1,
      width: 64, height: 36, fps: 30, duration: 8, videoCodec: 'h264', hasAudio: true } }],
    segments: [{ id: 'left', sourceId: 's', sourceStart: 0.5, sourceEnd: 2.7 }, { id: 'right', sourceId: 's', sourceStart: 3.9, sourceEnd: 7 }] }
})
afterEach(async () => { await rm(directory, { recursive: true, force: true }) })

function oldDraft(): NarrationDraft {
  const originalPath = join(directory, 'original.wav')
  execFileSync(ffmpeg, oldRecipeArgs(originalPath))
  return { stage: 'cleaned', approved: true, contentKey: oldRecipeKey(), range: [0, 4], language: 'en', strength: 'balanced',
    originalPath, speechPath: originalPath, backgroundPath: originalPath, phrases: [] }
}

describe('Re-voice drafts saved by an older audio recipe', () => {
  it('keep working when the selected audio is unchanged between join envelopes', async () => {
    const draft = oldDraft()
    expect(oldRecipeArgs('').join(' ')).toContain('st=2.188000')
    expect(draft.contentKey).not.toBe(narrationContentKey(request, draft.range, 'models'))
    await upgradeLegacyDraft(draft, request, 'models', directory, signal)
    expect(() => { requireCurrentNarration(draft, request, 'models') }).not.toThrow()
    expect(await readdir(directory)).toEqual(['original.wav', 'source.m4a'])
  })
  it('keep working for the right piece of a split draft', async () => {
    const piece = { id: 'piece', type: 'audio', path: '', start: 1.5, duration: 2.5, sourceIn: 1.5, volume: 1 } as AudioOverlay
    const sliced = await prepareNarrationSlice({ ...oldDraft(), id: 'd' }, request, piece, 'models', directory, signal)
    expect(() => { requireCurrentNarration(sliced, request, 'models') }).not.toThrow()
    expect(sliced.range).toEqual([1.5, 4])
  })
  it('still fail when the source audio changed', async () => {
    const draft = oldDraft()
    const key = draft.contentKey
    const source = request.sources[0]
    if (!source) throw new Error('Missing source')
    source.metadata.path = join(directory, 'other.m4a')
    execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000:duration=8',
      '-ac', '2', '-c:a', 'aac', source.metadata.path])
    await expect(upgradeLegacyDraft(draft, request, 'models', directory, signal)).rejects.toThrow('changed')
    expect(draft.contentKey).toBe(key)
    expect(await readdir(directory)).toEqual(['original.wav', 'other.m4a', 'source.m4a'])
  })
})
