import { describe, expect, it } from 'vitest'
import { avatarHats, avatarNeckwear, avatarPets, defaultAvatarSettings } from '@shared/avatar-types'
import { avatarItemFit } from '@shared/avatar-items'
import { sculpt } from './character'
import { applyDroneEvent, evaluateDroneEvent, scheduleHeadFlybys } from './drone-event'
import {
  browBare, floatingFrame, hatFrame, hatMotionScale, isFloating, isPack, knotFrame, softLimit, SOLO_DRONE_FRACTION, swing
} from './fit'
import { Mesh, rgb } from './mesh'
import { outfit } from './outfit'
import { analyzeCatPhoto } from './photo'
import { wigItems } from './wigs'
import { neutralPose } from './profiles'
import type { AvatarPose, ItemContext, Transform3, Vec3 } from './types'
import { sculptSuite } from '../../../../tests/sculpt-suite'

describe('item fit', sculptSuite, () => {
  it('keeps the brow bare under a clown nose but not under glasses or an eye patch', () => {
    expect(browBare('none')).toBe(true)
    expect(browBare('circus-red-nose')).toBe(true)
    expect(browBare('circus-nose-cheeks')).toBe(true)
    expect(browBare('alley-heart-lenses')).toBe(false)
    expect(browBare('pirate-black-patch')).toBe(false)
  })

  // The knot hangs at the throat: a talking cat's chin moved down over it (straight on and in the 15 degree talk view)
  // until the bow followed the jaw. Guard hairs (material 8) are thin strands, not cover.
  it('keeps the giant bow knot clear of the chin of a wide-open mouth', () => {
    const data = new Uint8ClampedArray(96 * 96 * 4)
    for (let i = 0; i < data.length; i += 4) data.set([60, 60, 64, 255], i)
    const cat = analyzeCatPhoto({ width: 96, height: 96, data })
    for (const yaw of [0, 15]) {
      const m = new Mesh()
      m.detail = 0.42
      sculpt(m, cat, { hat: 'none', glasses: 'none', neckwear: 'circus-giant-bowtie', desk: 'none', open: 0.85, yaw, time: 2.5 })
      const v = m.vertices
      const at = (i: number): [number, number, number] => [v[i * 16] ?? 0, v[i * 16 + 1] ?? 0, v[i * 16 + 2] ?? 0]
      const inked = (i: number, hex: string): boolean => rgb(hex).every((c, k) => Math.abs((v[i * 16 + 8 + k] ?? 0) - c) < 1e-6)
      // Knot ribbon red and wing yellow of palette C1.
      const knot: [number, number, number][] = []
      const cover: [number, number, number][] = []
      for (let i = 0; i < m.n; i += 1) {
        if (inked(i, '#d8232f')) knot.push(at(i))
        else if (!inked(i, '#f5c02c') && v[i * 16 + 11] !== 8) cover.push(at(i))
      }
      // The knot's front face, without the rim ring where it meets the chest.
      const mid = knot.reduce((s, p) => s + p[2], 0) / knot.length
      const face = knot.filter((p) => p[2] > mid + 3)
      const hidden = face.filter((p) => cover.some((c) => (c[0] - p[0]) ** 2 + (c[1] - p[1]) ** 2 < 36 && c[2] > p[2]))
      expect(face.length).toBeGreaterThan(20)
      expect(hidden.length, `yaw ${yaw}`).toBe(0)
    }
  })
})

const head: Transform3 = (p) => [512 + p[0], p[1], p[2]]
const body = (p: Vec3): Vec3 => [512 + p[0], p[1], p[2]]
const surface = (x: number, y: number, dz = 0): Vec3 => [512 + x, y, 160 + dz]
const frameContext = (q: AvatarPose): ItemContext => ({ m: new Mesh(), q, head, body, surface, glass: false, light: () => undefined })
function flatCat() {
  const data = new Uint8ClampedArray(96 * 96 * 4)
  for (let i = 0; i < data.length; i += 4) data.set([160, 120, 90, 255], i)
  return analyzeCatPhoto({ width: 96, height: 96, data })
}

describe('hat motion channels', sculptSuite, () => {
  const q = { ...neutralPose, roll: 4, bounce: 0.3 }

  it('keeps a resting hat on exactly the plain mount', () => {
    const mount = hatFrame(frameContext(q))
    for (const p of [[0, 128, 25], [130, 267, 64], [-77.3, 262.9, 18.1]] as Vec3[]) {
      expect(mount(p)).toEqual(head([p[0] + q.roll * 0.25, p[1] - 0.9 * (290 - p[1]) * 0.004, p[2]]))
    }
  })

  it('tilts about the low band edge and lifts with hatBob', () => {
    const at = (extra: Partial<AvatarPose>): Transform3 => hatFrame(frameContext({ ...q, bounce: 0, ...extra }))
    const tilted = at({ hatTilt: 8 })
    const rest = at({})
    expect(tilted([110, 268, 0])[1]).toBeCloseTo(rest([110, 268, 0])[1])
    expect(tilted([-110, 268, 0])[1]).toBeLessThan(rest([-110, 268, 0])[1] - 20)
    expect(at({ hatBob: 1 })([0, 200, 0])[1]).toBeCloseTo(rest([0, 200, 0])[1] - 9)
    expect(at({ hatTilt: 90 })([-110, 268, 0])).toEqual(at({ hatTilt: 12 })([-110, 268, 0]))
  })

  it('keeps tall hats inside the canvas when a hat tilt runs during a full yawn', () => {
    const cat = flatCat()
    const pose = { hat: 'antlers', neckwear: 'none', yawn: 1, breath: 0.91, pitch: -8.4, yaw: -15.06208, roll: -2, hatTilt: -4 } as const
    for (const detail of [0.5, 0.42]) {
      const m = new Mesh()
      m.detail = detail
      sculpt(m, cat, pose)
      const ys = Array.from({ length: m.n }, (_, i) => m.vertices[i * 16 + 1] ?? Number.NaN)
      expect(ys.every(Number.isFinite)).toBe(true)
      expect(Math.min(...ys)).toBeGreaterThanOrEqual(0)
    }
  })

  it('tilts the contact shade under the band with the hat', () => {
    const cat = flatCat()
    // The second occluder is the worn hat's band: [ax, ay, az, radius, bx, by, bz, strength].
    const band = (hatTilt: number): number[] => {
      const m = new Mesh()
      m.detail = 0.42
      sculpt(m, cat, { hat: 'crown', neckwear: 'none', hatTilt })
      return Array.from(m.occluders.slice(8, 16))
    }
    const rest = band(0)
    const tilted = band(6)
    expect(rest[7]).toBeCloseTo(0.8)
    // The low side's end is 10 units past the pivot: it hardly moves; the other end lifts with the brim.
    expect(tilted[1] ?? 0).toBeLessThan((rest[1] ?? 0) - 20)
    expect(Math.abs((tilted[5] ?? 0) - (rest[5] ?? 0))).toBeLessThan(2)
  })
})

describe('neckwear swing', () => {
  it('keeps every point exact at rest and swings the hanging end about the knot', () => {
    const rest = swing(0, 0, 0)
    for (const p of [[3.3, 116.7], [-22.1, 0.4], [0, 0]] as [number, number][]) expect(rest(p[0], p[1])).toEqual(p)
    const [x, y] = swing(10, 0, 0)(0, 116)
    expect(x).toBeCloseTo(-116 * Math.sin(Math.PI / 18))
    expect(y).toBeCloseTo(116 * Math.cos(Math.PI / 18))
    expect(swing(Number.NaN, 0, 0)(5, 6)).toEqual([5, 6])
  })

  it('leaves the knot frame exact at rest', () => {
    const q = { ...neutralPose, follow: 3, roll: -5, bounce: 0.4 }
    const knot = knotFrame(frameContext(q))
    for (const [x, y, z] of [[0, 116, 34], [-18.4, 3.1, 30]] as Vec3[]) {
      expect(knot([x, y, z])).toEqual(body([x + q.follow * 0.66, y + 586 - 1.2 + x * q.roll * 0.004, z + 174 + 1.2]))
    }
  })
})

// Every worn hat reads the hat channels through hatFrame; floating and companion hats and the halo have their own
// frames and motion rows. Every neck piece that hangs or frills follows clothSway (knotFrame, hangingP or a
// ruffle); wings, packs and rigid bands hug the body.
const rigidNeckwear = [
  'angel-wings', 'angel-light-wings', 'demon-wings', 'demon-collar', 'demon-wings-collar', 'alley-safety-collar',
  'neon-ticker-collar', 'school-knot-cord', 'school-quartz-choker', 'school-wax-collar', 'circus-pompom-collar'
]
function itemMesh(pose: Partial<AvatarPose>): Float32Array {
  const m = new Mesh()
  m.detail = 0.3
  outfit(m, { ...neutralPose, ...pose }, head, body, surface, false)
  outfit(m, { ...neutralPose, ...pose }, head, body, surface, true)
  return m.vertices.slice(0, m.n * 16)
}
function moves(item: Partial<AvatarPose>, motion: Partial<AvatarPose>): boolean {
  const rest = itemMesh(item)
  const moved = itemMesh({ ...item, ...motion })
  return moved.every(Number.isFinite) && (rest.length !== moved.length || rest.some((v, i) => v !== moved[i]))
}

describe('item motion coverage', () => {
  it('moves every worn hat with hatTilt and every hanging neck piece with clothSway', () => {
    const hats = avatarHats.filter((hat) => hat !== 'none' && !moves({ hat }, { hatTilt: 8, hatBob: 0.5 }))
    // Some floating halos ride hatFrame and so move too.
    expect(hats.filter((id) => !isFloating(id) && id !== 'angel-halo')).toEqual([])
    expect(avatarNeckwear.filter((neckwear) => neckwear !== 'none' && !moves({ neckwear }, { clothSway: 10 })))
      .toEqual(avatarNeckwear.filter((id) => isPack(id) || rigidNeckwear.includes(id)))
  }, 60_000)

  it('glints every framed lens with glint, but not the visor', () => {
    const lenses = ['school-horn-rectangles', 'alley-taped-browline', 'alley-heart-lenses', 'school-honeycomb-rims'] as const
    for (const glasses of lenses) expect(moves({ glasses }, { glint: 0.5 })).toBe(true)
    expect(moves({ glasses: 'neon-scanline-visor' }, { glint: 0.5 })).toBe(false)
  }, 60_000)

  it('beats exactly the four wings with wingFlap', () => {
    const wings = ['angel-wings', 'angel-light-wings', 'demon-wings', 'demon-wings-collar']
    expect(avatarNeckwear.filter((neckwear) => neckwear !== 'none' && moves({ neckwear }, { wingFlap: 1 }))).toEqual(wings)
    expect(avatarHats.filter((hat) => hat !== 'none' && moves({ hat }, { wingFlap: 1 }))).toEqual([])
  }, 60_000)

  it('never lifts a fitted cap or a wig and tilts them least', () => {
    const hugging = avatarHats.filter((hat) => hatMotionScale(hat)[1] === 0)
    expect(hugging).toEqual(avatarHats.filter((hat) => avatarItemFit(hat) === 'fitted' || hat in wigItems))
    expect(hugging.filter((hat) => moves({ hat }, { hatBob: 1 }))).toEqual([])
    expect(hatMotionScale('circus-rainbow-wig')).toEqual([0.2, 0])
    expect(hatMotionScale('beanie')).toEqual([0.25, 0])
    expect(hatMotionScale('witch')).toEqual([0.6, 1.2])
    expect(hatMotionScale('angel-halo')).toEqual([0.5, 1.5])
    expect(hatMotionScale('circus-mini-top-hat')).toEqual([1, 1])
  }, 60_000)
})

describe('companion reach', () => {
  // A body far to the right puts the companion on its clamped centre: the case of a turned head at full droneX.
  const right = (p: Vec3): Vec3 => [912 + p[0], p[1], p[2]]

  // The second half of a loop flyby swings the companion back out to that bound, banked: drone seed 49's first flyby
  // (45 s) took the Paper Plane's wing tip to x 1035.6 (review frame 430 at 24 fps).
  it('keeps every companion inside the 1024-unit frame at its farthest reach, through its whole animation', () => {
    const loop = scheduleHeadFlybys(45, 49, 'alley-paper-plane')[0]
    if (loop?.arc !== 'loop') throw new Error('expected a loop flyby')
    const m = new Mesh()
    m.detail = 0.3
    for (const pet of avatarPets.filter((id) => id !== 'none')) {
      const flyby = Array.from({ length: 48 }, (_, i): Partial<AvatarPose> => {
        const time = loop.start + loop.duration * (0.5 + i / 96)
        return applyDroneEvent({ ...neutralPose, pet, time }, { ...defaultAvatarSettings, pet, droneSeed: 49 }, time, 45)
      })
      const still = Array.from({ length: 20 }, (_, i) => ({ yaw: 30, droneX: 40, droneY: -30, time: i / 2 }))
      let far = 0
      for (const pose of [...still, ...flyby]) {
        const q = { ...neutralPose, ...pose, pet }
        outfit(m.clear(), q, head, right, surface, false)
        outfit(m, q, head, right, surface, true)
        for (let i = 0; i < m.n; i += 1) far = Math.max(far, m.vertices[i * 16] ?? 0)
      }
      expect(far, pet).toBeLessThanOrEqual(1024)
    }
  }, 60_000)

  // Drone seed 23's second flyby on a 120 s overlay is a loop lifting 109 units, 25 more than the room above the rest.
  it('rounds a high flyby off short of the top bound instead of gliding flat along it', () => {
    const plan = scheduleHeadFlybys(120, 23, 'neon-jellyfish')[1]
    if (plan?.arc !== 'loop') throw new Error('expected the 109-unit loop')
    const ys: number[] = []
    for (let frame = 0; frame <= plan.duration * 30; frame += 1) {
      const time = plan.start + frame / 30
      const event = evaluateDroneEvent(time, 120, 23, 'neon-jellyfish')
      const q = { ...neutralPose, pet: 'neon-jellyfish' as const, time, droneOffset: event?.offset, droneBank: event?.bank }
      ys.push(floatingFrame(q, body).center[1])
    }
    const steps = (v: number[]): number[] => v.slice(1).map((value, i) => value - (v[i] ?? 0))
    const dy = steps(ys)
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(136)
    // A hard bound held the centre still for 37 frames; a rounded peak moves every frame and turns once.
    expect(dy.filter((step) => step === 0)).toHaveLength(0)
    expect(dy.slice(1).filter((step, i) => Math.sign(step) !== Math.sign(dy[i] ?? 0))).toHaveLength(1)
    // No sudden stop where the path meets the bound (2.2 units per frame there): the speed eases off instead.
    expect(Math.max(...steps(dy).map(Math.abs))).toBeLessThan(1)
    // A path that stays 16 units inside the bound keeps its exact values.
    expect([softLimit(152, 136, 16), softLimit(882, 898, -16), softLimit(-1e9, 136, 16)]).toEqual([152, 882, 136])
  })

  // A roaming companion is a sprite SOLO_DRONE_FRACTION of the overlay high, drawn from its own 1024-unit canvas.
  it('draws a roaming companion at the size it has when attached', () => {
    const unit = (q: AvatarPose): number => {
      const { xf } = floatingFrame(q, body)
      const [a, b] = [xf([0, 0, 0]), xf([10, 0, 0])]
      return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) / 10
    }
    expect(unit({ ...neutralPose, soloDrone: true }) * SOLO_DRONE_FRACTION).toBeCloseTo(unit(neutralPose), 6)
  })
})
