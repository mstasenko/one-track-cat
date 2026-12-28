import { describe, expect, it } from 'vitest'
import { avatarCanvasExpansion, defaultAvatarSettings } from '@shared/avatar-types'
import type { AvatarAiSpeechTrack, AvatarMotionFrame, AvatarSpeechRawFrame, AvatarWordCue } from '@shared/types'
import { sculpt } from './character'
import { franticTypingTime, isComedyKind } from './comedy-pose'
import { react, type ReactionCue, type ReactionKind, type ScheduledReaction } from './direction'
import { isExtendedGag } from './emotion-gags'
import { collectExtendedEmotionCues, type EmotionSignalOptions } from './emotion-signals'
import { emitProceduralGag, MAX_GAG_TRIANGLES } from './gags'
import { controller, type MotionTrackInput } from './gaming'
import { Mesh } from './mesh'
import { collectReactionEvidence, FEATURED_PRIORITY, scheduleReactions } from './reactions'
import { analyzeRawSpeechFrames, performFromRawFrames } from './speech'
import { detectEvents } from './speech-events'
import { buildStagePresence, reactionPunchZoom, sampleStagePresence } from './stage-presence'
import { sceneProjectedBounds } from './stage-view'
import type { AvatarGag, AvatarPose, GameControlPose } from './types'
import { flatCat } from '../../../../tests/avatar-cats'
import { sculptSuite } from '../../../../tests/sculpt-suite'

const cat = flatCat([196, 178, 152], 160)
const voiceBands: [number, number, number, number, number, number] = [0.16, 0.22, 0.26, 0.16, 0.12, 0.08]
const quietBands: [number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0]

const NEW_KINDS: readonly ReactionKind[] = [
  'smug', 'panic', 'cry', 'deadpan', 'love', 'scheme', 'dizzy', 'sleepy'
]
const NEW_GAGS: readonly Exclude<AvatarGag, 0>[] = [
  'smugSparkle', 'doubleDrop', 'tears', 'dots', 'hearts', 'orbitStars', 'zzz'
]

function makeRaw(seconds: number, build?: (i: number, t: number) => Partial<AvatarSpeechRawFrame>): AvatarSpeechRawFrame[] {
  return Array.from({ length: Math.round(seconds * 100) }, (_, i) => {
    const t = i / 100
    const ref = t < 0.8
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

function runEmotionDetectors(
  raw: readonly AvatarSpeechRawFrame[],
  options: EmotionSignalOptions = {},
  customCtrl?: (t: number) => Partial<GameControlPose>
): ReactionCue[] {
  const analysis = analyzeRawSpeechFrames(raw)
  const detected = detectEvents(analysis.frames, analysis.median, analysis.high)
  const ctrl = customCtrl ?? (options.motionTrack ? controller(options.motionTrack, 1) : () => ({}))
  const evidence = collectReactionEvidence(analysis.frames, ctrl, analysis.frames.length / 100)
  return collectExtendedEmotionCues(analysis, detected, evidence, ctrl, options)
}

describe('extended 8 action-connected emotion detectors', () => {
  it('detects smug from wordCues (options and aiTrack fallback) and DSP post-clutch phrases, rejecting anger/sadness/suppressed', () => {
    const raw = makeRaw(6, (_i, t) => (t >= 2.0 && t < 2.45 ? { energy: 3.4, f0: 172, bands: voiceBands } : {}))
    const cue: AvatarWordCue = { start: 2.05, end: 2.38, kind: 'smug' }
    expect(runEmotionDetectors(raw, { wordCues: [cue] }).some((c) => c.kind === 'smug' && c.source === 'word')).toBe(true)

    const aiFallback = makeAi(6, (_i, t) => ({ vad: t < 0.8 || (t >= 2.0 && t < 2.45) ? 0.9 : 0 }), [cue])
    expect(runEmotionDetectors(raw, { aiTrack: aiFallback }).some((c) => c.kind === 'smug' && c.source === 'word')).toBe(true)

    const angryAi = makeAi(6, (_i, t) => ({ vad: 0.9, ang: t >= 1.9 && t < 2.6 ? 0.72 : 0 }))
    expect(runEmotionDetectors(raw, { aiTrack: angryAi, wordCues: [cue] }).some((c) => c.kind === 'smug')).toBe(false)
    const sadAi = makeAi(6, (_i, t) => ({ vad: 0.9, sad: t >= 1.9 && t < 2.6 ? 0.68 : 0 }))
    expect(runEmotionDetectors(raw, { aiTrack: sadAi, wordCues: [cue] }).some((c) => c.kind === 'smug')).toBe(false)
    const suppAi = makeAi(6, (_i, t) => ({ vad: 0.9, mainVoice: t >= 1.9 && t < 2.6 ? 0.1 : 1 }))
    expect(runEmotionDetectors(raw, { aiTrack: suppAi, wordCues: [cue] }).some((c) => c.kind === 'smug')).toBe(false)

    const clutchRaw = makeRaw(7, (_i, t) => (t >= 3.3 && t < 4.1 ? { energy: 2.9, f0: 168, bands: voiceBands } : {}))
    const clutchMotion = makeMotion(7, 25, (_i, t) => (
      t >= 1.6 && t < 3.1 ? { dx: 2.8, dy: 0.6, action: 0.88, diff: 16 } : { action: 0.03, diff: 1 }
    ))
    expect(runEmotionDetectors(clutchRaw, { motionTrack: clutchMotion }).some((c) => c.kind === 'smug' && c.source === 'clutch')).toBe(true)

    const cutClutch = makeMotion(7, 25, (_i, t) => (
      t >= 1.6 && t < 3.1 ? { dx: 2.8, action: 0.88, diff: 16, cut: Math.abs(t - 2.3) < 0.03 } : { action: 0.03, diff: 1 }
    ))
    expect(runEmotionDetectors(clutchRaw, { motionTrack: cutClutch }).some((c) => c.kind === 'smug')).toBe(false)
  })

  it('detects panic from word+action/urgency and DSP breathless fast action, rejecting calm/happy/suppressed cases', () => {
    const quietWordRaw = makeRaw(6, (_i, t) => (t >= 2.2 && t < 2.55 ? { energy: 1.5, f0: 175, bands: voiceBands } : {}))
    const cue: AvatarWordCue = { start: 2.22, end: 2.52, kind: 'panic' }
    expect(runEmotionDetectors(quietWordRaw, { wordCues: [cue] }).some((c) => c.kind === 'panic')).toBe(false)

    const activeMotion = makeMotion(6, 25, (_i, t) => (t >= 1.9 && t < 2.9 ? { dx: 2.4, action: 0.72, diff: 14 } : {}))
    expect(runEmotionDetectors(quietWordRaw, { wordCues: [cue], motionTrack: activeMotion }).some((c) => c.kind === 'panic' && c.source === 'word')).toBe(true)

    const loudWordRaw = makeRaw(6, (_i, t) => (t >= 2.2 && t < 2.55 ? { energy: 4.8, f0: 215, bands: voiceBands } : {}))
    expect(runEmotionDetectors(loudWordRaw, { wordCues: [cue] }).some((c) => c.kind === 'panic' && c.source === 'word')).toBe(true)

    const fastRaw = makeRaw(6, (_i, t) => {
      for (const b of [2.0, 2.22, 2.44, 2.66, 2.88]) {
        if (t >= b && t < b + 0.12) return { energy: 3.9, f0: 210, bands: voiceBands }
      }
      return t >= 1.95 && t < 3.1 ? { energy: 0.05, f0: 0, bands: quietBands } : {}
    })
    const flipMotion = makeMotion(6, 25, (_i, t) => {
      if (t < 1.9 || t >= 3.2) return {}
      const dir = Math.floor((t - 1.9) / 0.2) % 2 === 0 ? 1 : -1
      return { dx: dir * 3.1, dy: 0.3, action: 0.92, diff: 16, confidence: 0.93 }
    })
    expect(runEmotionDetectors(fastRaw, { motionTrack: flipMotion }).some((c) => c.kind === 'panic' && c.source === 'action')).toBe(true)

    const customFlips = (t: number): Partial<GameControlPose> => (
      t >= 1.9 && t < 3.1 ? { action: 0.85, mouseX: Math.floor((t - 1.9) / 0.2) % 2 === 0 ? 35 : -35 } : { action: 0.05 }
    )
    expect(runEmotionDetectors(fastRaw, {}, customFlips).some((c) => c.kind === 'panic' && c.source === 'action')).toBe(true)

    const happyAi = makeAi(6, (_i, t) => ({ vad: t < 0.8 || (t >= 2.0 && t < 3.05) ? 0.92 : 0, hap: 0.82 }))
    expect(runEmotionDetectors(fastRaw, { motionTrack: flipMotion, aiTrack: happyAi }).some((c) => c.kind === 'panic')).toBe(false)
  })

  it('detects cry from word+sad/crash/falling-tone and sustained AI sad speech, rejecting cheerful shouts', () => {
    const cue: AvatarWordCue = { start: 2.2, end: 2.55, kind: 'cry' }
    const sadWordRaw = makeRaw(6, (_i, t) => (t >= 2.2 && t < 2.55 ? { energy: 3.4, f0: 185, bands: voiceBands } : {}))
    const sadAi = makeAi(6, (_i, t) => ({ vad: t < 0.8 || (t >= 2.2 && t < 2.55) ? 0.9 : 0, sad: 0.55 }))
    expect(runEmotionDetectors(sadWordRaw, { aiTrack: sadAi, wordCues: [cue] }).some((c) => c.kind === 'cry' && c.source === 'word')).toBe(true)

    const crashMotion = makeMotion(6, 25, (_i, t) => (t >= 0.9 && t < 2.2 ? { dx: 2.6, action: 0.82, diff: 15 } : { action: 0.02 }))
    expect(runEmotionDetectors(sadWordRaw, { motionTrack: crashMotion, wordCues: [cue] }).some((c) => c.kind === 'cry')).toBe(true)

    const fallingRaw = makeRaw(6, (i, t) => (
      t >= 2.2 && t < 2.6 ? { energy: 2.1, f0: 162 - (i - 220) * 0.7, bands: voiceBands } : {}
    ))
    expect(runEmotionDetectors(fallingRaw, { wordCues: [cue] }).some((c) => c.kind === 'cry')).toBe(true)

    const cheerfulRipRaw = makeRaw(6, (i, t) => (
      t >= 2.2 && t < 2.55 ? { energy: 5.5, f0: 175 + (i - 220) * 1.6, bands: voiceBands } : {}
    ))
    const happyAi = makeAi(6, (_i, t) => ({ vad: t < 0.8 || (t >= 2.2 && t < 2.55) ? 0.9 : 0, hap: 0.72 }))
    expect(runEmotionDetectors(cheerfulRipRaw, { aiTrack: happyAi, wordCues: [cue] }).some((c) => c.kind === 'cry')).toBe(false)

    const sustainedSadRaw = makeRaw(6, (_i, t) => (t >= 2.0 && t < 3.15 ? { energy: 2.8, f0: 145, bands: voiceBands } : {}))
    const sustainedSadAi = makeAi(6, (_i, t) => ({
      vad: t < 0.8 || (t >= 2.0 && t < 3.15) ? 0.92 : 0, sad: t >= 2.0 && t < 3.15 ? 0.84 : 0
    }))
    expect(runEmotionDetectors(sustainedSadRaw, { aiTrack: sustainedSadAi }).some((c) => c.kind === 'cry' && c.source === 'ai-sad')).toBe(true)
  })

  it('detects deadpan from wordCues and DSP spike/cut awkward silences (+0.25 s), rejecting active follow-ups', () => {
    const wordRaw = makeRaw(6, (_i, t) => (t >= 2.0 && t < 2.4 ? { energy: 2.8, f0: 155, bands: voiceBands } : {}))
    const cue: AvatarWordCue = { start: 2.02, end: 2.36, kind: 'deadpan' }
    expect(runEmotionDetectors(wordRaw, { wordCues: [cue] }).some((c) => c.kind === 'deadpan' && c.source === 'word')).toBe(true)

    const laughingAi = makeAi(6, () => ({ vad: 0.9, hap: 0.78 }))
    expect(runEmotionDetectors(wordRaw, { aiTrack: laughingAi, wordCues: [cue] }).some((c) => c.kind === 'deadpan')).toBe(false)

    const spikeSilenceRaw = makeRaw(6, (_i, t) => (
      t >= 2.0 && t < 2.15 ? { energy: 16, f0: 190, bands: voiceBands } : t >= 2.15 ? { energy: 0.0005, f0: 0, bands: quietBands } : {}
    ))
    const spikeCue = runEmotionDetectors(spikeSilenceRaw).find((c) => c.kind === 'deadpan' && c.source === 'spike-silence')
    expect(spikeCue).toBeDefined()
    expect(spikeCue?.time ?? 0).toBeCloseTo(2.4, 1)

    const cutMotion = makeMotion(6, 25, (_i, t) => (
      Math.abs(t - 2.0) < 0.015 ? { cut: true, diff: 52, action: 0 } : { action: 0.02, diff: 1 }
    ))
    const cutRaw = makeRaw(6, (_i, t) => (t >= 1.95 ? { energy: 0.0005, f0: 0, bands: quietBands } : {}))
    const cutCue = runEmotionDetectors(cutRaw, { motionTrack: cutMotion }).find((c) => c.kind === 'deadpan' && c.source === 'cut-silence')
    expect(cutCue).toBeDefined()
    expect(cutCue?.time ?? 0).toBeCloseTo(2.29, 1)

    const busyAfterSpike = makeMotion(6, 25, (_i, t) => (t >= 2.1 ? { dx: 3, action: 0.85, diff: 16 } : {}))
    expect(runEmotionDetectors(spikeSilenceRaw, { motionTrack: busyAfterSpike }).some((c) => c.kind === 'deadpan')).toBe(false)
  })

  it('detects love, scheme, dizzy (flash & 3-reversal whip), and sleepy (>=12 s lull), rejecting mismatches', () => {
    const loveCue: AvatarWordCue = { start: 2.1, end: 2.5, kind: 'love' }
    const brightLoveRaw = makeRaw(6, (_i, t) => (t >= 2.05 && t < 2.55 ? { energy: 3.1, f0: 192, bands: voiceBands } : {}))
    expect(runEmotionDetectors(brightLoveRaw, { wordCues: [loveCue] }).some((c) => c.kind === 'love' && c.source === 'word')).toBe(true)
    const angryLoveAi = makeAi(6, () => ({ vad: 0.9, ang: 0.62 }))
    expect(runEmotionDetectors(brightLoveRaw, { aiTrack: angryLoveAi, wordCues: [loveCue] }).some((c) => c.kind === 'love')).toBe(false)

    const warmRaw = makeRaw(7, (_i, t) => (t >= 2.0 && t < 3.25 ? { energy: 2.4, f0: 175, bands: voiceBands } : {}))
    const warmAi = makeAi(7, (_i, t) => ({ vad: t < 0.8 || (t >= 2.0 && t < 3.25) ? 0.92 : 0, hap: t >= 2.0 && t < 3.25 ? 0.82 : 0 }))
    expect(runEmotionDetectors(warmRaw, { aiTrack: warmAi }).some((c) => c.kind === 'love' && c.source === 'ai-warm')).toBe(true)
    const loudAction = makeMotion(7, 25, (_i, t) => (t >= 1.9 && t < 3.4 ? { dx: 3, action: 0.82, diff: 16 } : {}))
    expect(runEmotionDetectors(warmRaw, { aiTrack: warmAi, motionTrack: loudAction }).some((c) => c.kind === 'love')).toBe(false)

    const schemeCue: AvatarWordCue = { start: 2.2, end: 2.6, kind: 'scheme' }
    const controlledRaw = makeRaw(6, (_i, t) => (t >= 2.15 && t < 2.65 ? { energy: 2.6, f0: 158, bands: voiceBands } : {}))
    expect(runEmotionDetectors(controlledRaw, { wordCues: [schemeCue] }).some((c) => c.kind === 'scheme')).toBe(true)
    const screamSchemeRaw = makeRaw(10, (_i, t) => (t >= 2.2 && t < 2.48 ? { energy: 9.5, f0: 250, bands: voiceBands } : {}))
    expect(runEmotionDetectors(screamSchemeRaw, { wordCues: [schemeCue] }).some((c) => c.kind === 'scheme')).toBe(false)

    const quiet6 = makeRaw(6, () => ({ energy: 0.0005, f0: 0, bands: quietBands }))
    const flashMotion = makeMotion(6, 25, (_i, t) => (Math.abs(t - 2.0) < 0.015 ? { diff: 92, cut: false } : {}))
    expect(runEmotionDetectors(quiet6, { motionTrack: flashMotion }).some((c) => c.kind === 'dizzy' && c.source === 'flash')).toBe(true)
    const flashPerf = performFromRawFrames(quiet6, controller(flashMotion, 1), undefined, { motionTrack: flashMotion })
    expect(flashPerf.reactions.some((r) => r.kind === 'dizzy' && r.source === 'flash')).toBe(true)

    const whipMotion = makeMotion(6, 25, (_i, t) => {
      if (t < 1.5 || t >= 2.3) return {}
      const seg = Math.floor((t - 1.5) / 0.16)
      return { dx: (seg % 2 === 0 ? 1 : -1) * 5.6, dy: 0.4, action: 0.9, diff: 18, confidence: 0.88 }
    })
    expect(runEmotionDetectors(quiet6, { motionTrack: whipMotion }).some((c) => c.kind === 'dizzy' && c.source === 'whip')).toBe(true)
    const slowAim = makeMotion(6, 25, (_i, t) => (
      t >= 1.5 && t < 2.4 ? { dx: (Math.floor((t - 1.5) / 0.16) % 2 === 0 ? 1 : -1) * 2.5, action: 0.9, confidence: 0.9 } : {}
    ))
    expect(runEmotionDetectors(quiet6, { motionTrack: slowAim }).some((c) => c.kind === 'dizzy')).toBe(false)

    const quiet14 = makeRaw(14, () => ({ energy: 0.0002, f0: 0, bands: quietBands }))
    const sleepyCues = runEmotionDetectors(quiet14)
    expect(sleepyCues.some((c) => c.kind === 'sleepy' && Math.abs(c.time - 9.5) < 0.05)).toBe(true)
    const sleepyPerf = performFromRawFrames(quiet14, () => ({}))
    expect(sleepyPerf.reactions.some((r) => r.kind === 'yawn')).toBe(true)
    expect(sleepyPerf.reactions.some((r) => r.kind === 'sleepy')).toBe(true)
    const quiet10 = makeRaw(10, () => ({ energy: 0.0002, f0: 0, bands: quietBands }))
    expect(runEmotionDetectors(quiet10).some((c) => c.kind === 'sleepy')).toBe(false)
  })
})

describe('expressive poses, viseme preservation, stage punch-in, and determinism', () => {
  it('preserves viseme/mouth channels across all 8 new reactions and produces distinct signature poses', () => {
    for (const kind of NEW_KINDS) {
      expect(isComedyKind(kind)).toBe(true)
      const dur = kind === 'sleepy' ? 2.6 : 1.65
      const cue: ScheduledReaction = { time: 1, peak: 1.25, end: 1 + dur, kind, source: 'test', featured: true, side: 1 }
      const base: Partial<AvatarPose> = {
        open: 0.58, round: 0.24, spread: 0.41, yaw: 14, pitch: -6, roll: 5, gazeX: 0.2, gazeY: -0.1, bounce: 0.5
      }
      const out = react({ ...base }, 1 + 0.42 * dur, cue)
      expect([out.open, out.round, out.spread, out.yawn], kind).toEqual([0.58, 0.24, 0.41, 0])
    }

    const sampleAt = (kind: ReactionKind, uFrac: number, init: Partial<AvatarPose> = {}): Partial<AvatarPose> => {
      const dur = kind === 'sleepy' ? 2.6 : 1.65
      const cue: ScheduledReaction = { time: 1, peak: 1.2, end: 1 + dur, kind, source: 't', featured: true, side: 1 }
      return react({ ...init }, 1 + uFrac * dur, cue)
    }

    const smug = sampleAt('smug', 0.35)
    expect((smug.blinkR ?? 0) - (smug.blinkL ?? 0)).toBeGreaterThan(0.3)
    expect(smug.pitch ?? 0).toBeLessThan(-3)
    expect(smug.gag).toBe('smugSparkle')

    const panic = sampleAt('panic', 0.17, { blinkL: 0.6, blinkR: 0.6 })
    expect(panic.pupil ?? 0).toBeGreaterThan(0.45)
    expect(panic.earL ?? 0).toBeLessThan(-0.7)
    expect(panic.blinkL ?? 1).toBeLessThan(0.2)
    expect(Math.hypot(panic.shakeX ?? 0, panic.shakeY ?? 0)).toBeGreaterThan(0)
    expect(panic.gag).toBe('doubleDrop')

    const panicCue: ScheduledReaction = { time: 2, peak: 2.16, end: 3.45, kind: 'panic', source: 'word', featured: true }
    expect(franticTypingTime(2.7, panicCue, true, 1)).toBeGreaterThan(2.8)
    expect(franticTypingTime(2.7, panicCue, false, 1)).toBe(2.7)

    const cry = sampleAt('cry', 0.4)
    expect(cry.pitch ?? 0).toBeGreaterThan(7)
    expect(cry.bounce ?? 0).toBeLessThan(-0.6)
    expect(cry.gag).toBe('tears')

    const deadpan = sampleAt('deadpan', 0.35, { yaw: 18, pitch: -9, roll: 7, gazeX: 0.3, gazeY: 0.2, bounce: 0.9 })
    const dpAxes = [deadpan.yaw, deadpan.pitch, deadpan.roll, deadpan.gazeX, deadpan.gazeY, deadpan.bounce]
    expect(dpAxes.map((v) => Math.abs(v ?? 1)).every((v) => v < 1e-3)).toBe(true)
    expect(deadpan.blinkL).toBeCloseTo(0.44, 2)
    expect(deadpan.gag).toBe('dots')

    const love = sampleAt('love', 0.45)
    expect(love.pupil ?? 0).toBeGreaterThan(0.5)
    expect(love.hypeRim ?? 0).toBeGreaterThan(0.45)
    expect(love.gag).toBe('hearts')

    const scheme = sampleAt('scheme', 0.4)
    expect(scheme.brow ?? 0).toBeLessThan(-0.45)
    expect(scheme.crane ?? 0).toBeGreaterThan(0.75)
    expect((scheme.rageRim ?? 0) > 0.2 && (scheme.hypeRim ?? 0) > 0.15).toBe(true)
    expect(scheme.gag).toBe('smugSparkle')

    const dizzyA = sampleAt('dizzy', 0.25), dizzyB = sampleAt('dizzy', 0.48)
    expect(Math.sign(dizzyA.roll ?? 0)).not.toBe(Math.sign(dizzyB.roll ?? 0))
    expect(dizzyA.gag).toBe('orbitStars')

    const sleepyDroop = sampleAt('sleepy', 0.65), sleepyJolt = sampleAt('sleepy', 0.8)
    expect(sleepyDroop.blinkL ?? 0).toBeGreaterThan(0.75)
    expect(sleepyJolt.blinkL ?? 1).toBeLessThan(0.25)
    expect(sleepyDroop.breath ?? 0).toBeGreaterThan(0.8)
    expect(sleepyDroop.gag).toBe('zzz')
  })

  it('applies panic (1.10x) & smug (1.08x) stage punch-in, priority ordering, and seek determinism', () => {
    expect(reactionPunchZoom('panic', 0.1)).toBeCloseTo(0.1, 4)
    expect(reactionPunchZoom('smug', 0.1)).toBeCloseTo(0.08, 4)
    expect(FEATURED_PRIORITY.indexOf('panic')).toBeLessThan(FEATURED_PRIORITY.indexOf('startle'))
    expect(FEATURED_PRIORITY.indexOf('dizzy')).toBeLessThan(FEATURED_PRIORITY.indexOf('cheer'))
    expect(FEATURED_PRIORITY.indexOf('cry')).toBeLessThan(FEATURED_PRIORITY.indexOf('smug'))
    expect(FEATURED_PRIORITY.at(-1)).toBe('sleepy')
    expect(scheduleReactions({ lulls: [], cues: [] }, [], [], [], {
      comedyCues: [
        { time: 4.0, kind: 'sleepy', source: 'lull', featured: true },
        { time: 4.2, kind: 'scheme', source: 'word', featured: true },
        { time: 4.3, kind: 'smug', source: 'word', featured: true }
      ]
    }).map((r) => r.kind)).toEqual(['smug'])

    const raw = makeRaw(8, (_i, t) => (t >= 2.0 && t < 2.5 ? { energy: 4.4, f0: 200, bands: voiceBands } : {}))
    const cues: AvatarWordCue[] = [{ start: 2.05, end: 2.4, kind: 'panic' }]
    const perf = performFromRawFrames(raw, () => ({ mouseX: -12, action: 0.6 }), undefined, {
      wordCues: cues, presence: 'dynamic', hasDesk: true, pawReactivity: 1
    })
    expect(perf.reactions.some((r) => r.kind === 'panic')).toBe(true)
    const plan = buildStagePresence(perf.frames, () => ({ action: 0.6 }), perf.reactions)
    expect(sampleStagePresence(plan, 2.15, 'dynamic').stageZoom).toBeCloseTo(0.1, 2)

    const sampleTimes = Array.from({ length: 40 }, (_, i) => i * 0.2)
    expect([...sampleTimes].reverse().map((t) => perf.pose(t)).reverse()).toEqual(sampleTimes.map((t) => perf.pose(t)))
  })
})

describe('7 new procedural 3D gag meshes, triangle budgets, clearance, and bounds', sculptSuite, () => {
  it('keeps all 7 new gags within (0, 1200] triangles at detail=1, m.opaque-only, and zero-delta neutral', () => {
    const m = new Mesh(), mGag = new Mesh()
    m.detail = mGag.detail = 1
    sculpt(m, cat, { desk: 'none', hat: 'witch', glasses: 'star', time: 2 })
    for (const gag of NEW_GAGS) {
      expect(isExtendedGag(gag)).toBe(true)
      sculpt(mGag, cat, { desk: 'none', hat: 'witch', glasses: 'star', time: 2, gag, gagU: 0.35, gagSize: 1, gagSide: -1 })
      const addedTris = (mGag.count - m.count) / 3
      expect(addedTris, gag).toBeGreaterThan(0)
      expect(addedTris, gag).toBeLessThanOrEqual(MAX_GAG_TRIANGLES)
      expect(mGag.opaque - m.opaque, gag).toBe(mGag.count - m.count)
      expect(mGag.count - mGag.opaque, gag).toBe(m.count - m.opaque)
    }

    const d1 = new Mesh(), d3 = new Mesh()
    d1.detail = d3.detail = 0.5
    sculpt(d1, cat, { desk: 'none', gag: 'dots', gagU: 0.08, gagSize: 1, gagSide: 1 })
    sculpt(d3, cat, { desk: 'none', gag: 'dots', gagU: 0.42, gagSize: 1, gagSide: 1 })
    expect(d3.count).toBeGreaterThan(d1.count)

    const baseNeutral = new Mesh(), zeroGagNeutral = new Mesh()
    baseNeutral.detail = zeroGagNeutral.detail = 0.3
    sculpt(baseNeutral, cat, { desk: 'gaming', hat: 'crown', time: 1.5 })
    sculpt(zeroGagNeutral, cat, { desk: 'gaming', hat: 'crown', time: 1.5, gag: 0, gagSize: 0 })
    expect(zeroGagNeutral.vertices.subarray(0, zeroGagNeutral.n * 16)).toEqual(baseNeutral.vertices.subarray(0, baseNeutral.n * 16))
  })

  it('keeps tears clear of eyes/nose, prefers viewer-left with pets, omits when blocked, and stays in bounds across outfits & yaws', () => {
    const base = new Mesh(), tearsMesh = new Mesh()
    base.detail = tearsMesh.detail = 0.3
    sculpt(base, cat, { desk: 'none' })
    sculpt(tearsMesh, cat, { desk: 'none', gag: 'tears', gagU: 0.35, gagSize: 1, gagSide: 1 })
    for (let i = base.n; i < tearsMesh.n; i += 1) {
      const vx = tearsMesh.vertices[i * 16] ?? 512
      const vy = tearsMesh.vertices[i * 16 + 1] ?? 392
      expect(Math.abs(vx - 512)).toBeGreaterThan(95)
      expect(vy).toBeGreaterThan(380)
    }

    const petBase = new Mesh(), petHearts = new Mesh()
    petBase.detail = petHearts.detail = 0.25
    sculpt(petBase, cat, { desk: 'none', pet: 'alley-paper-plane' })
    sculpt(petHearts, cat, { desk: 'none', pet: 'alley-paper-plane', gag: 'hearts', gagU: 0.35, gagSize: 1, gagSide: 1 })
    let sumX = 0
    for (let i = petBase.n; i < petHearts.n; i += 1) sumX += petHearts.vertices[i * 16] ?? 0
    expect(sumX / Math.max(1, petHearts.n - petBase.n)).toBeLessThan(512)

    const combos: readonly Partial<AvatarPose>[] = [
      { hat: 'witch', glasses: 'star', neckwear: 'none', desk: 'gaming' },
      { hat: 'angel-halo', glasses: 'none', neckwear: 'angel-wings', desk: 'none' },
      { hat: 'demon-horns', glasses: 'cyber-hud', neckwear: 'demon-wings', desk: 'gaming', pet: 'alley-paper-plane' }
    ]
    const m = new Mesh()
    for (const combo of combos) {
      const { xPad, topPad } = avatarCanvasExpansion(combo.neckwear ?? 'none')
      const [left, right, top, bottom] = [-1024 * xPad, 1024 * (1 + xPad), -1024 * topPad, 1024]
      for (const yaw of [-85, 0, 85]) {
        for (const gag of NEW_GAGS) {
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
    for (const gag of ['smugSparkle', 'doubleDrop', 'dots', 'hearts', 'zzz'] as const) {
      expect(emitProceduralGag(
        m, { ...defaultAvatarSettings, neckwear: 'none', gag, gagU: 0.35, gagSize: 1, gagSide: -1 } as unknown as AvatarPose,
        (p) => [512 + p[0], p[1], p[2]], { headRanges: [[0, m.n]] }
      ), gag).toBe(false)
    }
  })
})
