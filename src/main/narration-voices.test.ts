import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => '/tmp' } }))
vi.mock('./narration-audio', () => ({
  narrationFfmpeg: vi.fn(async (args: string[]) => {
    await writeFile(args.at(-1) ?? '', Buffer.alloc(128, 7))
  })
}))

import {
  DEFAULT_CUSTOM_VOICE_SAMPLE_TEXT,
  decodeBundledPresetWav,
  ensureVoiceAnchor,
  listVoicePresets,
  readBundledPresetPreview,
  readCachedVoiceAnchor,
  resolveVoiceSpec,
  voiceAnchorKey,
  voiceAnchorPath
} from './narration-voices'

let directory: string
let fixturePresetsDir: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'otc-narration-voices-'))
  fixturePresetsDir = join(directory, 'presets')
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

describe('narration voice catalog and hybrid anchors', () => {
  it('loads all 101 pregenerated instant voices from assets/voice-presets/catalog.json', async () => {
    const presets = await listVoicePresets()
    expect(presets).toHaveLength(101)
    expect(presets.every((item) => item.pregenerated)).toBe(true)
    expect(presets.find((item) => item.id === 'sovereign')?.pregenerated).toBe(true)
    expect(new Set(presets.map((item) => item.sampleText))).toEqual(new Set([DEFAULT_CUSTOM_VOICE_SAMPLE_TEXT]))
    expect(presets.every((item) => !!item.prompt)).toBe(true)
  })

  it('gracefully returns empty catalog when missing or corrupt and rejects invalid IDs', async () => {
    expect(await listVoicePresets(join(directory, 'missing'))).toEqual([])
    const badDir = join(directory, 'bad')
    await (await import('node:fs/promises')).mkdir(badDir, { recursive: true })
    await writeFile(join(badDir, 'catalog.json'), '{broken')
    expect(await listVoicePresets(badDir)).toEqual([])
    expect(await resolveVoiceSpec({ voiceId: 'original' })).toBeUndefined()
    await expect(resolveVoiceSpec({ voiceId: 'does-not-exist' })).rejects.toThrow('Unknown narration voice preset')
  })

  it('reads and decodes bundled .ogg presets and falls back to null when .ogg is absent', async () => {
    const fs = await import('node:fs/promises')
    await fs.mkdir(fixturePresetsDir, { recursive: true })
    await writeFile(join(fixturePresetsDir, 'catalog.json'), JSON.stringify([
      { id: 'instant-one', name: 'Instant One', category: 'Cat', tagline: 'Tag', prompt: 'Warm voice', sampleText: 'Hello.', seed: 100, pregenerated: true },
      { id: 'recipe-one', name: 'Recipe One', category: 'Cat', tagline: 'Tag', prompt: 'Bright voice', sampleText: 'Hi.', seed: 200, pregenerated: false },
      { id: '../escape', name: 'Bad', category: 'Cat', tagline: 'Tag', prompt: 'Bad', sampleText: 'Bad.', seed: 1, pregenerated: true }
    ]))
    const list = await listVoicePresets(fixturePresetsDir)
    expect(list).toHaveLength(2)

    const spec = await resolveVoiceSpec({ voiceId: 'instant-one' }, fixturePresetsDir)
    expect(spec?.pregenerated).toBe(true)
    if (!spec) return
    expect(await readBundledPresetPreview(spec, fixturePresetsDir)).toBeNull()
    expect(await decodeBundledPresetWav(spec, directory, new AbortController().signal, fixturePresetsDir)).toBeNull()

    await writeFile(join(fixturePresetsDir, 'instant-one.ogg'), Buffer.from('OggS'))
    const preview = await readBundledPresetPreview(spec, fixturePresetsDir)
    expect(preview?.mimeType).toBe('audio/ogg; codecs=opus')
    expect(Buffer.from(preview?.bytes ?? []).toString()).toBe('OggS')

    const decoded = await decodeBundledPresetWav(spec, directory, new AbortController().signal, fixturePresetsDir)
    expect(decoded?.text).toBe('Hello.')
    const decodedAgain = await decodeBundledPresetWav(spec, directory, new AbortController().signal, fixturePresetsDir)
    expect(decodedAgain).toEqual(decoded)

    const untouched = await resolveVoiceSpec({ voiceId: 'instant-one', customVoicePrompt: 'Warm voice', customVoiceSeed: 100 }, fixturePresetsDir)
    expect(untouched?.pregenerated).toBe(true)
    const edited = await resolveVoiceSpec({ voiceId: 'instant-one', customVoicePrompt: 'Warm crisp voice', customVoiceSeed: 100 }, fixturePresetsDir)
    expect(edited).toMatchObject({ kind: 'custom', pregenerated: false, prompt: 'Warm crisp voice' })
    const rerolled = await resolveVoiceSpec({ voiceId: 'instant-one', customVoiceSeed: 101 }, fixturePresetsDir)
    if (!rerolled) return
    expect(rerolled.pregenerated).toBe(false)
    expect(await readBundledPresetPreview(rerolled, fixturePresetsDir)).toBeNull()
    expect(voiceAnchorKey(rerolled)).not.toBe(voiceAnchorKey(spec))
  })

  it('gives edited custom voice prompt precedence, caches on-the-fly anchors, and caps disk count', async () => {
    const spec = await resolveVoiceSpec({ voiceId: 'atlas', customVoicePrompt: ' (Crisp\x00 studio host) ', customVoiceSeed: 12 })
    expect(spec).toMatchObject({ kind: 'custom', prompt: 'Crisp studio host', sampleText: DEFAULT_CUSTOM_VOICE_SAMPLE_TEXT, seed: 12 })
    const customOnly = await resolveVoiceSpec({ customVoicePrompt: 'Only prompt' })
    expect(customOnly).toMatchObject({ kind: 'custom', prompt: 'Only prompt', pregenerated: false })
    if (!spec) return
    const signal = new AbortController().signal
    expect(await readCachedVoiceAnchor(directory, spec)).toBeNull()

    const request = vi.fn(async (payload: Record<string, unknown>) => {
      await writeFile(String(payload.output), Buffer.alloc(128, 1))
      return 1.5
    })
    const first = await ensureVoiceAnchor({ request }, directory, spec, signal)
    expect(request).toHaveBeenCalledWith({
      action: 'design_voice',
      prompt: 'Crisp studio host',
      sampleText: DEFAULT_CUSTOM_VOICE_SAMPLE_TEXT,
      seed: 12,
      output: voiceAnchorPath(directory, spec)
    })
    expect(await ensureVoiceAnchor({ request }, directory, spec, signal)).toEqual(first)
    expect(request).toHaveBeenCalledOnce()
    expect((await readCachedVoiceAnchor(directory, spec))?.mimeType).toBe('audio/wav')

    const badSpec = await resolveVoiceSpec({ customVoicePrompt: 'Broken', customVoiceSeed: 10 })
    if (!badSpec) return
    await expect(ensureVoiceAnchor({ request: vi.fn().mockResolvedValue(0) }, directory, badSpec, signal))
      .rejects.toThrow('invalid voice preview')

    const anchorDir = join(directory, '.voice-anchors')
    for (let i = 0; i < 66; i += 1) {
      await writeFile(join(anchorDir, `${i.toString(16).padStart(64, '0')}.wav`), Buffer.alloc(64, 2))
    }
    const freshSpec = await resolveVoiceSpec({ customVoicePrompt: 'Newest', customVoiceSeed: 11 })
    if (!freshSpec) return
    await ensureVoiceAnchor({ request }, directory, freshSpec, signal)
    expect((await readdir(anchorDir)).length).toBeLessThanOrEqual(64)
  })
})
