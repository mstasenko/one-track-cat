// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { avatarCanvasExpansion, avatarLightings, avatarThumbnailPresets, defaultAvatarSettings } from '@shared/avatar-types'
import type { AvatarAiSpeechTrack, AvatarMotionFrame, AvatarSpeechRawFrame } from '@shared/types'
import { sculpt } from './character'
import { cameraShake, franticTypingTime, impactStretch, rimPulse, roamMotionGuard, scaleComedyChannels } from './comedy-pose'
import { collectComedyCues, isReliableVoiced } from './comedy-signals'
import { getStaticDeskSnapshot } from './desk'
import { react, type ReactionCue, type ScheduledReaction } from './direction'
import { emitProceduralGag, MAX_GAG_TRIANGLES } from './gags'
import { controller, type MotionTrackInput } from './gaming'
import { lightCue } from './illumination'
import { Mesh } from './mesh'
import { collectReactionEvidence, FEATURED_PRIORITY, scheduleReactions } from './reactions'
import { analyzeRawSpeechFrames, applyAvatarSettings, performFromRawFrames } from './speech'
import { detectEvents } from './speech-events'
import { buildStagePresence, reactionPunchZoom, sampleStagePresence } from './stage-presence'
import { applyStretchPoint, sceneProjectedBounds } from './stage-view'
import { renderAvatarThumbnailPng, THUMBNAIL_MARGIN, THUMBNAIL_SIZE, thumbnailPose } from './thumbnail'
import type { AvatarGag, AvatarPose } from './types'
import { createAvatarRenderer } from './webgl'
import { flatCat } from '../../../../tests/avatar-cats'
import { sculptSuite } from '../../../../tests/sculpt-suite'

const cat = flatCat([196, 178, 152], 160)
const voiceBands: [number, number, number, number, number, number] = [0.16, 0.22, 0.26, 0.16, 0.12, 0.08]
const quietBands: [number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0]

function makeRawFrames(seconds: number, build?: (i: number, t: number) => Partial<AvatarSpeechRawFrame>): AvatarSpeechRawFrame[] {
  return Array.from({ length: Math.round(seconds * 100) }, (_, i) => {
    const t = i / 100
    const base: AvatarSpeechRawFrame = {
      time: t, energy: t < 1.2 ? 3.5 : 0.001, f0: t < 1.2 ? 165 : 0, bands: t < 1.2 ? voiceBands : quietBands
    }
    return build ? { ...base, ...build(i, t) } : base
  })
}

function makeAiTrack(
  seconds: number,
  patch?: (i: number, t: number) => Partial<Record<'vad' | 'hap' | 'ang' | 'sad' | 'mainVoice', number>>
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
    open: vad.map((v) => v * 0.5), spread: z(), round: z(), hap, ang, sad, swearSpans: []
  }
}

function makeMotionFrames(seconds: number, fps: number, fn: (i: number, t: number) => Partial<AvatarMotionFrame>): MotionTrackInput {
  return {
    fps, width: 96,
    frames: Array.from({ length: Math.round(seconds * fps) }, (_, i) => ({
      dx: 0, dy: 0, localX: 0, localY: 0, diff: 2, action: 0.05, confidence: 0.92, cut: false, ...fn(i, i / fps)
    }))
  }
}

function runDetectors(raw: readonly AvatarSpeechRawFrame[], motionTrack?: MotionTrackInput, aiTrack?: AvatarAiSpeechTrack): ReactionCue[] {
  const analysis = analyzeRawSpeechFrames(raw)
  const detected = detectEvents(analysis.frames, analysis.median, analysis.high)
  const ctrl = motionTrack ? controller(motionTrack, 1) : () => ({})
  const evidence = collectReactionEvidence(analysis.frames, ctrl, analysis.frames.length / 100)
  return collectComedyCues(analysis, detected, evidence, ctrl, { aiTrack, motionTrack })
}

function makeMockGl() {
  const fn = vi.fn
  return {
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4, ARRAY_BUFFER: 5, ELEMENT_ARRAY_BUFFER: 6,
    TEXTURE_2D: 7, RGBA: 8, UNSIGNED_BYTE: 9, FLOAT: 10, DEPTH_TEST: 11, SRC_ALPHA: 12, ONE_MINUS_SRC_ALPHA: 13, ONE: 14,
    ZERO: 0, CONSTANT_ALPHA: 32771, COLOR_BUFFER_BIT: 15, DEPTH_BUFFER_BIT: 16, BLEND: 17, TRIANGLE_STRIP: 18,
    TRIANGLES: 19, UNSIGNED_INT: 20, STREAM_DRAW: 21, STATIC_DRAW: 24, TEXTURE0: 22,
    createProgram: fn(() => ({})), createShader: fn(() => ({})), shaderSource: fn(), compileShader: fn(),
    getShaderParameter: fn(() => true), getShaderInfoLog: fn(() => ''), attachShader: fn(), deleteShader: fn(),
    linkProgram: fn(), getProgramParameter: fn(() => true), getProgramInfoLog: fn(() => ''),
    getUniformLocation: fn((_p: unknown, name: string) => ({ name })), createVertexArray: fn(() => ({})),
    bindVertexArray: fn(), createBuffer: fn(() => ({})), bindBuffer: fn(), bufferData: fn(), createTexture: fn(() => ({})),
    bindTexture: fn(), activeTexture: fn(), enableVertexAttribArray: fn(), vertexAttribPointer: fn(), texImage2D: fn(),
    generateMipmap: fn(), enable: fn(), disable: fn(), blendColor: fn(), blendFuncSeparate: fn(), viewport: fn(),
    clear: fn(), useProgram: fn(), uniform4fv: fn(), uniform1i: fn(), depthMask: fn(), drawArrays: fn(),
    drawArraysInstanced: fn(), drawElements: fn(), drawElementsInstanced: fn(), isContextLost: fn(() => false),
    getExtension: fn(() => ({ loseContext: fn() })), deleteTexture: fn(), deleteBuffer: fn(),
    deleteVertexArray: fn(), deleteProgram: fn()
  }
}

describe('neutral equivalence and static-desk parity', sculptSuite, () => {
  it('produces bit-identical Mesh buffers when comedy/stage fields are omitted vs zero', () => {
    const basePose: Partial<AvatarPose> = {
      hat: 'witch', glasses: 'star', neckwear: 'bowtie', pet: 'alley-paper-plane',
      desk: 'gaming', yaw: 18, pitch: -4, roll: 5, open: 0.35, hype: 0.25, time: 2.5
    }
    const mA = new Mesh(), mB = new Mesh()
    mA.detail = mB.detail = 0.35
    sculpt(mA, cat, basePose)
    sculpt(mB, cat, {
      ...basePose, gag: 0, gagU: 0, gagSize: 0, gagSide: 0, stretch: 0, shakeX: 0, shakeY: 0,
      stageZoom: 0, stageFade: 0, rageRim: 0, hypeRim: 0, thumbnailFrame: false, disableBackdrop: false
    })
    expect([mB.n, mB.count, mB.fur, mB.opaque]).toEqual([mA.n, mA.count, mA.fur, mA.opaque])
    expect(mB.vertices.subarray(0, mB.n * 16)).toEqual(mA.vertices.subarray(0, mA.n * 16))
    expect(mB.indices.subarray(0, mB.count)).toEqual(mA.indices.subarray(0, mA.count))
    expect([mB.frame, mB.lights, mB.occluders]).toEqual([mA.frame, mA.lights, mA.occluders])
  })

  it('matches framing and gag insertion between full sculpt and skipStaticDesk worker mode', () => {
    const fxPose: Partial<AvatarPose> = {
      desk: 'gaming', hat: 'crown', gag: 'bang', gagU: 0.32, gagSize: 1, gagSide: -1,
      stretch: 0.08, shakeX: 3.5, shakeY: -2, stageZoom: 0.12, time: 1.2
    }
    const full = new Mesh(), split = new Mesh()
    full.detail = split.detail = 0.3
    split.skipStaticDesk = true
    sculpt(full, cat, fxPose)
    sculpt(split, cat, fxPose)
    const snap = getStaticDeskSnapshot()
    expect([full.count - split.count, full.opaque - split.opaque]).toEqual([snap.count, snap.count])
    expect(split.frame).toEqual(full.frame)
  })
})

describe('automatic comedy reaction detectors', () => {
  it('detects DSP and AI rage while rejecting happy shouts, hiss noise, and suppressed speakers', () => {
    const dspRage = makeRawFrames(10, (_i, t) => (t >= 3 && t < 3.4 ? { energy: 16, f0: 255, bands: voiceBands } : {}))
    expect(runDetectors(dspRage).some((c) => c.kind === 'rage' && c.source === 'dsp')).toBe(true)
    const hissed = makeRawFrames(10, (_i, t) => (t >= 3 && t < 3.4 ? { energy: 16, f0: 255, bands: [0.05, 0.05, 0.1, 0.1, 0.1, 0.6] } : {}))
    expect(runDetectors(hissed).some((c) => c.kind === 'rage')).toBe(false)
    const aiAngRaw = makeRawFrames(8, (_i, t) => (t >= 2.5 && t < 2.9 ? { energy: 14, f0: 175, bands: voiceBands } : {}))
    const aiAng = makeAiTrack(8, (_i, t) => ({ vad: t < 1.2 || (t >= 2.5 && t < 2.9) ? 0.92 : 0, ang: t >= 2.5 && t < 2.9 ? 0.82 : 0 }))
    expect(runDetectors(aiAngRaw, undefined, aiAng).some((c) => c.kind === 'rage' && c.source === 'ai')).toBe(true)
    const happyShout = makeAiTrack(10, (_i, t) => ({ vad: t < 1.2 || (t >= 3 && t < 3.4) ? 0.92 : 0, hap: t >= 3 && t < 3.4 ? 0.85 : 0, ang: 0.2 }))
    expect(runDetectors(dspRage, undefined, happyShout).some((c) => c.kind === 'rage')).toBe(false)
    const suppressed = makeAiTrack(10, (_i, t) => ({ vad: 0.95, ang: 0.9, mainVoice: t >= 2.8 ? 0.2 : 1 }))
    expect(runDetectors(dspRage, undefined, suppressed).some((c) => c.kind === 'rage')).toBe(false)
    const analysis = analyzeRawSpeechFrames(dspRage)
    detectEvents(analysis.frames, analysis.median, analysis.high)
    expect(Boolean(analysis.frames[310] && isReliableVoiced(analysis.frames[310]))).toBe(true)
  })

  it('detects sweaty clutch at 25 Hz and 8.33 Hz, warps typing in performFromRawFrames, and rejects steady pans', () => {
    const raw = makeRawFrames(6, () => ({ energy: 0.001, f0: 0, bands: quietBands }))
    const steadyPan = makeMotionFrames(5, 25, (_i, t) => (t >= 0.5 && t < 3.5 ? { dx: 3.2, dy: 0.4, action: 0.92, diff: 16 } : {}))
    expect(runDetectors(raw, steadyPan).some((c) => c.kind === 'sweat')).toBe(false)
    for (const [fps, stride] of [[25, 1], [25 / 3, 3]] as const) {
      const clutch = makeMotionFrames(5, fps, (_i, t) => {
        if (t < 0.4 || t >= 3.6) return {}
        const dir = Math.floor((t - 0.4) / 0.24) % 2 === 0 ? 1 : -1
        return { dx: dir * 3.4 * stride, dy: 0.3 * stride, action: 0.95, diff: 18, confidence: 0.94 }
      })
      expect(runDetectors(raw, clutch).some((c) => c.kind === 'sweat' && c.source === 'reversals'), `fps=${fps}`).toBe(true)
      if (fps === 25) {
        const ctrl = controller(clutch, 1)
        const perf = performFromRawFrames(raw, ctrl, undefined, { motionTrack: clutch, pawReactivity: 1, hasDesk: true })
        const sw = perf.reactions.find((r) => r.kind === 'sweat')
        expect(sw).toBeDefined()
        if (sw) expect(perf.pose(sw.time + 0.5).gag).toBe('drop')
      }
    }
    const clickClutch = makeMotionFrames(5, 25, (i, t) => (t >= 0.4 && t < 2.8 ? { dx: 2.2, dy: 0.5, action: i % 5 === 0 ? 0.96 : 0.72, diff: 16 } : {}))
    expect(runDetectors(raw, clickClutch).some((c) => c.kind === 'sweat')).toBe(true)
    const cutClutch = makeMotionFrames(5, 25, (_i, t) => (
      t >= 0.4 && t < 2.2 ? { dx: (Math.floor((t - 0.4) / 0.24) % 2 ? -1 : 1) * 3.4, action: 0.95, diff: 18, cut: Math.abs(t - 1.2) < 0.05 } : {}
    ))
    expect(runDetectors(raw, cutClutch).some((c) => c.kind === 'sweat')).toBe(false)
  })

  it('detects cheer, rhythmic laugh, defeat, sneak, and promoted startle & pitch/focus question cues', () => {
    const cheerRaw = makeRawFrames(6, (_i, t) => (t >= 2.2 && t < 2.55 ? { energy: 9.5, f0: 275, bands: voiceBands } : {}))
    expect(runDetectors(cheerRaw).some((c) => c.kind === 'cheer')).toBe(true)

    const laughRaw = makeRawFrames(6, (_i, t) => {
      for (const onset of [2.0, 2.2, 2.4, 2.6]) if (t >= onset && t < onset + 0.09) return { energy: 6.5, f0: 245, bands: voiceBands }
      return t >= 1.95 && t < 2.8 ? { energy: 0.02, f0: 0, bands: quietBands } : {}
    })
    const aiHappy = makeAiTrack(6, (_i, t) => ({ vad: t < 1.2 || (t >= 2.0 && t < 2.75) ? 0.9 : 0, hap: t >= 2.0 && t < 2.75 ? 0.78 : 0 }))
    const laughCues = runDetectors(laughRaw, undefined, aiHappy)
    expect(laughCues.some((c) => c.kind === 'laugh' && c.source.startsWith('laugh'))).toBe(true)
    const irregularRaw = makeRawFrames(6, (_i, t) => {
      for (const onset of [2.0, 2.15, 2.46, 2.61]) if (t >= onset && t < onset + 0.08) return { energy: 6.5, f0: 245, bands: voiceBands }
      return t >= 1.95 && t < 2.8 ? { energy: 0.02, f0: 0, bands: quietBands } : {}
    })
    expect(runDetectors(irregularRaw, undefined, aiHappy).some((c) => c.kind === 'laugh')).toBe(false)

    const crashRaw = makeRawFrames(6, (_i, t) => (
      t >= 1.0 && t < 2.2 ? { energy: 6, f0: 195, bands: voiceBands } : { energy: 0.001, f0: 0, bands: quietBands }
    ))
    const crashMotion = makeMotionFrames(6, 25, (_i, t) => (t >= 0.8 && t < 2.2 ? { dx: 3, dy: 0.8, action: 0.92, diff: 16 } : { action: 0.02, diff: 1 }))
    expect(runDetectors(crashRaw, crashMotion).some((c) => c.kind === 'defeat' && c.source === 'crash')).toBe(true)

    const sadRaw = makeRawFrames(5, (_i, t) => (t >= 1.5 && t < 2.15 ? { energy: 4, f0: 145, bands: voiceBands } : { energy: 0.001, f0: 0, bands: quietBands }))
    const sadAi = makeAiTrack(5, (_i, t) => ({ vad: t >= 1.5 && t < 2.15 ? 0.9 : 0, sad: t >= 1.5 && t < 2.15 ? 0.82 : 0 }))
    expect(runDetectors(sadRaw, undefined, sadAi).some((c) => c.kind === 'defeat' && c.source === 'sad')).toBe(true)

    const sneakRaw = makeRawFrames(8, (_i, t) => (
      t >= 0.5 && t < 4.5 ? { energy: 6, f0: 170, bands: voiceBands }
        : t >= 4.8 && t < 6.2 ? { energy: 1.85, f0: 158, bands: voiceBands }
          : { energy: 0.001, f0: 0, bands: quietBands }
    ))
    expect(runDetectors(sneakRaw).some((c) => c.kind === 'sneak')).toBe(true)

    const sqRaw = makeRawFrames(8, (i, t) => (
      t >= 1.5 && t < 1.66 ? { energy: 34, f0: 230, bands: voiceBands }
        : t >= 3.2 && t < 3.65 ? { energy: 4.5, f0: 145 + (i - 320) * 1.35, bands: voiceBands }
          : { energy: 0.001, f0: 0, bands: quietBands }
    ))
    const focusMotion = makeMotionFrames(8, 25, (_i, t) => (
      t >= 5.2 && t < 5.75 ? { localX: 0.55, action: 0.65, diff: 12 } : { action: 0.02, diff: 1 }
    ))
    const promoted = runDetectors(sqRaw, focusMotion)
    expect(promoted.some((c) => c.kind === 'startle' && c.featured)).toBe(true)
    expect(promoted.some((c) => c.kind === 'question' && c.source === 'pitch' && c.featured)).toBe(true)
    expect(promoted.some((c) => c.kind === 'question' && c.source === 'focus' && c.featured)).toBe(true)
  })
})

describe('arbitration, pacing, envelopes, and seek determinism', () => {
  it('enforces priority order, happy-over-DSP-rage override, 4.5 s spacing, <=6/min cap, and swear exclusion', () => {
    expect(FEATURED_PRIORITY).toEqual([
      'sixSeven', 'cinema', 'skull', 'sus', 'cook', 'aura',
      'rage', 'panic', 'mindblown', 'startle', 'dizzy', 'cheer', 'laugh',
      'cry', 'smug', 'love', 'sarcasm', 'deadpan', 'disgust', 'salty',
      'scheme', 'nervous', 'thinking', 'defeat', 'sweat', 'question',
      'vibing', 'sneak', 'sleepy'
    ])
    const evidence = { lulls: [], cues: [] }
    expect(scheduleReactions(evidence, [], [], [], {
      comedyCues: [
        { time: 5.0, kind: 'sweat', source: 'clicks', featured: true },
        { time: 5.2, kind: 'cheer', source: 'cheer', featured: true },
        { time: 5.4, kind: 'rage', source: 'ai', featured: true }
      ]
    }).map((r) => r.kind)).toEqual(['rage'])

    expect(scheduleReactions(evidence, [], [], [], {
      comedyCues: [
        { time: 5.0, kind: 'rage', source: 'dsp', featured: true },
        { time: 5.3, kind: 'cheer', source: 'cheer-happy', featured: true }
      ]
    }).map((r) => r.kind)).toEqual(['cheer'])

    const denseCues: ReactionCue[] = [
      { time: 2, kind: 'startle', source: 'flash', featured: true },
      { time: 4, kind: 'cheer', source: 'cheer', featured: true },
      { time: 9, kind: 'cheer', source: 'cheer', featured: true },
      { time: 16, kind: 'sweat', source: 'clicks', featured: true },
      { time: 24, kind: 'defeat', source: 'crash', featured: true },
      { time: 33, kind: 'sneak', source: 'whisper', featured: true },
      { time: 42, kind: 'smug', source: 'word', featured: true },
      { time: 50, kind: 'cook', source: 'word', featured: true },
      { time: 65, kind: 'sneak', source: 'whisper', featured: true },
      { time: 75, kind: 'rage', source: 'ai', featured: true }
    ]
    const paced = scheduleReactions(evidence, [{ start: 74.8, end: 75.2 }], [], [], { comedyCues: denseCues })
    expect(paced.filter((r) => r.featured).map((r) => r.time)).toEqual([2, 9, 16, 24, 33, 42, 65])
  })

  it('preserves speech visemes across all comedy reactions, scales sliders, and samples deterministically', () => {
    for (const kind of ['rage', 'sweat', 'startle', 'question', 'cheer', 'laugh', 'defeat', 'sneak'] as const) {
      const cue: ScheduledReaction = { time: 1, peak: 1.2, end: kind === 'defeat' ? 3.2 : 2.3, kind, source: 'test', featured: true, side: -1 }
      const out = react({ open: 0.62, round: 0.21, spread: 0.44 }, kind === 'defeat' ? 2.45 : 1.35, cue)
      expect([out.open, out.round, out.spread], kind).toEqual([0.62, 0.21, 0.44])
      if (kind === 'laugh') expect(out.blinkL ?? 0).toBeGreaterThan(0.3)
      if (kind === 'defeat') expect(out.blinkL ?? 0).toBeGreaterThan(0.85)
    }
    expect(impactStretch(0.065)).toBeCloseTo(-0.075, 4)
    expect(impactStretch(0.145)).toBeCloseTo(0.105, 4)
    expect(cameraShake(0.08, 1)[0]).not.toBe(0)
    expect(rimPulse(0.08, true)).toBeGreaterThan(0.8)
    expect(rimPulse(0.42, true)).toBeGreaterThan(0.2)
    expect(roamMotionGuard(105, { start: 100, duration: 10 })).toBe(0)
    const sweatCue: ScheduledReaction = { time: 2, peak: 2.3, end: 3.8, kind: 'sweat', source: 'clicks', featured: true }
    expect(franticTypingTime(2.9, sweatCue, true, 1)).toBeGreaterThan(2.99)
    expect(franticTypingTime(2.9, sweatCue, false, 1)).toBe(2.9)

    const scaled = scaleComedyChannels(
      { gag: 'vein', gagU: 0.3, gagSize: 1, stretch: 0.1, shakeX: 4, stageZoom: 0.12, stageFade: 0.2, rageRim: 0.9 },
      { ...defaultAvatarSettings, expressionStrength: 1.4, headMotion: 1.5, presence: 'auto-duck' }, 1
    )
    expect([scaled.gagSize, scaled.stretch, scaled.rageRim]).toEqual([1.15, 0.12, 1])
    const applied = applyAvatarSettings(
      { gag: 'bang', gagU: 0.3, gagSize: 1, stageZoom: 0.1, stageFade: 0.2 },
      { ...defaultAvatarSettings, expressionStrength: 0.5, headMotion: 0.5, presence: 'steady' }, 1
    )
    expect([applied.gagSize, applied.stageZoom, applied.stageFade]).toEqual([0.5, 0, 0])
    const legacy = applyAvatarSettings(
      { stageZoom: 0.1, stageFade: 0.2 }, { ...defaultAvatarSettings, presence: undefined }, 1
    )
    expect([legacy.stageZoom, legacy.stageFade]).toEqual([0, 0])

    const raw = makeRawFrames(12, (_i, t) => (t >= 3 && t < 3.45 ? { energy: 17, f0: 260, bands: voiceBands } : {}))
    const perf = performFromRawFrames(raw, () => ({ mouseX: 10 }), undefined, { presence: 'auto-duck' })
    const times = Array.from({ length: 60 }, (_, i) => i * 0.2)
    expect([...times].reverse().map((t) => perf.pose(t)).reverse()).toEqual(times.map((t) => perf.pose(t)))
  })
})

describe('procedural 3D gags, clearance, budgets, and bounds', sculptSuite, () => {
  const gags: readonly Exclude<AvatarGag, 0>[] = ['drop', 'bang', 'question', 'vein', 'stars']

  it('keeps every gag <= 1200 triangles at full detail and inserts only into m.opaque', () => {
    const m = new Mesh(), mGag = new Mesh()
    m.detail = mGag.detail = 1
    for (const gag of gags) {
      sculpt(m, cat, { desk: 'none', hat: 'witch', glasses: 'star', time: 2 })
      sculpt(mGag, cat, { desk: 'none', hat: 'witch', glasses: 'star', time: 2, gag, gagU: 0.35, gagSize: 1, gagSide: -1 })
      const addedTris = (mGag.count - m.count) / 3
      expect(addedTris, gag).toBeGreaterThan(0)
      expect(addedTris, gag).toBeLessThanOrEqual(MAX_GAG_TRIANGLES)
      expect(mGag.opaque - m.opaque, gag).toBe(mGag.count - m.count)
      expect(mGag.count - mGag.opaque, gag).toBe(m.count - m.opaque)
    }
  })

  it('prefers viewer-left with an attached pet, clears wide hats/wings across yaws, and omits when blocked', () => {
    const m = new Mesh(), withPet = new Mesh()
    m.detail = withPet.detail = 0.25
    sculpt(m, cat, { desk: 'none', pet: 'alley-paper-plane' })
    sculpt(withPet, cat, { desk: 'none', pet: 'alley-paper-plane', gag: 'bang', gagU: 0.35, gagSize: 1, gagSide: 1 })
    let meanGagX = 0
    for (let i = m.n; i < withPet.n; i += 1) meanGagX += withPet.vertices[i * 16] ?? 0
    expect(meanGagX / Math.max(1, withPet.n - m.n)).toBeLessThan(512)

    const combos: readonly Partial<AvatarPose>[] = [
      { hat: 'witch', glasses: 'star', neckwear: 'none', desk: 'gaming' },
      { hat: 'angel-halo', glasses: 'none', neckwear: 'angel-wings', desk: 'none' },
      { hat: 'demon-horns', glasses: 'cyber-hud', neckwear: 'demon-wings', desk: 'gaming' }
    ]
    for (const combo of combos) {
      const { xPad, topPad } = avatarCanvasExpansion(combo.neckwear ?? 'none')
      const [left, right, top, bottom] = [-1024 * xPad, 1024 * (1 + xPad), -1024 * topPad, 1024]
      for (const yaw of [-85, 0, 85]) {
        for (const gag of gags) {
          m.detail = 0.22
          sculpt(m, cat, { ...combo, yaw, gag, gagU: 0.35, gagSize: 1, gagSide: -1, stageZoom: 0.14, stretch: 0.08 })
          const b = sceneProjectedBounds(m, { ...combo, stretch: 0.08 } as AvatarPose)
          const cx = m.frame[16] ?? 512, cy = m.frame[17] ?? 512, z = m.frame[18] ?? 1
          expect(512 + (b.minX - cx) * z).toBeGreaterThanOrEqual(left)
          expect(512 + (b.maxX - cx) * z).toBeLessThanOrEqual(right)
          expect(512 + (b.minY - cy) * z).toBeGreaterThanOrEqual(top)
          expect(512 + (b.maxY - cy) * z).toBeLessThanOrEqual(bottom)
        }
      }
    }
    m.clear()
    for (let y = 0; y <= 500; y += 20) m.point([-40, y, 200], [0, 0], [1, 1, 1, 1])
    expect(emitProceduralGag(
      m, { ...defaultAvatarSettings, neckwear: 'none', gag: 'bang', gagU: 0.35, gagSize: 1, gagSide: -1 } as unknown as AvatarPose,
      (p) => [512 + p[0], p[1], p[2]], { headRanges: [[0, m.n]] }
    )).toBe(false)
  })
})

describe('stage presence, lighting, WebGL attenuation, and 1024x1024 thumbnails', sculptSuite, () => {
  it('computes calm intro, punch curves, bridged silence auto-duck, and safe canvas zoom clamping', () => {
    const raw = makeRawFrames(10, (_i, t) => (
      (t >= 0 && t < 0.6) || (t >= 0.72 && t < 1.8) ? { energy: 4.5, f0: 175, bands: voiceBands } : { energy: 0.0005, f0: 0, bands: quietBands }
    ))
    const analysis = analyzeRawSpeechFrames(raw)
    detectEvents(analysis.frames, analysis.median, analysis.high)
    const plan = buildStagePresence(analysis.frames, () => ({ action: 0.05 }), [
      { time: 6.0, peak: 6.1, end: 6.79, kind: 'startle', source: 'flash', featured: true }
    ])
    expect(plan.calmTalkingIntro).toBe(true)
    expect(sampleStagePresence(plan, 1.0, 'steady')).toEqual({ stageZoom: 0, stageFade: 0 })
    expect(sampleStagePresence(plan, 1.0, 'dynamic').stageZoom).toBeCloseTo(0.055, 3)
    const ducked = sampleStagePresence(plan, 5.4, 'auto-duck')
    expect(ducked.stageZoom).toBeCloseTo(-0.14, 3)
    expect(ducked.stageFade).toBeCloseTo(0.28, 3)
    const punched = sampleStagePresence(plan, 6.1, 'auto-duck')
    expect(punched.stageZoom).toBeCloseTo(0.12, 3)
    expect(punched.stageFade).toBeCloseTo(0, 3)
    expect(reactionPunchZoom('laugh', 0.1)).toBeCloseTo(0.09, 4)
    expect(applyStretchPoint(600, 300, 0.1, 512, 392)[1]).toBeLessThan(300)

    const mDesk = new Mesh(), mNoDesk = new Mesh()
    mDesk.detail = mNoDesk.detail = 0.3
    sculpt(mDesk, cat, { desk: 'gaming', stageZoom: 0.14 })
    sculpt(mNoDesk, cat, { desk: 'none', stageZoom: 0.14 })
    expect(mDesk.frame[18]).toBeGreaterThan(1)
    expect(mDesk.frame[18]).toBeLessThan(1.08)
    expect(mNoDesk.frame[18]).toBeCloseTo(1.14, 3)
  })

  it('populates rage/hype rim uniforms, snapshots relight state, and renders 1024x1024 thumbnail PNGs', async () => {
    for (const lighting of avatarLightings) {
      const cue = lightCue({ lighting, time: 2.5, rageRim: 0.8, hypeRim: 0.4 })
      expect(cue[2]).toBeCloseTo(0.8, 5)
      expect(cue[3]).toBeCloseTo(0.4, 5)
    }
    const m = new Mesh()
    m.detail = 0.25
    for (const preset of avatarThumbnailPresets) {
      const pose = thumbnailPose({
        ...defaultAvatarSettings, hat: 'witch', neckwear: preset === 'hyped' ? 'angel-wings' : 'bowtie',
        expressionStrength: 0.2, headMotion: 0.2
      }, preset)
      sculpt(m, cat, pose)
      const b = sceneProjectedBounds(m, pose as AvatarPose)
      const cx = m.frame[16] ?? 512, cy = m.frame[17] ?? 512, z = m.frame[18] ?? 1
      expect(512 + (b.minX - cx) * z, preset).toBeGreaterThanOrEqual(THUMBNAIL_MARGIN - 0.5)
      expect(512 + (b.maxX - cx) * z, preset).toBeLessThanOrEqual(THUMBNAIL_SIZE - THUMBNAIL_MARGIN + 0.5)
      expect(512 + (b.minY - cy) * z, preset).toBeGreaterThanOrEqual(THUMBNAIL_MARGIN - 0.5)
      expect(512 + (b.maxY - cy) * z, preset).toBeLessThanOrEqual(THUMBNAIL_SIZE - THUMBNAIL_MARGIN + 0.5)
    }

    const mockGl = makeMockGl()
    const coatPixels = new Uint8ClampedArray(1024 * 1024 * 4).fill(140)
    const portrait = new Uint8ClampedArray(128 * 128 * 4).fill(180)
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((kind: string) => (
      kind === 'webgl2' ? mockGl as unknown as WebGL2RenderingContext : {
        clearRect: vi.fn(), drawImage: vi.fn(),
        getImageData: (_x: number, _y: number, w: number, h: number) => ({ width: w, height: h, data: w === 1024 ? coatPixels : portrait })
      } as unknown as CanvasRenderingContext2D
    )) as typeof HTMLCanvasElement.prototype.getContext)
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (cb) {
      cb(new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], { type: 'image/png' }))
    })
    const origImage = globalThis.Image
    class FakeImage {
      crossOrigin = ''
      naturalWidth = 128
      naturalHeight = 128
      private _src = ''
      get src(): string { return this._src }
      set src(v: string) { this._src = v; if (v.includes('coat')) { this.naturalWidth = 1024; this.naturalHeight = 1024 } }
      decode(): Promise<void> { return Promise.resolve() }
    }
    vi.stubGlobal('Image', FakeImage)
    try {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 64
      const renderer = await createAvatarRenderer(canvas, { photoUrl: 'media:///t.jpg', coatUrl: 'media:///coat.jpg' })
      renderer.draw({ lighting: 'cyberpunk', desk: 'none', stageFade: 0.25, rageRim: 0.7, stretch: 0.05 }, 0.2)
      expect(mockGl.blendColor).toHaveBeenCalledWith(0, 0, 0, 0.75)
      expect(mockGl.drawArrays).toHaveBeenCalledWith(mockGl.TRIANGLE_STRIP, 0, 4)
      mockGl.blendColor.mockClear()
      renderer.relight('cyberpunk', 2)
      expect(mockGl.blendColor).toHaveBeenCalledWith(0, 0, 0, 0.75)
      renderer.dispose()

      const png = await renderAvatarThumbnailPng({
        photoUrl: 'media:///t.jpg', coatUrl: 'media:///coat.jpg',
        settings: { ...defaultAvatarSettings, lighting: 'cyberpunk' }, preset: 'shocked'
      })
      expect([...png.slice(0, 4)]).toEqual([137, 80, 78, 71])
      const aborted = new AbortController()
      aborted.abort()
      await expect(renderAvatarThumbnailPng({
        photoUrl: 'media:///t.jpg', coatUrl: 'media:///coat.jpg',
        settings: defaultAvatarSettings, preset: 'rage', signal: aborted.signal
      })).rejects.toThrow(/cancelled/)
    } finally {
      vi.stubGlobal('Image', origImage)
      vi.restoreAllMocks()
    }
  })
})
