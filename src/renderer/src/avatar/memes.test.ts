import { describe, expect, it } from 'vitest'
import { avatarCanvasExpansion, defaultAvatarSettings } from '@shared/avatar-types'
import type { AvatarAiSpeechTrack, AvatarMotionFrame, AvatarSpeechRawFrame, AvatarWordCue } from '@shared/types'
import { sculpt } from './character'
import { isComedyKind } from './comedy-pose'
import { react, type ReactionCue, type ReactionKind, type ScheduledReaction } from './direction'
import { collectExtendedEmotionCues, type EmotionSignalOptions } from './emotion-signals'
import { emitProceduralGag, MAX_GAG_TRIANGLES } from './gags'
import { controller, type MotionTrackInput } from './gaming'
import { isMemeGag } from './meme-gags'
import { MEME_KINDS } from './meme-pose'
import { collectMemeEmotionCues, mergeWordCueSources } from './meme-signals'
import { Mesh } from './mesh'
import { collectReactionEvidence, FEATURED_PRIORITY, scheduleReactions } from './reactions'
import { analyzeRawSpeechFrames, performFromRawFrames } from './speech'
import { detectEvents } from './speech-events'
import { reactionPunchZoom } from './stage-presence'
import { sceneProjectedBounds } from './stage-view'
import { THUMBNAIL_MARGIN, THUMBNAIL_SIZE, thumbnailPose } from './thumbnail'
import type { AvatarGag, AvatarPose } from './types'
import { flatCat } from '../../../../tests/avatar-cats'
import { sculptSuite } from '../../../../tests/sculpt-suite'

const cat = flatCat([196, 178, 152], 160)
const voiceBands: [number, number, number, number, number, number] = [0.16, 0.22, 0.26, 0.16, 0.12, 0.08]
const roundBands: [number, number, number, number, number, number] = [0.22, 0.34, 0.2, 0.16, 0.05, 0.03]
const bassBands: [number, number, number, number, number, number] = [0.76, 0.14, 0.05, 0.03, 0.01, 0.01]
const quietBands: [number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0]

const MEME_GAGS: readonly Exclude<AvatarGag, 0>[] = [
  'sixSeven', 'cinemaStars', 'flames', 'skull', 'quotes', 'thought', 'cloud', 'shockRing', 'musicNote'
]

function makeRaw(seconds: number, build?: (i: number, t: number) => Partial<AvatarSpeechRawFrame>): AvatarSpeechRawFrame[] {
  return Array.from({ length: Math.round(seconds * 100) }, (_, i) => {
    const t = i / 100
    const ref = t < 0.7
    const base: AvatarSpeechRawFrame = {
      time: t, energy: ref ? 4.2 : 0.0005, f0: ref ? 165 : 0, bands: ref ? voiceBands : quietBands
    }
    return build ? { ...base, ...build(i, t) } : base
  })
}

function makeAi(
  seconds: number,
  patch?: (i: number, t: number) => Partial<Record<'vad' | 'hap' | 'ang' | 'sad' | 'mainVoice', number>>,
  wordCues?: AvatarWordCue[]
): AvatarAiSpeechTrack {
  const n = Math.round(seconds * 100)
  const z = (): number[] => new Array<number>(n).fill(0)
  const vad = z(), hap = z(), ang = z(), sad = z(), mainVoice = new Array<number>(n).fill(1)
  for (let i = 0; i < n; i += 1) {
    const p = patch?.(i, i / 100)
    if (!p) continue
    if (p.vad !== undefined) vad[i] = p.vad
    if (p.hap !== undefined) hap[i] = p.hap
    if (p.ang !== undefined) ang[i] = p.ang
    if (p.sad !== undefined) sad[i] = p.sad
    if (p.mainVoice !== undefined) mainVoice[i] = p.mainVoice
  }
  return {
    frameRate: 100, hardware: 'CPU', separated: true, mainVoice, vad, seal: z(),
    open: vad.map((v) => v * 0.5), spread: z(), round: z(), hap, ang, sad, swearSpans: [], wordCues
  }
}

function makeMotion(seconds: number, fps: number, fn: (i: number, t: number) => Partial<AvatarMotionFrame>): MotionTrackInput {
  return {
    fps, width: 96,
    frames: Array.from({ length: Math.round(seconds * fps) }, (_, i) => ({
      dx: 0, dy: 0, localX: 0, localY: 0, diff: 2, action: 0.04, confidence: 0.92, cut: false, ...fn(i, i / fps)
    }))
  }
}

function runMemeDetectors(raw: readonly AvatarSpeechRawFrame[], options: EmotionSignalOptions = {}): ReactionCue[] {
  const analysis = analyzeRawSpeechFrames(raw)
  const detected = detectEvents(analysis.frames, analysis.median, analysis.high)
  const ctrl = options.motionTrack ? controller(options.motionTrack, 1) : () => ({})
  const evidence = collectReactionEvidence(analysis.frames, ctrl, analysis.frames.length / 100)
  return collectMemeEmotionCues(analysis, detected, evidence, ctrl, options)
}

describe('Wave 2 viral meme, Qwen LLM, prosodic sarcasm, and subtle detectors', () => {
  it('merges options.wordCues + aiTrack.wordCues and detects all 12 word-cued Wave 2 reactions & Qwen llm tags', () => {
    const merged = mergeWordCueSources({
      wordCues: [{ start: 1.0, end: 1.3, kind: 'cinema' }, { start: 3.0, end: 3.4, kind: 'smug' }],
      aiTrack: makeAi(5, undefined, [{ start: 1.15, end: 1.45, kind: 'cinema', llm: true }, { start: 4.0, end: 4.3, kind: 'sixSeven' }])
    })
    expect(merged).toEqual([
      { start: 1.0, end: 1.45, kind: 'cinema', llm: true },
      { start: 3.0, end: 3.4, kind: 'smug' },
      { start: 4.0, end: 4.3, kind: 'sixSeven' }
    ])

    const rawBoth = makeRaw(7, (_i, t) => (
      t >= 1.9 && t < 2.4 ? { energy: 3.2, f0: 188, bands: voiceBands }
        : t >= 4.4 && t < 4.9 ? { energy: 3.2, f0: 168, bands: voiceBands } : {}
    ))
    const aiBoth = makeAi(7, (_i, t) => ({ vad: t < 0.7 || (t >= 1.9 && t < 2.4) || (t >= 4.4 && t < 4.9) ? 0.9 : 0 }), [
      { start: 4.45, end: 4.85, kind: 'smug' }
    ])
    const analysis = analyzeRawSpeechFrames(rawBoth)
    const detected = detectEvents(analysis.frames, analysis.median, analysis.high)
    const ev = collectReactionEvidence(analysis.frames, () => ({}), 7)
    const wave1 = collectExtendedEmotionCues(analysis, detected, ev, () => ({}), {
      aiTrack: aiBoth, wordCues: [{ start: 1.95, end: 2.35, kind: 'love' }]
    })
    expect(wave1.map((c) => c.kind)).toEqual(['love', 'smug'])

    const directKinds = [
      'sixSeven', 'cinema', 'sus', 'cook', 'aura', 'skull',
      'mindblown', 'sarcasm', 'thinking', 'salty', 'nervous', 'disgust'
    ] as const
    const voiceRaw = makeRaw(6, (_i, t) => (t >= 2.0 && t < 2.45 ? { energy: 2.8, f0: 170, bands: voiceBands } : {}))
    const silentRaw = makeRaw(6, () => ({ energy: 0.0005, f0: 0, bands: quietBands }))
    const suppAi = makeAi(6, (_i, t) => ({ vad: 0.9, mainVoice: t >= 1.9 && t < 2.6 ? 0.1 : 1 }))

    for (const kind of directKinds) {
      const cue: AvatarWordCue = { start: 2.05, end: 2.4, kind }
      expect(runMemeDetectors(voiceRaw, { wordCues: [cue] }).some((c) => c.kind === kind && c.source === 'word'), kind).toBe(true)
      expect(runMemeDetectors(silentRaw, { wordCues: [cue] }).some((c) => c.kind === kind), `silent-${kind}`).toBe(false)
      expect(runMemeDetectors(voiceRaw, { aiTrack: suppAi, wordCues: [cue] }).some((c) => c.kind === kind), `supp-${kind}`).toBe(false)
    }

    const quietLlmRaw = makeRaw(6, (_i, t) => (t >= 2.0 && t < 2.4 ? { energy: 0.9, f0: 0, bands: voiceBands } : {}))
    const llmAi = makeAi(6, (_i, t) => ({ vad: t >= 2.0 && t < 2.4 ? 0.85 : 0 }), [
      { start: 2.02, end: 2.38, kind: 'sarcasm', llm: true },
      { start: 2.05, end: 2.38, kind: 'panic', llm: true }
    ])
    const llmCues = runMemeDetectors(quietLlmRaw, { aiTrack: llmAi })
    expect(llmCues.some((c) => c.kind === 'sarcasm' && c.source === 'llm')).toBe(true)
    expect(llmCues.some((c) => c.kind === 'panic' && c.source === 'llm')).toBe(true)
  })

  it('detects prosodic sarcasm on praise words (flat/falling F0, SER ang/sad, post-crash) and rejects genuine joy', () => {
    const praise: AvatarWordCue = { start: 2.6, end: 3.05, kind: 'praise' }
    const flatRaw = makeRaw(6, (_i, t) => (t >= 2.55 && t < 3.1 ? { energy: 2.8, f0: 154, bands: voiceBands } : {}))
    expect(runMemeDetectors(flatRaw, { wordCues: [praise] }).some((c) => c.kind === 'sarcasm' && c.source === 'prosody')).toBe(true)

    const fallingRaw = makeRaw(6, (i, t) => (
      t >= 2.55 && t < 3.1 ? { energy: 3.1, f0: 184 - (i - 255) * 0.75, bands: voiceBands } : {}
    ))
    expect(runMemeDetectors(fallingRaw, { wordCues: [praise] }).some((c) => c.kind === 'sarcasm' && c.source === 'prosody')).toBe(true)

    const joyfulRaw = makeRaw(6, (i, t) => (
      t >= 2.55 && t < 3.1 ? { energy: 4.5, f0: 175 + (i - 255) * 1.1, bands: voiceBands } : {}
    ))
    const joyfulAi = makeAi(6, (_i, t) => ({ vad: t < 0.7 || (t >= 2.55 && t < 3.1) ? 0.92 : 0, hap: 0.76 }))
    expect(runMemeDetectors(joyfulRaw, { aiTrack: joyfulAi, wordCues: [praise] }).some((c) => c.kind === 'sarcasm')).toBe(false)

    const bitterAi = makeAi(6, (_i, t) => ({ vad: t < 0.7 || (t >= 2.55 && t < 3.1) ? 0.92 : 0, ang: 0.38, hap: 0.1 }))
    expect(runMemeDetectors(joyfulRaw, { aiTrack: bitterAi, wordCues: [praise] }).some((c) => c.kind === 'sarcasm' && c.source === 'prosody')).toBe(true)

    const crashMotion = makeMotion(6, 25, (_i, t) => (t >= 0.8 && t < 1.8 ? { dx: 3, action: 0.88, diff: 16 } : { action: 0.03 }))
    expect(runMemeDetectors(joyfulRaw, { motionTrack: crashMotion, aiTrack: joyfulAi, wordCues: [praise] })
      .some((c) => c.kind === 'sarcasm' && c.source === 'prosody')).toBe(true)
  })

  it('detects signal-only thinking, salty, nervous, mindblown, and rhythmic vibing without word cues', () => {
    const thinkRaw = makeRaw(6, (i, t) => (
      t >= 2.0 && t < 2.65 ? { energy: 2.1, f0: 156 + (i - 200) * 0.24, bands: roundBands } : {}
    ))
    expect(runMemeDetectors(thinkRaw).some((c) => c.kind === 'thinking' && c.source === 'contemplative')).toBe(true)

    const saltyRaw = makeRaw(6, (_i, t) => (t >= 2.0 && t < 2.8 ? { energy: 2.4, f0: 148, bands: voiceBands } : {}))
    const saltyAi = makeAi(6, (_i, t) => ({ vad: t < 0.7 || (t >= 2.0 && t < 2.8) ? 0.9 : 0, ang: 0.46 }))
    expect(runMemeDetectors(saltyRaw, { aiTrack: saltyAi }).some((c) => c.kind === 'salty' && c.source === 'grumble')).toBe(true)

    const mutterRaw = makeRaw(6, (_i, t) => (t >= 2.4 && t < 3.05 ? { energy: 2.0, f0: 138, bands: voiceBands } : {}))
    const crashMotion = makeMotion(6, 25, (_i, t) => (t >= 0.9 && t < 2.0 ? { dx: 2.8, action: 0.85, diff: 16 } : { action: 0.03 }))
    expect(runMemeDetectors(mutterRaw, { motionTrack: crashMotion }).some((c) => c.kind === 'salty' && c.source === 'post-crash')).toBe(true)

    const nervousRaw = makeRaw(6, (_i, t) => (
      (t >= 2.25 && t < 2.42) || (t >= 2.52 && t < 2.68) ? { energy: 2.1, f0: 178, bands: voiceBands } : {}
    ))
    const tensionCut = makeMotion(6, 25, (_i, t) => (Math.abs(t - 2.0) < 0.015 ? { cut: true, diff: 52 } : { action: 0.06 }))
    expect(runMemeDetectors(nervousRaw, { motionTrack: tensionCut }).some((c) => c.kind === 'nervous' && c.source === 'tension')).toBe(true)

    const aweRaw = makeRaw(8, (_i, t) => (t >= 2.2 && t < 2.7 ? { energy: 9.8, f0: 235, bands: roundBands } : {}))
    const bigSpikeMotion = makeMotion(8, 25, (_i, t) => (t >= 1.2 && t < 2.15 ? { dx: 3.2, action: 0.88, diff: 18 } : { action: 0.08 }))
    expect(runMemeDetectors(aweRaw, { motionTrack: bigSpikeMotion }).some((c) => c.kind === 'mindblown' && c.source === 'awe')).toBe(true)

    const vibeRaw = makeRaw(7, (_i, t) => {
      for (const beat of [1.5, 2.0, 2.5, 3.0, 3.5]) {
        if (Math.abs(t - beat) < 0.04) return { energy: 3.4, f0: 0, bands: bassBands }
      }
      return t >= 1.2 ? { energy: 0.04, f0: 0, bands: quietBands } : {}
    })
    expect(runMemeDetectors(vibeRaw).some((c) => c.kind === 'vibing' && c.source === 'rhythm')).toBe(true)

    const voicedBeats = makeRaw(7, (_i, t) => {
      for (const beat of [1.5, 2.0, 2.5, 3.0]) {
        if (t >= beat && t < beat + 0.25) return { energy: 3.4, f0: 175, bands: voiceBands }
      }
      return t >= 1.2 ? { energy: 0.04, f0: 0, bands: quietBands } : {}
    })
    expect(runMemeDetectors(voicedBeats).some((c) => c.kind === 'vibing')).toBe(false)
  })
})

describe('Wave 2 expressive poses, meme arbitration priority, stage punch-in, and cinema thumbnail', sculptSuite, () => {
  it('produces unmistakable signature poses across all 13 Wave 2 reactions', () => {
    const sample = (kind: ReactionKind, uFrac = 0.35): Partial<AvatarPose> => {
      expect(isComedyKind(kind)).toBe(true)
      const dur = kind === 'vibing' ? 2.2 : 1.75
      const cue: ScheduledReaction = { time: 1, peak: 1.22, end: 1 + dur, kind, source: 'word', featured: true, side: 1 }
      return react({ open: 0.2, round: 0.1, spread: 0.15 }, 1 + uFrac * dur, cue)
    }

    const s67a = sample('sixSeven', 0.24), s67b = sample('sixSeven', 0.35)
    expect(((s67a.pawL ?? 0) - (s67a.pawR ?? 0)) * ((s67b.pawL ?? 0) - (s67b.pawR ?? 0))).toBeLessThan(0)
    expect(s67b.gag).toBe('sixSeven')

    const cinema = sample('cinema', 0.4)
    expect(cinema.pawL ?? 0).toBeGreaterThan(1.05)
    expect(cinema.pawR ?? 0).toBeGreaterThan(1.05)
    expect(cinema.hypeRim ?? 0).toBeGreaterThan(0.8)
    expect(cinema.gag).toBe('cinemaStars')

    const sus = sample('sus', 0.4)
    expect(sus.gazeX ?? 0).toBeGreaterThan(0.75)
    expect(Math.abs((sus.blinkL ?? 0) - (sus.blinkR ?? 0))).toBeGreaterThan(0.1)
    expect(sus.glint ?? 0).toBeGreaterThan(0.6)
    expect(sus.gag).toBe(0)

    const cook = sample('cook', 0.4)
    expect(cook.crane ?? 0).toBeGreaterThan(0.8)
    expect(cook.hypeRim ?? 0).toBeGreaterThan(0.65)
    expect(cook.gag).toBe('flames')

    const aura = sample('aura', 0.4)
    expect([aura.yaw, aura.gazeX]).toEqual([0, 0])
    expect(aura.glint ?? 0).toBeGreaterThan(0.75)
    expect(aura.gag).toBe('smugSparkle')

    const skull = sample('skull', 0.35)
    expect(skull.pitch ?? 0).toBeLessThan(-10)
    expect(skull.open ?? 0).toBeGreaterThan(0.7)
    expect(skull.gag).toBe('skull')

    const sarcasm = sample('sarcasm', 0.4)
    expect(sarcasm.gazeY ?? 0).toBeLessThan(-0.55)
    expect(sarcasm.gag).toBe('quotes')

    const thinking = sample('thinking', 0.4)
    expect(thinking.gazeY ?? 0).toBeLessThan(-0.6)
    expect(thinking.round ?? 0).toBeGreaterThanOrEqual(0.3)
    expect(thinking.gag).toBe('thought')

    const salty = sample('salty', 0.4)
    expect(salty.brow ?? 0).toBeLessThan(-0.55)
    expect(salty.rageRim ?? 0).toBeGreaterThan(0.25)
    expect(salty.gag).toBe('cloud')

    const nervous = sample('nervous', 0.35)
    expect(nervous.earL ?? 0).toBeLessThan(-0.65)
    expect(nervous.gag).toBe('drop')

    const disgust = sample('disgust', 0.4)
    expect(disgust.crane ?? 0).toBeLessThan(-0.55)
    expect(disgust.gag).toBe(0)

    const blown = sample('mindblown', 0.35)
    expect(blown.pupil ?? 0).toBeGreaterThan(0.6)
    expect(blown.open ?? 0).toBeGreaterThan(0.75)
    expect(blown.gag).toBe('shockRing')

    const vibeA = sample('vibing', 0.32), vibeB = sample('vibing', 0.58)
    expect(Math.sign(vibeA.roll ?? 0)).not.toBe(Math.sign(vibeB.roll ?? 0))
    expect(vibeA.gag).toBe('musicNote')
  })

  it('prioritizes explicit meme catchphrases right behind coverMouth, punches in high-impact memes only, and sculpts cinema thumbnail', () => {
    expect(MEME_KINDS).toHaveLength(13)
    expect(FEATURED_PRIORITY.slice(0, 6)).toEqual(['sixSeven', 'cinema', 'skull', 'sus', 'cook', 'aura'])
    expect(scheduleReactions({ lulls: [], cues: [] }, [], [], [], {
      comedyCues: [
        { time: 5.0, kind: 'rage', source: 'ai', featured: true },
        { time: 5.2, kind: 'cinema', source: 'word', featured: true }
      ]
    }).map((r) => r.kind)).toEqual(['cinema'])
    expect(scheduleReactions({ lulls: [], cues: [] }, [{ start: 4.9, end: 5.4 }], [], [], {
      comedyCues: [{ time: 5.1, kind: 'sixSeven', source: 'word', featured: true }]
    })).toEqual([])

    for (const high of ['cinema', 'sixSeven', 'skull', 'mindblown', 'aura', 'cook'] as const) {
      expect(reactionPunchZoom(high, 0.1), high).toBeGreaterThan(0.08)
    }
    for (const subtle of ['sarcasm', 'thinking', 'salty', 'nervous', 'disgust', 'vibing'] as const) {
      expect(reactionPunchZoom(subtle, 0.1), subtle).toBe(0)
    }

    const perfRaw = makeRaw(6, (_i, t) => (t >= 2.0 && t < 2.5 ? { energy: 3.4, f0: 175, bands: voiceBands } : {}))
    const perf = performFromRawFrames(perfRaw, () => ({}), undefined, {
      wordCues: [{ start: 2.05, end: 2.45, kind: 'cinema' }], presence: 'dynamic'
    })
    expect(perf.reactions.some((r) => r.kind === 'cinema')).toBe(true)
    expect(perf.pose(2.35).pawL ?? 0).toBeGreaterThan(1)
    expect(perf.pose(2.15).stageZoom ?? 0).toBeGreaterThan(0.08)

    const pose = thumbnailPose({ ...defaultAvatarSettings, hat: 'crown', desk: 'gaming' }, 'cinema')
    expect([pose.pawL, pose.pawR, pose.hypeRim, pose.gag]).toEqual([1.15, 1.15, 0.9, 'cinemaStars'])
    const m = new Mesh()
    m.detail = 0.3
    sculpt(m, cat, pose)
    const b = sceneProjectedBounds(m, pose as AvatarPose)
    const cx = m.frame[16] ?? 512, cy = m.frame[17] ?? 512, z = m.frame[18] ?? 1
    expect(512 + (b.minX - cx) * z).toBeGreaterThanOrEqual(THUMBNAIL_MARGIN - 0.5)
    expect(512 + (b.maxX - cx) * z).toBeLessThanOrEqual(THUMBNAIL_SIZE - THUMBNAIL_MARGIN + 0.5)
    expect(512 + (b.minY - cy) * z).toBeGreaterThanOrEqual(THUMBNAIL_MARGIN - 0.5)
    expect(512 + (b.maxY - cy) * z).toBeLessThanOrEqual(THUMBNAIL_SIZE - THUMBNAIL_MARGIN + 0.5)
  })

  it('keeps all 9 new 3D gag meshes <= 1200 tris at detail=1, m.opaque-only, obstacle-clear, and within canvas bounds', () => {
    const m = new Mesh(), mGag = new Mesh()
    m.detail = mGag.detail = 1
    sculpt(m, cat, { desk: 'none', hat: 'witch', glasses: 'star', time: 2 })
    for (const gag of MEME_GAGS) {
      expect(isMemeGag(gag)).toBe(true)
      sculpt(mGag, cat, { desk: 'none', hat: 'witch', glasses: 'star', time: 2, gag, gagU: 0.35, gagSize: 1, gagSide: -1 })
      const addedTris = (mGag.count - m.count) / 3
      expect(addedTris, gag).toBeGreaterThan(0)
      expect(addedTris, gag).toBeLessThanOrEqual(MAX_GAG_TRIANGLES)
      expect(mGag.opaque - m.opaque, gag).toBe(mGag.count - m.count)
      expect(mGag.count - mGag.opaque, gag).toBe(m.count - m.opaque)
    }

    const combos: readonly Partial<AvatarPose>[] = [
      { hat: 'witch', glasses: 'star', neckwear: 'none', desk: 'gaming' },
      { hat: 'angel-halo', glasses: 'none', neckwear: 'angel-wings', desk: 'none' },
      { hat: 'demon-horns', glasses: 'cyber-hud', neckwear: 'demon-wings', desk: 'gaming', pet: 'alley-paper-plane' }
    ]
    for (const combo of combos) {
      const { xPad, topPad } = avatarCanvasExpansion(combo.neckwear ?? 'none')
      const [left, right, top, bottom] = [-1024 * xPad, 1024 * (1 + xPad), -1024 * topPad, 1024]
      for (const yaw of [-85, 0, 85]) {
        for (const gag of MEME_GAGS) {
          m.detail = 0.22
          sculpt(m, cat, { ...combo, yaw, gag, gagU: 0.35, gagSize: 1, gagSide: -1, stageZoom: 0.12 })
          const b = sceneProjectedBounds(m, combo as AvatarPose)
          const cx = m.frame[16] ?? 512, cy = m.frame[17] ?? 512, z = m.frame[18] ?? 1
          expect(512 + (b.minX - cx) * z, `${gag}@${yaw}`).toBeGreaterThanOrEqual(left)
          expect(512 + (b.maxX - cx) * z, `${gag}@${yaw}`).toBeLessThanOrEqual(right)
          expect(512 + (b.minY - cy) * z, `${gag}@${yaw}`).toBeGreaterThanOrEqual(top)
          expect(512 + (b.maxY - cy) * z, `${gag}@${yaw}`).toBeLessThanOrEqual(bottom)
        }
      }
    }

    m.clear()
    for (let y = 0; y <= 500; y += 20) m.point([-40, y, 200], [0, 0], [1, 1, 1, 1])
    for (const gag of ['sixSeven', 'flames', 'skull', 'quotes', 'thought', 'cloud', 'shockRing', 'musicNote'] as const) {
      expect(emitProceduralGag(
        m, { ...defaultAvatarSettings, neckwear: 'none', gag, gagU: 0.35, gagSize: 1, gagSide: -1 } as unknown as AvatarPose,
        (p) => [512 + p[0], p[1], p[2]], { headRanges: [[0, m.n]] }
      ), gag).toBe(false)
    }
  })
})
