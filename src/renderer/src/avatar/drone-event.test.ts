import { describe, expect, it } from 'vitest'
import { defaultAvatarSettings, randomizeAvatarSettings } from '@shared/avatar-types'
import { applyAvatarSettings } from './speech'
import {
  DRONE_MAX_TRACK_PITCH_DEG,
  DRONE_MAX_TRACK_YAW_DEG,
  DRONE_MIN_FLYBY_SPAN_SECONDS,
  DRONE_MIN_SPAN_SECONDS,
  applyDroneEvent,
  droneHomeScreenPoint,
  evaluateDroneEvent,
  evaluateScreenRoam,
  scheduleHeadFlybys,
  scheduleScreenRoam
} from './drone-event'
import { sculpt } from './character'
import { floatingFrame } from './fit'
import { Mesh } from './mesh'
import { analyzeCatPhoto } from './photo'
import { neutralPose } from './profiles'
import type { BodyTransform } from './types'

const idBody: BodyTransform = (p) => [p[0], p[1], p[2]]
const box = { x: 0.72, y: 0.58, width: 0.25, height: 0.38 }

function dummyCat() {
  const data = new Uint8ClampedArray(64 * 64 * 4)
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 160; data[i + 1] = 120; data[i + 2] = 90; data[i + 3] = 255
  }
  return analyzeCatPhoto({ data, width: 64, height: 64 })
}

describe('Stray drone head flybys and once-per-video full-screen roam', () => {
  it('never fires flybys under 20s, never fires screen roam under 600s, and ignores non-drones', () => {
    expect(scheduleHeadFlybys(DRONE_MIN_FLYBY_SPAN_SECONDS - 0.1, 12345)).toEqual([])
    expect(scheduleHeadFlybys(120, undefined)).toEqual([])
    for (let t = 0; t < 599.9; t += 10) {
      expect(scheduleScreenRoam(599.9, 12345, box)).toBeNull()
      expect(evaluateScreenRoam(t, 599.9, 12345, 'stray-b12', box)).toBeNull()
    }
    expect(scheduleScreenRoam(DRONE_MIN_SPAN_SECONDS, undefined, box)).toBeNull()
    expect(evaluateDroneEvent(400, 900, 12345, 'angel-halo', 0, 0, box)).toBeNull()
    expect(evaluateDroneEvent(400, 900, 12345, 'beanie', 0, 0, box)).toBeNull()
    expect(evaluateDroneEvent(400, 900, 12345, 'none', 0, 0, box)).toBeNull()
  })

  it('schedules frequent varied head flybys on videos >= 20s and skips +-6s around screen roam', () => {
    const shortFlybys = scheduleHeadFlybys(180, 4242)
    expect(shortFlybys.length).toBeGreaterThanOrEqual(2)
    const first = shortFlybys[0]
    expect(first).toBeDefined()
    expect(first?.start).toBeGreaterThanOrEqual(10)
    expect(first?.start).toBeLessThanOrEqual(25)
    for (const f of shortFlybys) {
      expect(f.duration).toBeGreaterThanOrEqual(3.2)
      expect(f.duration).toBeLessThanOrEqual(5.0)
    }
    for (let i = 1; i < shortFlybys.length; i += 1) {
      const curr = shortFlybys[i]
      const prev = shortFlybys[i - 1]
      if (!curr || !prev) continue
      const gap = curr.start - (prev.start + prev.duration)
      expect(gap).toBeGreaterThanOrEqual(25)
      expect(gap).toBeLessThanOrEqual(55)
    }

    const arcs = new Set<string>()
    const tracking = new Set<boolean>()
    const longSpan = 1200
    for (let seed = 1; seed <= 40; seed += 1) {
      const s = seed * 7919
      const roam = scheduleScreenRoam(longSpan, s, box)
      if (!roam) throw new Error('Expected screen roam')
      const flybys = scheduleHeadFlybys(longSpan, s)
      expect(flybys.length).toBeGreaterThan(10)
      for (const f of flybys) {
        arcs.add(f.arc)
        tracking.add(f.tracksCat)
        const separated = f.start + f.duration + 6 <= roam.start + 1e-6 || f.start >= roam.start + roam.duration + 6 - 1e-6
        expect(separated).toBe(true)
      }
    }
    expect(arcs).toEqual(new Set(['left-sweep', 'loop']))
    expect(tracking).toEqual(new Set([true, false]))
  })

  it('schedules exactly one full-screen roam >= 600s with exact home handoff and varied screen targets', () => {
    const span = 1200
    const earliest = Math.max(120, 0.2 * span)
    const latest = Math.min(span - 120, 0.8 * span)
    const home = droneHomeScreenPoint(box)
    const targets = new Set<string>()

    for (let seed = 1; seed <= 40; seed += 1) {
      const s = seed * 2654435761
      const roam = scheduleScreenRoam(span, s, box)
      expect(roam).not.toBeNull()
      if (!roam) continue
      expect(roam.duration).toBeGreaterThanOrEqual(9.0)
      expect(roam.duration).toBeLessThanOrEqual(11.5)
      expect(roam.start).toBeGreaterThanOrEqual(earliest)
      expect(roam.start + roam.duration).toBeLessThanOrEqual(latest + 1e-6)
      expect(roam.targetX).toBeGreaterThanOrEqual(0.08)
      expect(roam.targetX).toBeLessThanOrEqual(0.92)
      expect(roam.targetY).toBeGreaterThanOrEqual(0.10)
      expect(roam.targetY).toBeLessThanOrEqual(0.86)
      expect(Math.hypot(roam.targetX - home.x, roam.targetY - home.y)).toBeGreaterThanOrEqual(0.35)
      targets.add(`${roam.targetX.toFixed(2)},${roam.targetY.toFixed(2)}`)

      const startSample = evaluateScreenRoam(roam.start + 1e-4, span, s, 'stray-b12', box)
      const endSample = evaluateScreenRoam(roam.start + roam.duration - 1e-4, span, s, 'stray-b12', box)
      expect(startSample?.x).toBeCloseTo(home.x, 3)
      expect(startSample?.y).toBeCloseTo(home.y, 3)
      expect(endSample?.x).toBeCloseTo(home.x, 3)
      expect(endSample?.y).toBeCloseTo(home.y, 3)
      expect(evaluateScreenRoam(roam.start - 0.01, span, s, 'stray-b12', box)).toBeNull()
      expect(evaluateScreenRoam(roam.start + roam.duration + 0.01, span, s, 'stray-b12', box)).toBeNull()
    }
    expect(targets.size).toBeGreaterThan(25)
  })

  it('detaches drone during roam, caps tracking yaw/pitch, yields to coverMouth/exclaim, and syncs preview/export', () => {
    const span = 1000
    const seed = 0x1a2b3c4d
    const roam = scheduleScreenRoam(span, seed, box)
    if (!roam) throw new Error('Expected screen roam')
    const mid = roam.start + roam.duration * 0.5
    const a = evaluateDroneEvent(mid, span, seed, 'stray-b12', 0, 0, box)
    const b = evaluateDroneEvent(mid, span, seed, 'stray-b12', 0, 0, box)
    if (!a || !b) throw new Error('Expected active roam sample')
    expect(a).toEqual(b)
    expect(a.kind).toBe('roam')
    expect(a.detached).toBe(true)
    expect(Math.abs(a.yaw)).toBeLessThanOrEqual(DRONE_MAX_TRACK_YAW_DEG)
    expect(Math.abs(a.pitch)).toBeLessThanOrEqual(DRONE_MAX_TRACK_PITCH_DEG)
    expect(evaluateScreenRoam(mid, span, seed, 'wizard-snitch', box)).toEqual(evaluateScreenRoam(mid, span, seed, 'stray-b12', box))
    expect(evaluateDroneEvent(mid, span, seed, 'wizard-snitch', 0, 0, box)).toEqual(a)

    const settings = { ...defaultAvatarSettings, hat: 'stray-b12' as const, droneSeed: seed }
    const tracked = applyAvatarSettings({ yaw: 20, pitch: 0, roll: 0 }, settings, mid, span, box)
    expect(tracked.droneDetached).toBe(true)
    expect(Math.abs(tracked.yaw ?? 0)).toBeLessThanOrEqual(DRONE_MAX_TRACK_YAW_DEG)

    const covered = applyDroneEvent({ coverMouth: 1, yaw: 5 }, settings, mid, span, box)
    expect(covered.yaw).toBe(5)
    expect(covered.droneDetached).toBe(true)
    const exclaimed = applyDroneEvent({ exclaim: 1, yaw: 5 }, settings, mid, span, box)
    expect(exclaimed.yaw).toBe(5)

    // Head flyby offsets the floating frame on short videos too.
    const flyby = scheduleHeadFlybys(120, seed)[0]
    if (!flyby) throw new Error('Expected head flyby')
    const flyMid = flyby.start + flyby.duration * 0.5
    const flyPose = applyAvatarSettings({ yaw: 0, pitch: 0, roll: 0 }, settings, flyMid, 120, box)
    expect(flyPose.droneDetached).toBeUndefined()
    const baseFrame = floatingFrame({ ...neutralPose, time: flyMid }, idBody)
    const offsetFrame = floatingFrame({ ...neutralPose, time: flyMid, droneOffset: flyPose.droneOffset, droneBank: flyPose.droneBank }, idBody)
    expect(offsetFrame.center[0]).not.toBeCloseTo(baseFrame.center[0], 0)
  })

  it('hides attached drones when droneDetached is true and builds only the drone mesh in soloDrone mode', () => {
    const cat = dummyCat()
    const mesh = new Mesh()
    mesh.detail = 0.42
    for (const hat of ['stray-b12', 'stray-sentinel', 'wizard-snitch'] as const) {
      const fullCount = sculpt(mesh, cat, { ...neutralPose, hat, droneDetached: false }).count
      const detachedCount = sculpt(mesh, cat, { ...neutralPose, hat, droneDetached: true }).count
      expect(detachedCount).toBeLessThan(fullCount)

      const solo = sculpt(mesh, cat, { ...neutralPose, hat, soloDrone: true, time: 1.5, droneBank: [0.1, -0.05, 0.08] })
      expect(solo.count).toBeGreaterThan(100)
      expect(solo.count).toBeLessThan(detachedCount)
      expect(solo.fur).toBe(0)
      if (hat === 'stray-sentinel') expect(solo.count).toBeGreaterThan(solo.opaque)
    }
    // Verify solo Golden Snitch stays comfortably inside [0..1024] across a full wing-flutter cycle.
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    for (const bank of [[0.26, -0.08, 0.18], [-0.26, 0.08, -0.18]] as const) {
      for (let step = 0; step < 16; step += 1) {
        const time = step * (0.25 / 16)
        const solo = sculpt(mesh, cat, { ...neutralPose, hat: 'wizard-snitch', soloDrone: true, time, droneBank: [bank[0], bank[1], bank[2]] })
        for (let i = 0; i < solo.n; i += 1) {
          const x = solo.vertices[i * 16] ?? 0
          const y = solo.vertices[i * 16 + 1] ?? 0
          if (x < minX) minX = x
          if (x > maxX) maxX = x
          if (y < minY) minY = y
          if (y > maxY) maxY = y
        }
      }
    }
    expect(minX).toBeGreaterThan(200)
    expect(maxX).toBeLessThan(824)
    expect(minY).toBeGreaterThan(200)
    expect(maxY).toBeLessThan(824)
    const soloFrame = floatingFrame({ ...neutralPose, soloDrone: true, time: 2 }, idBody)
    expect(soloFrame.center).toEqual([512, 512, 40])
  })

  it('assigns fresh uint32 droneSeed values on randomize', () => {
    const first = randomizeAvatarSettings(defaultAvatarSettings, () => 0.1234)
    const second = randomizeAvatarSettings(first, () => 0.8765)
    expect(first.droneSeed).toBeGreaterThanOrEqual(0)
    expect(first.droneSeed).toBeLessThanOrEqual(0xffffffff)
    expect(Number.isInteger(first.droneSeed)).toBe(true)
    expect(second.droneSeed).not.toBe(first.droneSeed)
  })
})
