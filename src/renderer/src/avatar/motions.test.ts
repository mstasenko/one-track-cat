import { describe, expect, it } from 'vitest'
import type { AvatarAiSpeechTrack } from '@shared/types'
import { motionCatalogue } from './motion-cues'
import { clickPeaks, emotionEdges, motionContext } from './motion-signals'
import {
  MAX_MOTION_SECONDS, motionEnvelope, motionHash, sampleMotions, scheduleMotions,
  type MotionContext, type MotionRow, type ScheduledMotion
} from './motions'
import { applyAvatarSettings, performFromRawFrames } from './speech'
import { defaultAvatarSettings } from '@shared/avatar-types'

const bands = [0.3, 0.2, 0.2, 0.1, 0.1, 0.1] as [number, number, number, number, number, number]
// Ten seconds of quiet, then syllable bursts with pauses, then quiet again.
const clip = Array.from({ length: 3000 }, (_, i) => {
  const talking = i >= 1000 && i < 2000 && i % 40 < 22
  return { time: i / 100, energy: talking ? 2 + (i % 7) : 0.0001, f0: talking ? 150 + (i % 40) : 0, bands }
})

const quietContext: MotionContext = {
  duration: 60, lulls: [{ start: 0, end: 60 }], busy: [], headBusy: [], events: { accent: [{ time: 5 }, { time: 20 }] }
}

const overlapping = (a: ScheduledMotion, b: ScheduledMotion): boolean => a.time < b.end && b.time < a.end
// Channels a camera turn owns, and channels whose idles wait for a lull, whatever the row's target.
const headChannels = ['yaw', 'pitch', 'roll', 'gazeX', 'gazeY']
const quietChannels = ['yaw', 'pitch', 'roll', 'crane', 'follow', 'breath', 'bounce', 'blinkL', 'blinkR', 'brow', 'sass', 'wow', 'hype', 'curious']
const movesAny = (m: ScheduledMotion, channels: readonly string[]): boolean => Object.keys(m.row.moves).some((c) => channels.includes(c))

describe('avatar motion registry', () => {
  it('hashes deterministically into [0, 1)', () => {
    const a = motionHash(7, 'idle', 3)
    expect(motionHash(7, 'idle', 3)).toBe(a)
    expect(motionHash(8, 'idle', 3)).not.toBe(a)
    for (let k = 0; k < 500; k += 1) {
      const h = motionHash(1, 'x', k)
      expect(h).toBeGreaterThanOrEqual(0)
      expect(h).toBeLessThan(1)
    }
  })

  it('keeps every catalogue row well formed', () => {
    const ids = motionCatalogue.map((r) => r.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids.length).toBeGreaterThanOrEqual(150)
    for (const r of motionCatalogue) {
      expect(r.duration).toBeGreaterThan(0)
      expect(r.duration).toBeLessThanOrEqual(MAX_MOTION_SECONDS)
      expect(Object.keys(r.moves).length).toBeGreaterThan(0)
      expect(r.id).toMatch(/^[a-z0-9-]+$/)
      // Visemes and the swear cover own the mouth: a motion row that covered it would cut the speech it hides.
      expect(Object.keys(r.moves), r.id).not.toContain('coverMouth')
    }
  })

  it('starts and ends every envelope at rest', () => {
    for (const shape of ['bell', 'flick', 'hold', 'wave', 'double', 'pop'] as const) {
      expect(motionEnvelope(shape, 0)).toBe(0)
      expect(motionEnvelope(shape, 1)).toBe(0)
      expect(Math.abs(motionEnvelope(shape, 0.995))).toBeLessThan(0.05)
    }
  })

  it('pops: a small move the other way, 15 % past the pose, then a settle onto it', () => {
    const at = (u: number): number => motionEnvelope('pop', u)
    expect(at(0.06)).toBeCloseTo(-0.2, 5)
    expect(at(0.3)).toBeCloseTo(1.15, 5)
    expect(at(0.5)).toBeCloseTo(1, 5)
    expect(Math.min(...Array.from({ length: 99 }, (_, i) => at((i + 1) / 100)))).toBeGreaterThanOrEqual(-0.2)
  })

  it('gives the same schedule for the same seed and a different one for another seed', () => {
    const a = scheduleMotions(motionCatalogue, quietContext, 11)
    expect(scheduleMotions(motionCatalogue, quietContext, 11)).toEqual(a)
    expect(a.length).toBeGreaterThan(5)
    expect(scheduleMotions(motionCatalogue, quietContext, 12)).not.toEqual(a)
  })

  it('never overlaps two motions on one target, a reaction, or a turn on the head', () => {
    const ctx: MotionContext = { ...quietContext, busy: [{ start: 10, end: 14 }], headBusy: [{ start: 30, end: 32 }] }
    const s = scheduleMotions(motionCatalogue, ctx, 3)
    for (const [i, a] of s.entries()) {
      for (const b of s.slice(i + 1)) if (a.row.target === b.row.target) expect(overlapping(a, b)).toBe(false)
      if (!['companion', 'hat', 'neckwear', 'wings', 'glasses'].includes(a.row.target)) expect(a.time >= 14 || a.end <= 10).toBe(true)
      if (movesAny(a, headChannels)) expect(a.time >= 32 || a.end <= 30).toBe(true)
    }
  })

  it('keeps idles that move the head, body, lids, brow or mood inside lulls', () => {
    const s = scheduleMotions(motionCatalogue, { ...quietContext, lulls: [{ start: 0, end: 20 }] }, 5)
    const quiet = s.filter((m) => m.row.trigger === 'random' && movesAny(m, quietChannels))
    expect(quiet.length).toBeGreaterThan(0)
    for (const m of quiet) expect(m.end).toBeLessThanOrEqual(20)
  })

  it('gates turns and lulls by the channels a row moves, not by its target', () => {
    const row = (target: MotionRow['target'], moves: MotionRow['moves']): MotionRow =>
      ({ id: target, target, trigger: 'random', weight: 1, duration: 1, shape: 'hold', moves })
    const wobble = row('body', { roll: 3, bounce: 0.15 })
    const sideEye = row('gaze', { gazeX: 0.32, blinkL: 0.25 })
    const flick = row('ears', { earR: 0.75 })
    expect(scheduleMotions([wobble, flick], { ...quietContext, headBusy: [{ start: 0, end: 60 }] }).map((m) => m.row.id)).not.toContain('body')
    expect(scheduleMotions([sideEye, flick], { ...quietContext, lulls: [] }).map((m) => m.row.id)).not.toContain('gaze')
    expect(scheduleMotions([flick], { ...quietContext, lulls: [], headBusy: [{ start: 0, end: 60 }] }).length).toBeGreaterThan(3)
  })

  // Paw gestures, lens glints and wing beats answer few wearers: each picks from a stream of its own, so adding or
  // dropping its rows leaves the schedule of every other row exactly as it was.
  it.each([
    ['paws', (r: MotionRow) => r.target === 'paws'],
    ['glints', (r: MotionRow) => r.moves.glint !== undefined],
    ['wings', (r: MotionRow) => r.moves.wingFlap !== undefined]
  ])('schedules %s from a stream of their own', (_, own) => {
    const signals = [...new Set(motionCatalogue.map((r) => r.trigger))].filter((t) => t !== 'random')
    const events = Object.fromEntries(signals.map((t) => [t, Array.from({ length: 12 }, (_e, i) => ({ time: 1 + 4.7 * i }))]))
    const ctx: MotionContext = { ...quietContext, events }
    const rest = (s: readonly ScheduledMotion[]): ScheduledMotion[] => s.filter((m) => !own(m.row))
    const without = scheduleMotions(motionCatalogue.filter((r) => !own(r)), ctx, 4)
    expect(rest(scheduleMotions(motionCatalogue, ctx, 4))).toEqual(without)
    expect(without.length).toBeGreaterThan(40)
  })

  it('mirrors side -1 onto the other ear and the other direction', () => {
    const row: MotionRow = {
      id: 't', target: 'ears', trigger: 'random', weight: 1, duration: 1, shape: 'hold',
      moves: { earR: 0.5, roll: 4 }
    }
    const left = sampleMotions({}, 0.5, [{ row, time: 0, end: 1, side: -1 }])
    expect(left.earL).toBeCloseTo(0.5)
    expect(left.earR).toBeUndefined()
    expect(left.roll).toBeCloseTo(-4)
  })

  it('samples a pure function of time: seeking in any order gives the same poses', () => {
    const schedule = scheduleMotions(motionCatalogue, quietContext, 9)
    const times = Array.from({ length: 240 }, (_, i) => i / 4)
    const forward = times.map((t) => sampleMotions({ earL: 0.1 }, t, schedule))
    const shuffled = [...times].reverse().map((t) => sampleMotions({ earL: 0.1 }, t, schedule)).reverse()
    expect(shuffled).toEqual(forward)
  })

  it('finds rising AI emotion edges only while the voice is active', () => {
    const n = 1000
    const track = {
      frameRate: 100, hardware: 'CPU', separated: false, vad: Array.from({ length: n }, (_, i) => (i < 600 ? 1 : 0)),
      seal: [], open: [], spread: [], round: [], ang: [], sad: [], swearSpans: [],
      hap: Array.from({ length: n }, (_, i) => (i % 200 > 100 ? 0.8 : 0))
    } as AvatarAiSpeechTrack
    expect(emotionEdges(track, 'hap').map((e) => e.time)).toEqual([1.01, 5.01])
    expect(emotionEdges(undefined, 'sad')).toEqual([])
  })

  it('finds desk clicks as rising edges at least half a second apart', () => {
    const click = (t: number): { click: number } => ({ click: t % 2 < 0.1 || (t > 0.3 && t < 0.35) ? 1 : 0 })
    expect(clickPeaks(click, 5).map((e) => Math.round(e.time * 30))).toEqual([0, 60, 120])
    expect(clickPeaks(undefined, 5)).toEqual([])
  })
})

describe('avatar motions in the performance', () => {
  it('schedules motions from the clip and applies them in the one pose function preview and export share', () => {
    const a = performFromRawFrames(clip, () => ({}))
    const b = performFromRawFrames(clip, () => ({}))
    expect(a.motions.length).toBeGreaterThan(3)
    expect(b.motions).toEqual(a.motions)
    const triggers = new Set(a.motions.map((m) => m.row.trigger))
    expect(triggers.has('random')).toBe(true)
    expect([...triggers].some((t) => t !== 'random')).toBe(true)
    for (let i = 0; i < 3000; i += 7) expect(b.pose(i / 100)).toEqual(a.pose(i / 100))
    const other = performFromRawFrames(clip, () => ({}), undefined, { motionSeed: 1 })
    expect(other.motions).not.toEqual(a.motions)
    // A whisker motion is the only writer of ripple, so the pose shows it exactly where it is scheduled.
    const w = a.motions.find((x) => x.row.moves.ripple !== undefined && x.row.shape !== 'wave')
    if (w) expect(a.pose(w.time + 0.3 * w.row.duration).ripple ?? 0).toBeGreaterThan(0)
    const idle = a.motions.at(-1)
    if (idle) expect(a.pose(idle.end + MAX_MOTION_SECONDS + 1).ripple ?? 0).toBe(0)
  })

  it('names only signals the performance computes', () => {
    const ctx = motionContext({
      duration: 10, detected: { beats: [], rests: [], cheers: [], blinks: [], spikes: [], accents: [120], anchors: [] },
      evidence: { lulls: [], cues: [] }, reactions: [], turns: [], swears: []
    })
    expect(ctx.events.accent).toEqual([{ time: 1.2 }])
    const used = new Set(motionCatalogue.map((r) => r.trigger))
    for (const t of used) if (t !== 'random') expect(Object.keys(ctx.events)).toContain(t)
  })

  it('ends a phrase where its pause starts and restarts where speech resumes; a leading silence ends no phrase', () => {
    const pauses = [{ start: 0, end: 120 }, { start: 210, end: 300 }]
    const ctx = motionContext({
      duration: 10, detected: { beats: [], rests: pauses, cheers: [], blinks: [], spikes: [], accents: [], anchors: pauses },
      evidence: { lulls: [], cues: [] }, reactions: [], turns: [], swears: []
    })
    expect(ctx.events.phraseEnd).toEqual([{ time: 2.1 }])
    expect(ctx.events.restEnd).toEqual([{ time: 1.2 }, { time: 3 }])
  })
})

describe('motion channels and the avatar sliders', () => {
  it('scales accessory motion with head motion and the whisker quiver with expression', () => {
    const base = { hatTilt: 6, hatBob: 0.5, clothSway: 8, ripple: 0.9 }
    const calm = applyAvatarSettings(base, { ...defaultAvatarSettings, headMotion: 0, expressionStrength: 0 }, 1)
    expect([calm.hatTilt, calm.hatBob, calm.clothSway, calm.ripple]).toEqual([0, 0, 0, 0])
    const full = applyAvatarSettings(base, { ...defaultAvatarSettings, headMotion: 1, expressionStrength: 1 }, 1)
    expect([full.hatTilt, full.hatBob, full.clothSway, full.ripple]).toEqual([6, 0.5, 8, 0.9])
  })

  it('lets go of the key and the mouse button as a paw lifts', () => {
    const game = { press: 0.7, click: 0.6 }
    const lifted = applyAvatarSettings({ ...game, pawL: 0.1, pawR: 0.1 }, defaultAvatarSettings, 1)
    expect([lifted.press, lifted.click]).toEqual([0, 0])
    const typing = applyAvatarSettings(game, defaultAvatarSettings, 1)
    expect([typing.press, typing.click]).toEqual([0.7, 0.6])
  })
})

describe('desk-click motions', () => {
  // A paw click every 0.7 s over the 30 s clip.
  const clicks = (t: number): { click: number } => ({ click: t % 0.7 < 0.1 ? 1 : 0 })

  it('fire only at a desk: with desk none no click row is scheduled or sampled', () => {
    const none = performFromRawFrames(clip, clicks, undefined, { hasDesk: false })
    expect(none.motions.filter((m) => m.row.trigger === 'click')).toEqual([])
    const desk = performFromRawFrames(clip, clicks)
    const twitches = desk.motions.filter((m) => m.row.id === 'click-whisker-twitch')
    expect(twitches.length).toBeGreaterThan(3)
    // Motions are the only writers of ripple: where the desk take twitches the whiskers, the desk-none take stays still
    // unless one of its own whisker rows runs there.
    const ripples = none.motions.filter((m) => m.row.moves.ripple !== undefined)
    const stills = twitches.map((m) => m.time + 0.1 * m.row.duration).filter((t) => !ripples.some((r) => r.time <= t && t < r.end))
    expect(stills.length).toBeGreaterThan(3)
    for (const t of stills) {
      expect(desk.pose(t).ripple ?? 0).toBeGreaterThan(0)
      expect(none.pose(t).ripple ?? 0).toBe(0)
    }
  })

  it('answer no click that the mouth-cover paw keeps from the mouse', () => {
    // While a swear is covered (10.11 s until 0.77 s after its end) the mouse button stays up.
    const mouse = (t: number): { click: number; mouseX: number } => ({ ...clicks(t), mouseX: 0 })
    const hidden = (m: ScheduledMotion): boolean => m.row.trigger === 'click' && m.time > 10.2 && m.time < 25.7
    expect(performFromRawFrames(clip, mouse).motions.filter(hidden).length).toBeGreaterThan(0)
    const swearSpans = [{ start: 10, end: 25, word: 'x' }]
    expect(performFromRawFrames(clip, mouse, undefined, { swearSpans }).motions.filter(hidden)).toEqual([])
  })

  it('add paw gestures only at a desk, from their own stream', () => {
    const none = performFromRawFrames(clip, clicks, undefined, { hasDesk: false })
    const desk = performFromRawFrames(clip, clicks)
    expect(none.motions.filter((m) => m.row.target === 'paws')).toEqual([])
    const paws = desk.motions.filter((m) => m.row.target === 'paws')
    expect(paws.map((m) => m.row.id)).toEqual(['paw-wave-hello', 'paw-wave-bye'])
    const wave = paws[0]
    if (!wave) throw new Error('no paw row')
    const lifted = desk.pose(wave.time + 0.5 * wave.row.duration)
    expect(Math.max(lifted.pawL ?? 0, lifted.pawR ?? 0)).toBeGreaterThan(0.9)
    expect(none.pose(wave.time + 0.5 * wave.row.duration).pawR ?? 0).toBe(0)
  })

  it('default to a desk: no option schedules the same motions as hasDesk: true', () => {
    const desk = performFromRawFrames(clip, clicks, undefined, { hasDesk: true })
    expect(performFromRawFrames(clip, clicks).motions).toEqual(desk.motions)
  })
})
