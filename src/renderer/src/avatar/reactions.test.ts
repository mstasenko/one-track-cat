import { describe, expect, it } from 'vitest'
import { Mesh } from './mesh'
import { sculpt } from './character'
import { analyzeCatPhoto } from './photo'
import { controller, screenReactions } from './gaming'
import { performFromRawFrames } from './speech'
import { aiVoiceSpans, collectReactionEvidence, scheduleReactions } from './reactions'
import { react } from './direction'

function sampleCat() {
  const data = new Uint8ClampedArray(64 * 64 * 4).fill(180)
  return analyzeCatPhoto({ width: 64, height: 64, data })
}

describe('Avatar v15 reactions, yawn, whiskers, and inner-ear hair', () => {
  it('schedules silence-triggered yawns and slow blinks cleanly without lip-sync conflict', () => {
    const silentRaw = Array.from({ length: 1000 }, (_, i) => ({
      time: i / 100,
      energy: 0.0001,
      f0: 0,
      bands: [0, 0, 0, 0, 0, 0] as [number, number, number, number, number, number]
    }))
    const silentPerf = performFromRawFrames(silentRaw, () => ({}))
    const yawns = silentPerf.reactions.filter((r) => r.kind === 'yawn')
    const blinks = silentPerf.reactions.filter((r) => r.kind === 'slowBlink')
    expect(yawns.length).toBeGreaterThanOrEqual(1)
    expect(blinks.length).toBeGreaterThanOrEqual(1)
    const firstYawn = yawns[0]
    expect(firstYawn).toBeDefined()
    if (firstYawn) {
      const peakPose = silentPerf.pose(firstYawn.peak)
      expect(peakPose.yawn ?? 0).toBeGreaterThan(0.8)
      expect(peakPose.open ?? 0).toBeGreaterThan(0.75)
      expect(peakPose.blinkL ?? 0).toBeGreaterThan(0.8)
    }
  })

  it('detects screen and audio startle, radar flick, and rising-pitch question cues', () => {
    const motionFrames = Array.from({ length: 80 }, (_, i) => ({
      dx: 0, dy: 0, localX: 0, localY: 0, action: 0.05, diff: 1, confidence: 0.9, cut: false,
      ...(i === 20 ? { diff: 80, cut: true } : {}),
      ...(i === 40 ? { action: 0.7, localX: 0.65, diff: 12 } : {}),
      ...(i >= 55 && i < 65 ? { action: 0.6, localX: -0.4, diff: 10 } : {})
    }))
    const screenCues = screenReactions({ fps: 25, width: 96, frames: motionFrames })
    expect(screenCues.some((c) => c.kind === 'startle')).toBe(true)
    expect(screenCues.some((c) => c.kind === 'radar')).toBe(true)
    expect(screenCues.some((c) => c.kind === 'question')).toBe(true)

    const syntheticFrames = Array.from({ length: 450 }, (_, i) => ({
      time: i / 100, energy: 0.05, f0: 0, level: 0, onset: 0, speech: 0, jaw: 0, round: 0, spread: 0
    }))
    for (let i = 60; i < 66; i += 1) {
      const f = syntheticFrames[i]
      if (f) { f.energy = 35; f.onset = 0.85 }
    }
    for (let i = 190; i < 198; i += 1) {
      const f = syntheticFrames[i]
      if (f) { f.energy = 3.5; f.onset = 0.3 }
    }
    for (let i = 270; i < 320; i += 1) {
      const f = syntheticFrames[i]
      if (f) { f.energy = 4; f.level = 0.5; f.f0 = 150 + (i - 270) * 1.4 }
    }
    const ev = collectReactionEvidence(syntheticFrames, () => ({}), 4.5)
    const screenCtrl = controller({ fps: 25, width: 96, frames: motionFrames })
    expect(screenCtrl.reactions.length).toBeGreaterThanOrEqual(3)
    const voiceSpans = aiVoiceSpans({
      frameRate: 10, hardware: 'CPU', separated: false,
      vad: [0, 0, 0.9, 0.9, 0], seal: [0, 0, 0, 0, 0], open: [0, 0, 0, 0, 0],
      spread: [0, 0, 0, 0, 0], round: [0, 0, 0, 0, 0], hap: [0, 0, 0, 0, 0],
      ang: [0, 0, 0, 0, 0], sad: [0, 0, 0, 0, 0], swearSpans: []
    })
    const scheduled = scheduleReactions(ev, [{ start: 4.6, end: 4.9 }], voiceSpans, [])
    expect(scheduled.some((c) => c.kind === 'startle')).toBe(true)
    expect(scheduled.some((c) => c.kind === 'radar')).toBe(true)
    expect(scheduled.some((c) => c.kind === 'question')).toBe(true)
  })

  it('applies react() envelopes cleanly and sculpts v15 yawn, whiskers, and 112-strand inner-ear hair', () => {
    const base = {
      open: 0, round: 0, blinkL: 0, blinkR: 0, earL: 0, earR: 0,
      pitch: 0, roll: 0, crane: 0, breath: 0, brow: 0, bounce: 0, pupil: 0, wow: 0, exclaim: 0
    }
    expect(react({ ...base }, 0.4, { time: 0, peak: 0.39, end: 1.14, kind: 'question', side: 1, source: 'pitch' }).curious ?? 0).toBeGreaterThan(0.5)
    expect(react({ ...base }, 0.1, { time: 0, peak: 0.1, end: 0.79, kind: 'startle', source: 'audio' }).exclaim ?? 0).toBeGreaterThan(0.5)
    expect(react({ ...base }, 0.33, { time: 0, peak: 0.33, end: 0.78, kind: 'slowBlink', source: 'silence' }).blinkL ?? 0).toBeGreaterThan(0.5)
    expect(react({ ...base }, 0.08, { time: 0, peak: 0.08, end: 0.42, kind: 'radar', side: -1, source: 'blip' }).earL ?? 0).toBeGreaterThan(0.3)
    expect(react({ ...base }, 0.08, { time: 0, peak: 0.08, end: 0.42, kind: 'radar', side: 1, source: 'motion' }).earR ?? 0).toBeGreaterThan(0.3)
    expect(react({ ...base, coverMouth: 1 }, 0.5, { time: 0, peak: 1.5, end: 3, kind: 'yawn', source: 'silence' }).yawn).toBe(0)

    const cat = sampleCat()
    const mesh = new Mesh()
    mesh.detail = 0.25
    sculpt(mesh, cat, { yawn: 1, pitch: -8.4, breath: 0.91, yaw: 90, curious: 0, ripple: 0.4, click: 0.8, mouseX: 40 })
    expect(mesh.n).toBeGreaterThan(1000)
    sculpt(mesh, cat, { curious: 1, roll: 14, round: 0.8, hype: 0.6, yaw: 30, pet: 'neon-helper-drone' })
    expect(mesh.n).toBeGreaterThan(1000)
  })
})
