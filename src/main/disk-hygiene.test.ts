import { mkdir, mkdtemp, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  ORPHAN_AGE_MS,
  pruneFacePreviewCache,
  pruneOvCache,
  readReachableProjectState,
  runDiskHygiene,
  scheduleDiskHygiene,
  sweepOrphanArtifacts
} from './disk-hygiene'

const uuidA = '11111111-1111-4111-8111-111111111111'
const uuidB = '22222222-2222-4222-8222-222222222222'
const uuidC = '33333333-3333-4333-8333-333333333333'
const uuidD = '44444444-4444-4444-8444-444444444444'
let root: string
let userData: string
let tempDir: string
let proxyDir: string

const nowMs = Date.now()
const oldDate = new Date(nowMs - ORPHAN_AGE_MS - 60_000)
const freshDate = new Date(nowMs - 60_000)

async function age(path: string, date: Date): Promise<void> {
  await utimes(path, date, date)
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'otc-disk-hygiene-'))
  userData = join(root, 'userData')
  tempDir = join(root, 'tmp')
  proxyDir = join(root, 'proxies')
  await Promise.all([
    mkdir(userData, { recursive: true }),
    mkdir(tempDir, { recursive: true }),
    mkdir(proxyDir, { recursive: true })
  ])
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('disk hygiene', () => {
  it('sweeps only stale matching orphan artifacts and preserves fresh or unrelated files', async () => {
    const staleTmp = join(tempDir, 'otc-avatar-abcdef')
    const freshTmp = join(tempDir, 'otc-narration-ff-123456')
    const unrelatedTmp = join(tempDir, 'other-dir-abcdef')
    const outsideTarget = join(root, 'outside')
    await Promise.all([mkdir(staleTmp), mkdir(freshTmp), mkdir(unrelatedTmp), mkdir(outsideTarget)])
    await symlink(outsideTarget, join(tempDir, 'otc-avatar-symlink'))
    await age(staleTmp, oldDate)
    await age(freshTmp, freshDate)
    await age(unrelatedTmp, oldDate)

    const faceDir = join(userData, 'face-preview')
    const structuralDir = join(userData, 'flashvsr-plus', 'models')
    const templateDir = join(userData, 'online-templates')
    await Promise.all([
      mkdir(faceDir, { recursive: true }),
      mkdir(structuralDir, { recursive: true }),
      mkdir(templateDir, { recursive: true })
    ])
    const staleDet = join(faceDir, 'detections-job-ab12')
    const staleFaceTmp = join(faceDir, `preview-0-30.mp4.${uuidA}.tmp`)
    const freshFaceTmp = join(faceDir, `detections.cache.json.${uuidB}.tmp`)
    const staleStruct = join(structuralDir, '.flash-structural-xyz')
    const staleProxy = join(proxyDir, `.0123456789abcdef01234567.${uuidA}.partial.mp4`)
    const keepProxy = join(proxyDir, '0123456789abcdef01234567.mp4')
    const staleTemplate = join(templateDir, `.imgflip-42.png.${uuidA}.tmp`)
    await mkdir(staleDet)
    await writeFile(staleFaceTmp, 'tmp')
    await writeFile(freshFaceTmp, 'fresh')
    await mkdir(staleStruct)
    await writeFile(staleProxy, 'partial')
    await writeFile(keepProxy, 'proxy')
    await writeFile(staleTemplate, 'tpl')
    await Promise.all([
      age(staleDet, oldDate), age(staleFaceTmp, oldDate), age(freshFaceTmp, freshDate),
      age(staleStruct, oldDate), age(staleProxy, oldDate), age(keepProxy, oldDate), age(staleTemplate, oldDate)
    ])

    const removed = await sweepOrphanArtifacts({ userDataDir: userData, tempDir, proxyCacheDir: proxyDir, nowMs })
    expect(removed).toBe(6)
    expect(await readdir(tempDir)).toEqual(expect.arrayContaining(['otc-narration-ff-123456', 'other-dir-abcdef', 'otc-avatar-symlink']))
    expect(await readdir(outsideTarget)).toEqual([])
    expect(await readdir(faceDir)).toEqual([`detections.cache.json.${uuidB}.tmp`])
    expect(await readdir(structuralDir)).toEqual([])
    expect(await readdir(proxyDir)).toEqual(['0123456789abcdef01234567.mp4'])
    expect(await readdir(templateDir)).toEqual([])
  })

  // editor-state.json is flat: the current snapshot's fields sit at the top level beside history and future.
  it('protects cross-UUID narration chains across the current snapshot, history, and future', async () => {
    const narRoot = join(userData, 'narration')
    for (const id of [uuidA, uuidB, uuidC, uuidD]) {
      const dir = join(narRoot, id)
      await mkdir(dir, { recursive: true })
      await age(dir, oldDate)
    }
    await writeFile(join(narRoot, uuidA, 'draft.json'), JSON.stringify({
      originalPath: join(narRoot, uuidB, 'original.wav'),
      voiceReference: { path: join(narRoot, uuidC, 'ref.wav') }
    }))
    await writeFile(join(narRoot, uuidB, 'draft.json'), JSON.stringify({ speechPath: join(narRoot, uuidB, 'speech.wav') }))
    await writeFile(join(userData, 'editor-state.json'), JSON.stringify({
      overlays: [{ narration: { draftId: uuidA } }],
      history: [{ overlays: [] }],
      future: []
    }))

    const state = await readReachableProjectState(userData)
    expect(state.protectedAll).toBe(false)
    expect([...state.narrationIds].sort()).toEqual([uuidA, uuidB, uuidC])

    const report = await runDiskHygiene({ userDataDir: userData, tempDir, proxyCacheDir: proxyDir, nowMs })
    expect(report.removedNarrationDirs).toBe(1)
    expect((await readdir(narRoot)).sort()).toEqual([uuidA, uuidB, uuidC])
  })

  it('keeps a deleted section folder that holds the shared voice reference of a surviving section', async () => {
    // prepareNarrationVoiceReference writes narration/<A>/.narration-reference-*/speech.wav; section B reuses it after A is gone.
    const narRoot = join(userData, 'narration')
    const reference = join(narRoot, uuidA, '.narration-reference-Ab12Cd', 'speech.wav')
    await mkdir(dirname(reference), { recursive: true })
    await mkdir(join(narRoot, uuidB), { recursive: true })
    await Promise.all([age(join(narRoot, uuidA), oldDate), age(join(narRoot, uuidB), oldDate)])
    await writeFile(join(narRoot, uuidB, 'draft.json'), JSON.stringify({ voiceReference: { path: reference } }))
    await writeFile(join(userData, 'editor-state.json'), JSON.stringify({ overlays: [{ narration: { draftId: uuidB } }] }))

    expect([...(await readReachableProjectState(userData)).narrationIds].sort()).toEqual([uuidA, uuidB])
    const report = await runDiskHygiene({ userDataDir: userData, tempDir, proxyCacheDir: proxyDir, nowMs })
    expect(report.removedNarrationDirs).toBe(0)
    expect((await readdir(narRoot)).sort()).toEqual([uuidA, uuidB])
  })

  it('keeps the Re-voice folders that only a kept copy of a partly restored project names', async () => {
    const narRoot = join(userData, 'narration')
    for (const id of [uuidA, uuidB, uuidC]) {
      await mkdir(join(narRoot, id), { recursive: true })
      await age(join(narRoot, id), oldDate)
    }
    await writeFile(join(userData, 'editor-state.json'), JSON.stringify({ overlays: [{ narration: { draftId: uuidA } }] }))
    await writeFile(join(userData, 'editor-state.unrestored-0123456789ab.json'), JSON.stringify({
      overlays: [{ narration: { draftId: uuidB } }]
    }))

    const report = await runDiskHygiene({ userDataDir: userData, tempDir, proxyCacheDir: proxyDir, nowMs })
    expect(report.removedNarrationDirs).toBe(1)
    expect((await readdir(narRoot)).sort()).toEqual([uuidA, uuidB])
  })

  it('fails safe when editor-state.json or a referenced draft is corrupt', async () => {
    const narRoot = join(userData, 'narration')
    const orphan = join(narRoot, uuidD)
    await mkdir(orphan, { recursive: true })
    await age(orphan, oldDate)
    await writeFile(join(userData, 'editor-state.json'), '{broken')

    const corruptReport = await runDiskHygiene({ userDataDir: userData, tempDir, proxyCacheDir: proxyDir, nowMs })
    expect(corruptReport.protectedAll).toBe(true)
    expect(corruptReport.removedNarrationDirs).toBe(0)

    await mkdir(join(narRoot, uuidA), { recursive: true })
    await writeFile(join(narRoot, uuidA, 'draft.json'), '{bad')
    await writeFile(join(userData, 'editor-state.json'), JSON.stringify({ overlays: [{ narration: { draftId: uuidA } }] }))
    const badDraft = await readReachableProjectState(userData)
    expect(badDraft.protectedAll).toBe(true)
  })

  it('applies soft byte and pair caps to unpinned face previews and skips when busy', async () => {
    const faceDir = join(userData, 'face-preview')
    await mkdir(faceDir, { recursive: true })
    await writeFile(join(faceDir, 'preview.mp4'), 'pinned')
    for (const [index, range] of ['0-10', '10-20', '20-30'].entries()) {
      const mp4 = join(faceDir, `preview-${range}.mp4`)
      const json = join(faceDir, `preview-${range}.json`)
      await writeFile(mp4, Buffer.alloc(100))
      await writeFile(json, '{}')
      const stamp = new Date(nowMs - (3 - index) * 60_000)
      await age(mp4, stamp)
      await age(json, stamp)
    }
    expect(await pruneFacePreviewCache(userData, { maxBytes: 120, maxPairs: 10, isBusy: () => true })).toBe(0)
    expect(await pruneFacePreviewCache(userData, { maxBytes: 120, maxPairs: 1 })).toBe(2)
    expect((await readdir(faceDir)).sort()).toEqual(['preview-20-30.json', 'preview-20-30.mp4', 'preview.mp4'])
  })

  it('caps unprivileged OpenVINO caches and preserves fresh files', async () => {
    const ovDir = join(userData, 'otc-voice-models', 'ov-cache', 'whisper')
    await mkdir(ovDir, { recursive: true })
    const oldBlob = join(ovDir, 'old.blob')
    const freshBlob = join(ovDir, 'fresh.blob')
    await writeFile(oldBlob, Buffer.alloc(100))
    await writeFile(freshBlob, Buffer.alloc(100))
    await age(oldBlob, new Date(nowMs - 2 * 60 * 60 * 1000))
    await age(freshBlob, freshDate)

    expect(await pruneOvCache([join(userData, 'otc-voice-models', 'ov-cache')], { maxBytes: 120, nowMs })).toBe(1)
    expect(await readdir(ovDir)).toEqual(['fresh.blob'])
  })

  it('handles missing state, non-object state, and deduplicated scheduling', async () => {
    expect((await readReachableProjectState(userData)).protectedAll).toBe(false)
    await writeFile(join(userData, 'editor-state.json'), '[]')
    expect((await readReachableProjectState(userData)).protectedAll).toBe(true)
    scheduleDiskHygiene(userData, () => false, { tempDir, proxyCacheDir: proxyDir, nowMs })
    scheduleDiskHygiene(userData, () => false, { tempDir, proxyCacheDir: proxyDir, nowMs })
    await new Promise((resolveDone) => setTimeout(resolveDone, 20))
  })
})
