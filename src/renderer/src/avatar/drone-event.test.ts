import { describe, expect, it } from 'vitest'
import { avatarPets, defaultAvatarSettings, randomizeAvatarSettings } from '@shared/avatar-types'
import { applyAvatarSettings } from './speech'
import {
  DRONE_CATCH_SECONDS,
  DRONE_MAX_TRACK_PITCH_DEG,
  DRONE_MAX_TRACK_YAW_DEG,
  DRONE_MIN_FLYBY_SPAN_SECONDS,
  DRONE_MIN_SPAN_SECONDS,
  applyDroneEvent,
  droneHomeScreenPoint,
  evaluateDroneEvent,
  evaluateScreenRoam,
  roamsScreen,
  scheduleDroneCatches,
  scheduleHeadFlybys,
  scheduleScreenRoam
} from './drone-event'
import { sculpt } from './character'
import { materials } from './finishes'
import { floatingFrame, SOLO_DRONE_FRACTION } from './fit'
import { Mesh } from './mesh'
import { outfit, PET_HAT_DEPTH } from './outfit'
import { analyzeCatPhoto } from './photo'
import { neutralPose } from './profiles'
import type { AvatarPose, BodyTransform } from './types'
import { sculptSuite } from '../../../../tests/sculpt-suite'

const idBody: BodyTransform = (p) => [p[0], p[1], p[2]]
const box = { x: 0.72, y: 0.58, width: 0.25, height: 0.38 }

/** How many paper vertices (the Paper Plane is the only paper in the scene) lie behind the cat's skin (the triangles
 * before m.fur, ears included), or with `items` behind the skin or any opaque worn item. */
function paperBehindSkin(m: Mesh, items = false): number {
  const v = m.vertices
  const at = (k: number): number => v[k] ?? 0
  const paper: number[] = []
  for (let i = 0; i < m.n; i += 1) if (at(i * 16 + 11) === materials.paper) paper.push(i * 16)
  const xs = paper.map(at)
  const ys = paper.map((k) => at(k + 1))
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
  const skin: number[][] = []
  for (let i = 0; i < (items ? m.opaque : m.fur); i += 3) {
    const t = [0, 1, 2].map((j) => (m.indices[i + j] ?? 0) * 16)
    const tx = t.map(at)
    const ty = t.map((k) => at(k + 1))
    if (t.some((k) => at(k + 11) === materials.paper)) continue
    if (Math.max(...tx) >= x0 && Math.min(...tx) <= x1 && Math.max(...ty) >= y0 && Math.min(...ty) <= y1) skin.push(t)
  }
  return paper.filter((k) => skin.some(([a = 0, b = 0, c = 0]) => {
    const den = (at(b + 1) - at(c + 1)) * (at(a) - at(c)) + (at(c) - at(b)) * (at(a + 1) - at(c + 1))
    const u = ((at(b + 1) - at(c + 1)) * (at(k) - at(c)) + (at(c) - at(b)) * (at(k + 1) - at(c + 1))) / den
    const w = ((at(c + 1) - at(a + 1)) * (at(k) - at(c)) + (at(a) - at(c)) * (at(k + 1) - at(c + 1))) / den
    return den !== 0 && u >= 0 && w >= 0 && u + w <= 1 && u * at(a + 2) + w * at(b + 2) + (1 - u - w) * at(c + 2) > at(k + 2) + 1
  })).length
}

function dummyCat() {
  const data = new Uint8ClampedArray(64 * 64 * 4)
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 160; data[i + 1] = 120; data[i + 2] = 90; data[i + 3] = 255
  }
  return analyzeCatPhoto({ data, width: 64, height: 64 })
}

describe('Companion drone head flybys and once-per-video full-screen roam', sculptSuite, () => {
  it('never fires flybys under 20s, never fires screen roam under 600s, and ignores non-drones', () => {
    expect(scheduleHeadFlybys(DRONE_MIN_FLYBY_SPAN_SECONDS - 0.1, 12345, 'neon-helper-drone')).toEqual([])
    expect(scheduleHeadFlybys(120, undefined, 'neon-helper-drone')).toEqual([])
    for (let t = 0; t < 599.9; t += 10) {
      expect(scheduleScreenRoam(599.9, 12345, 'neon-helper-drone', box)).toBeNull()
      expect(evaluateScreenRoam(t, 599.9, 12345, 'neon-helper-drone', box)).toBeNull()
    }
    expect(scheduleScreenRoam(DRONE_MIN_SPAN_SECONDS, undefined, 'neon-helper-drone', box)).toBeNull()
    expect(evaluateDroneEvent(400, 900, 12345, 'none', 0, 0, box)).toBeNull()
  })

  const companions = avatarPets.filter((id) => id !== 'none')
  const flying = companions.filter(roamsScreen)

  it('never roams a grounded companion and keeps its flybys around where a roam would be', () => {
    expect(companions.filter((pet) => !roamsScreen(pet))).toEqual(['christmas-snow-globe', 'christmas-gingerbread-cat',
      'alley-windup-mouse', 'alley-goldfish-bag', 'neon-jellyfish', 'neon-light-koi', 'neon-magnet-bot', 'neon-vending-cube',
      'school-candle-stub', 'school-jack-o-lantern'])
    for (let seed = 1; seed <= 40; seed += 1) {
      const s = seed * 7919
      const roam = scheduleScreenRoam(1200, s, 'neon-helper-drone', box)
      if (!roam) throw new Error('Expected screen roam')
      for (const pet of companions.filter((id) => !roamsScreen(id))) {
        expect(scheduleScreenRoam(1200, s, pet, box)).toBeNull()
        for (let t = roam.start; t < roam.start + roam.duration; t += 0.5) {
          expect(evaluateScreenRoam(t, 1200, s, pet, box)).toBeNull()
          expect(evaluateDroneEvent(t, 1200, s, pet, 0, 0, box)?.kind).not.toBe('roam')
        }
        // Without a roam no flyby is held back: the usual 25-55 s gaps run on through its window.
        const flybys = scheduleHeadFlybys(1200, s, pet)
        expect(flybys).toEqual(expect.arrayContaining(scheduleHeadFlybys(1200, s, 'neon-helper-drone')))
        for (let i = 1; i < flybys.length; i += 1) {
          const prev = flybys[i - 1]
          if (prev) expect((flybys[i]?.start ?? 0) - prev.start - prev.duration).toBeLessThanOrEqual(55)
        }
      }
    }
  })

  it('keeps the roam of every flying companion as it was', () => {
    // main 9f28156's roam of this seed (the start and length draws do not depend on where the companion rests).
    const roam = scheduleScreenRoam(1200, 2710938419, 'neon-helper-drone')
    expect(roam).toMatchObject({ start: 264.67650914621373, duration: 11.483129382017069 })
    expect(flying).toHaveLength(21)
    for (const pet of flying) expect(scheduleScreenRoam(1200, 2710938419, pet)).toEqual(roam)
  })

  it('schedules frequent varied head flybys on videos >= 20s and skips +-6s around screen roam', () => {
    const shortFlybys = scheduleHeadFlybys(180, 4242, 'neon-helper-drone')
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
      const roam = scheduleScreenRoam(longSpan, s, 'neon-helper-drone', box)
      if (!roam) throw new Error('Expected screen roam')
      const flybys = scheduleHeadFlybys(longSpan, s, 'neon-helper-drone')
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
      const roam = scheduleScreenRoam(span, s, 'neon-helper-drone', box)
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

      const startSample = evaluateScreenRoam(roam.start + 1e-4, span, s, 'neon-helper-drone', box)
      const endSample = evaluateScreenRoam(roam.start + roam.duration - 1e-4, span, s, 'neon-helper-drone', box)
      expect(startSample?.x).toBeCloseTo(home.x, 3)
      expect(startSample?.y).toBeCloseTo(home.y, 3)
      expect(endSample?.x).toBeCloseTo(home.x, 3)
      expect(endSample?.y).toBeCloseTo(home.y, 3)
      expect(evaluateScreenRoam(roam.start - 0.01, span, s, 'neon-helper-drone', box)).toBeNull()
      expect(evaluateScreenRoam(roam.start + roam.duration + 0.01, span, s, 'neon-helper-drone', box)).toBeNull()
    }
    expect(targets.size).toBeGreaterThan(25)
  })

  it('detaches drone during roam, caps tracking yaw/pitch, yields to coverMouth/exclaim, and syncs preview/export', () => {
    const span = 1000
    const seed = 0x1a2b3c4d
    const roam = scheduleScreenRoam(span, seed, 'neon-helper-drone', box)
    if (!roam) throw new Error('Expected screen roam')
    const mid = roam.start + roam.duration * 0.5
    const a = evaluateDroneEvent(mid, span, seed, 'neon-helper-drone', 0, 0, box)
    const b = evaluateDroneEvent(mid, span, seed, 'neon-helper-drone', 0, 0, box)
    if (!a || !b) throw new Error('Expected active roam sample')
    expect(a).toEqual(b)
    expect(a.kind).toBe('roam')
    expect(a.detached).toBe(true)
    expect(Math.abs(a.yaw)).toBeLessThanOrEqual(DRONE_MAX_TRACK_YAW_DEG)
    expect(Math.abs(a.pitch)).toBeLessThanOrEqual(DRONE_MAX_TRACK_PITCH_DEG)
    expect(evaluateScreenRoam(mid, span, seed, 'wizard-winged-orb', box)).toEqual(evaluateScreenRoam(mid, span, seed, 'neon-helper-drone', box))
    expect(evaluateDroneEvent(mid, span, seed, 'wizard-winged-orb', 0, 0, box)).toEqual(a)

    const settings = { ...defaultAvatarSettings, pet: 'neon-helper-drone' as const, droneSeed: seed }
    const tracked = applyAvatarSettings({ yaw: 20, pitch: 0, roll: 0 }, settings, mid, span, box)
    expect(tracked.droneDetached).toBe(true)
    expect(Math.abs(tracked.yaw ?? 0)).toBeLessThanOrEqual(DRONE_MAX_TRACK_YAW_DEG)

    const covered = applyDroneEvent({ coverMouth: 1, yaw: 5 }, settings, mid, span, box)
    expect(covered.yaw).toBe(5)
    expect(covered.droneDetached).toBe(true)
    const exclaimed = applyDroneEvent({ exclaim: 1, yaw: 5 }, settings, mid, span, box)
    expect(exclaimed.yaw).toBe(5)

    // Head flyby offsets the floating frame on short videos too.
    const flyby = scheduleHeadFlybys(120, seed, 'neon-helper-drone')[0]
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
    for (const pet of ['neon-helper-drone', 'neon-patrol-drone', 'wizard-winged-orb'] as const) {
      const fullCount = sculpt(mesh, cat, { ...neutralPose, pet, droneDetached: false }).count
      const detachedCount = sculpt(mesh, cat, { ...neutralPose, pet, droneDetached: true }).count
      expect(detachedCount).toBeLessThan(fullCount)

      const solo = sculpt(mesh, cat, { ...neutralPose, pet, soloDrone: true, time: 1.5, droneBank: [0.1, -0.05, 0.08] })
      expect(solo.count).toBeGreaterThan(100)
      expect(solo.count).toBeLessThan(detachedCount)
      expect(solo.fur).toBe(0)
      if (pet === 'neon-patrol-drone') expect(solo.count).toBeGreaterThan(solo.opaque)
    }
    // Verify the solo winged orb stays comfortably inside [0..1024] across a full wing-flutter cycle.
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    for (const bank of [[0.26, -0.08, 0.18], [-0.26, 0.08, -0.18]] as const) {
      for (let step = 0; step < 16; step += 1) {
        const time = step * (0.25 / 16)
        const solo = sculpt(mesh, cat, { ...neutralPose, pet: 'wizard-winged-orb', soloDrone: true, time, droneBank: [bank[0], bank[1], bank[2]] })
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

  it('turns the head continuously when its own yaw crosses the tracking limit', () => {
    const settings = { ...defaultAvatarSettings, pet: 'neon-helper-drone' as const, droneSeed: 3633418778 }
    // A tracked roam of this seed turns the head towards the companion here.
    const span = 1200
    const time = 722.588
    expect(Math.abs(evaluateDroneEvent(time, span, settings.droneSeed, settings.pet, 0, 0)?.yaw ?? 0)).toBeGreaterThan(5)
    for (const sign of [1, -1]) {
      const below = applyDroneEvent({ yaw: sign * (DRONE_MAX_TRACK_YAW_DEG - 0.01) }, settings, time, span).yaw ?? 0
      const above = applyDroneEvent({ yaw: sign * (DRONE_MAX_TRACK_YAW_DEG + 0.01) }, settings, time, span).yaw ?? 0
      expect(Math.abs(above - below)).toBeLessThan(0.1)
    }
  })

  it('banks the roaming companion smoothly into and out of its hover', () => {
    const seed = 2710938419
    const span = 1200
    const roam = scheduleScreenRoam(span, seed, 'neon-helper-drone')
    if (!roam) throw new Error('Expected a screen roam')
    let previous: readonly number[] | undefined
    let largestStep = 0
    for (let time = roam.start; time < roam.start + roam.duration; time += 1 / 30) {
      const bank = evaluateScreenRoam(time, span, seed, 'neon-helper-drone')?.bank
      if (!bank) continue
      if (previous) largestStep = Math.max(largestStep, ...bank.map((value, axis) => Math.abs(value - (previous?.[axis] ?? 0))))
      previous = bank
    }
    expect(largestStep).toBeLessThan(0.03)
  })

  it.each([0, 60])('keeps every companion inside the avatar frame on its head flybys at head yaw %i', (yaw) => {
    // At rest the body transform is a shift of 512 in x; companions draw in the body frame only. A cut reaction turns
    // the head by 60 degrees (gaming.ts), which raises the companion's rest point before the flyby lift is added.
    const rest: BodyTransform = (p) => [512 + p[0], p[1], p[2]]
    const span = 300
    const seed = 4242
    const flybys = scheduleHeadFlybys(span, seed, 'neon-helper-drone')
    expect(new Set(flybys.map((f) => f.arc))).toEqual(new Set(['loop', 'left-sweep']))
    const m = new Mesh()
    m.detail = 0.35
    for (const pet of companions) {
      let lo = Infinity
      let hi = -Infinity
      let top = Infinity
      let bottom = -Infinity
      // A companion that drew nothing would pass the bounds, so every sample must draw some of it.
      let empty = 0
      for (const f of flybys) {
        for (let k = 1; k < 16; k += 1) {
          const time = f.start + f.duration * k / 16
          const pose = applyDroneEvent({ ...neutralPose, pet, time, yaw }, { ...defaultAvatarSettings, pet, droneSeed: seed }, time, span)
          const q = { ...neutralPose, ...pose }
          outfit(m.clear(), q, rest, rest, (x, y, dz = 0) => [512 + x, y, dz], false)
          outfit(m, q, rest, rest, (x, y, dz = 0) => [512 + x, y, dz], true)
          let drawn = 0
          for (let i = 0; i < m.count; i += 1) {
            const k = (m.indices[i] ?? 0) * 16
            // The patrol drone's scan beam is light thrown at the cat, not part of the drone.
            if (m.vertices[k + 11] === materials.beam) continue
            drawn += 1
            lo = Math.min(lo, m.vertices[k] ?? 0)
            hi = Math.max(hi, m.vertices[k] ?? 0)
            top = Math.min(top, m.vertices[k + 1] ?? 0)
            bottom = Math.max(bottom, m.vertices[k + 1] ?? 0)
          }
          if (drawn === 0) empty += 1
        }
      }
      expect({ pet, empty, inside: lo >= 0 && hi <= 1024 && top >= 0 && bottom <= 1024 }).toEqual({ pet, empty: 0, inside: true })
    }
  }, 120_000) // The limit only catches hangs: every companion is drawn along its flybys, and companions keep being added.

  // A 600 s overlay at the default 1920x1080 placement: drone seed 1351's roam arced the Helper Drone wholly off the
  // right edge for six frames at 15 fps, and 68 of seeds 0 to 999 took part of its sprite off screen.
  it('keeps the roaming companion sprite on screen', () => {
    const screen = { x: 1 - 0.38 * 9 / 16 - 0.03, y: 0.58, width: 0.38 * 9 / 16, height: 0.38 }
    let off = 0
    for (const seed of [1351, ...Array.from({ length: 1000 }, (_, i) => i)]) {
      const roam = scheduleScreenRoam(600, seed, 'neon-helper-drone', screen)
      if (!roam) throw new Error('Expected a screen roam')
      for (let frame = 0; frame < roam.duration * 15; frame += 1) {
        const s = evaluateScreenRoam(roam.start + (frame + 0.5) / 15, 600, seed, 'neon-helper-drone', screen)
        if (!s) continue
        // The sprite is SOLO_DRONE_FRACTION of the overlay high and square on screen.
        const h = 0.5 * SOLO_DRONE_FRACTION * s.scale * screen.height
        const w = h * 9 / 16
        if (s.x - w < 0 || s.x + w > 1 || s.y - h < 0 || s.y + h > 1) off += 1
      }
    }
    expect(off).toBe(0)
  })

  // A loop flyby swings the companion across the head, from its rest beside the right ear: drone seeds 49 and 6 (45 s)
  // took the Paper Plane through the ear (review frames 387 and 440 at 24 fps).
  it('flies a companion across the head in front of the ears, not through them', () => {
    const cat = dummyCat()
    const m = new Mesh()
    m.detail = 0.42
    const pet = 'alley-paper-plane' as const
    let hidden = 0
    for (const seed of [49, 6]) {
      const plan = scheduleHeadFlybys(45, seed, 'alley-paper-plane')[0]
      if (plan?.arc !== 'loop') throw new Error('expected a loop flyby')
      // The first 30 % of the loop carries it from its rest across the ear and the brow; every third frame.
      for (let frame = Math.ceil(plan.start * 24); frame < (plan.start + 0.3 * plan.duration) * 24; frame += 3) {
        const time = frame / 24
        const pose = applyDroneEvent({ ...neutralPose, pet, time }, { ...defaultAvatarSettings, pet, droneSeed: seed }, time, 45)
        hidden += paperBehindSkin(sculpt(m, cat, { ...neutralPose, ...pose, desk: 'none' }))
      }
    }
    expect(hidden).toBe(0)
  })

  // A hat reaches further forward than the ears: the Straw Hat's brim cut the Paper Plane's tail at its rest (head turned
  // 25 degrees), and the Santa Hat's bobble and the brim took the plane in on its flight across the head (drone seeds
  // 301 and 49, 45 s), until a worn hat brought the pet PET_HAT_DEPTH nearer.
  it('keeps a pet in front of a worn hat at rest and across the head', () => {
    const cat = dummyCat()
    const m = new Mesh()
    m.detail = 0.42
    const pet = 'alley-paper-plane' as const
    const poses: Partial<AvatarPose>[] = [-25, 25].map((yaw) => ({ pet, hat: 'alley-straw-hat', yaw }))
    for (const [hat, seed] of [['santa', 301], ['alley-straw-hat', 49]] as const) {
      const plan = scheduleHeadFlybys(45, seed, pet)[0]
      if (!plan) throw new Error('expected a flyby')
      const settings = { ...defaultAvatarSettings, hat, pet, droneSeed: seed }
      for (let frame = Math.ceil(plan.start * 24); frame < (plan.start + plan.duration) * 24; frame += 3) {
        poses.push(applyDroneEvent({ ...neutralPose, hat, pet, time: frame / 24 }, settings, frame / 24, 45))
      }
    }
    let before = 0
    let after = 0
    for (const pose of poses) {
      const [x, y, z] = pose.droneOffset ?? [0, 0, 0]
      // The depth it had before, PET_HAT_DEPTH further back, only until one pose shows the check sees the clipping.
      if (before === 0) before = paperBehindSkin(sculpt(m, cat, { ...neutralPose, ...pose, droneOffset: [x, y, z - PET_HAT_DEPTH], desk: 'none' }), true)
      after += paperBehindSkin(sculpt(m, cat, { ...neutralPose, ...pose, desk: 'none' }), true)
    }
    expect(before).toBeGreaterThan(0)
    expect(after).toBe(0)
  })

  it('starts and ends a screen roam where the attached companion rests', () => {
    // At rest (no turn, breath, bounce or follow) character.ts's body transform is a shift of 512 in x.
    const restBody: BodyTransform = (p) => [512 + p[0], p[1], p[2]]
    const [x, y] = floatingFrame({ ...neutralPose, pet: 'neon-helper-drone', time: 0 }, restBody).center
    const home = droneHomeScreenPoint({ x: 0, y: 0, width: 1024, height: 1024 })
    expect(home.x).toBeCloseTo(x, 0)
    expect(home.y).toBeCloseTo(y, 0)
  })
})

describe('Search drone catches', () => {
  it('come about every three minutes, never in the first 90 s, clear of every flight, the same for a seed', () => {
    const hour = 3600
    let count = 0
    for (const pet of ['neon-patrol-drone', 'neon-helper-drone'] as const) {
      for (let seed = 0; seed < 1000; seed += 1) {
        const starts = scheduleDroneCatches(hour, seed, pet)
        const roam = scheduleScreenRoam(hour, seed, pet)
        const busy = scheduleHeadFlybys(hour, seed, pet).map((f) => [f.start - 1, f.start + f.duration + 1])
        if (roam) busy.push([roam.start - 6, roam.start + roam.duration + 6])
        count += starts.length
        expect(starts[0] ?? 90).toBeGreaterThanOrEqual(90)
        starts.forEach((start, i) => {
          expect((start - 90) % 180).toBeLessThan(60)
          expect(start + DRONE_CATCH_SECONDS).toBeLessThanOrEqual(hour)
          expect(busy.filter(([a = 0, b = 0]) => start + DRONE_CATCH_SECONDS > a && start < b)).toEqual([])
          if (i > 0) expect(start - (starts[i - 1] ?? 0)).toBeGreaterThan(120)
          if (i > 0) expect(start - (starts[i - 1] ?? 0)).toBeLessThan(240)
        })
      }
    }
    expect(count / 2000).toBeGreaterThan(19.5)
    expect(count / 2000).toBeLessThanOrEqual(20)
    expect(scheduleDroneCatches(900, 7, 'neon-helper-drone')).toEqual(scheduleDroneCatches(900, 7, 'neon-helper-drone'))
    for (const [span, seed, pet] of [[900, undefined, 'neon-patrol-drone'], [900, Number.NaN, 'neon-patrol-drone'],
      [Number.NaN, 7, 'neon-patrol-drone'], [92, 7, 'neon-patrol-drone'], [900, 7, 'neon-jellyfish']] as const) {
      expect(scheduleDroneCatches(span, seed, pet)).toEqual([])
    }
  }, 60_000) // The limit only catches hangs: an hour of catches, flybys and roams for 2000 seeds took 3 to 4 s alone.

  it('put the running catch on the pose, with one squint against the red light, and leave every other frame alone', () => {
    const settings = { ...defaultAvatarSettings, pet: 'neon-patrol-drone' as const, droneSeed: 7 }
    const span = 600
    const starts = scheduleDroneCatches(span, 7, settings.pet)
    const start = starts[0] ?? Number.NaN
    const at = (time: number): Partial<AvatarPose> => applyDroneEvent({ ...neutralPose, time }, settings, time, span)
    for (let time = 0; time < span; time += 0.25) {
      const pose: Partial<AvatarPose> = { ...neutralPose, time }
      const on = starts.some((s) => time > s && time < s + DRONE_CATCH_SECONDS)
      if (!on && !evaluateDroneEvent(time, span, 7, settings.pet)) expect(applyDroneEvent(pose, settings, time, span)).toBe(pose)
      if (on) expect(at(time).droneCatch).toBeGreaterThan(0)
    }
    expect([start, start + DRONE_CATCH_SECONDS].map((time) => at(time).droneCatch)).toEqual([undefined, undefined])
    expect(at(start + 1).droneCatch).toBeCloseTo(1, 9)
    // The camera-flash row 0.73 s in: pupils narrow to -0.5 and the lids close by 0.3 at most, once.
    const pupils = Array.from({ length: 87 }, (_, k) => at(start + k / 30).pupil ?? 0)
    expect(Math.min(...pupils)).toBeCloseTo(-0.5, 6)
    expect(pupils.filter((p, k) => p < 0 && (pupils[k - 1] ?? 0) === 0)).toHaveLength(1)
    expect(Math.max(...Array.from({ length: 87 }, (_, k) => at(start + k / 30).blinkL ?? 0))).toBeCloseTo(0.3, 6)
  })

  it('caches immutable flyby and catch schedules across repeated idle-frame evaluations', () => {
    const f1 = scheduleHeadFlybys(3600, 12345, 'neon-patrol-drone')
    const f2 = scheduleHeadFlybys(3600, 12345, 'neon-patrol-drone')
    expect(f2).toBe(f1)
    expect(Object.isFrozen(f1)).toBe(true)
    const c1 = scheduleDroneCatches(3600, 12345, 'neon-patrol-drone')
    const c2 = scheduleDroneCatches(3600, 12345, 'neon-patrol-drone')
    expect(c2).toBe(c1)
    expect(Object.isFrozen(c1)).toBe(true)
  })
})
