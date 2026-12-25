import { describe, expect, it } from 'vitest'
import { avatarGlasses, avatarHats, avatarNeckwear, avatarPets, defaultAvatarSettings } from '@shared/avatar-types'
import { DRONE_CATCH_SECONDS, scheduleScreenRoam } from './drone-event'
import { Mesh } from './mesh'
import { outfit } from './outfit'
import { neutralPose } from './profiles'
import { applyAvatarSettings } from './speech'
import type { AvatarPose, Transform3, Vec3 } from './types'
import { sculptSuite } from '../../../../tests/sculpt-suite'

// Items whose light reaches the cat, its other items and the desk (ItemContext.light). With none of them worn every
// light is zero: the shader then skips them and draws the frame exactly as before.
const lit = new Set<string>([
  'gold-bowtie',
  'star',
  'party',
  'antlers',
  'witch',
  'angel-halo', 'demon-horns', 'demon-collar',
  'demon-wings-collar', 'bat-bowtie', 'circus-pompom-collar', 'circus-giant-bowtie',
  'circus-mini-top-hat', 'circus-flower-bowler', 'cyber-hud', 'circus-dot-ruff',
  'christmas-reindeer-nose',
  'halloween-little-ghost',
  'new-year-midnight-clock',
  'christmas-string-lights-scarf',
  'christmas-snow-globe',
  'new-year-sparkler-headband',
  'neon-jellyfish', 'school-jack-o-lantern', 'school-candle-crown', 'school-brow-lamp', 'neon-outline-bow', 'school-vial-pendant',
  'alley-safety-collar', 'school-moon-circlet', 'school-comet-cap', 'school-star-chart-hat',
  'neon-vending-cube',
  'neon-magnet-bot',
  'neon-light-koi', 'neon-cube-swarm',
  'neon-glow-loop', 'neon-fibre-ruff', 'neon-tick-cap', 'neon-fin-strip', 'neon-ticker-collar', 'neon-hex-tag',
  'school-book-moth',
  'neon-lantern-bug',
  'neon-umbrella-bot',
  'school-scry-eyepiece',
  'school-moon-lariat',
  'school-wisp',
  'school-star-motes',
  'school-candle-stub',
  'alley-firefly-trio',
  'alley-rain-cloud',
  'wizard-winged-orb',
  'neon-patrol-drone',
  'neon-helper-drone',
  'school-cloud-tip-hat',
  'alley-harness-pack',
  'neon-loading-ring', 'neon-headlamp', 'neon-band-visor', 'neon-scanline-visor', 'neon-tube-rims', 'neon-pixel-beanie'
])

const m = new Mesh()
const head: Transform3 = (p) => [512 + p[0], p[1], p[2]]
const body = (p: Vec3): Vec3 => [512 + p[0], p[1], p[2]]
const surface = (x: number, y: number, dz = 0): Vec3 => [512 + x, y, 160 + dz]

function lights(pose: Partial<AvatarPose>): Float32Array {
  m.clear().detail = 0.42
  const q: AvatarPose = { ...neutralPose, time: 1.25, ...pose }
  outfit(m, q, head, body, surface, false)
  outfit(m, q, head, body, surface, true)
  return m.lights
}

const power = (l: Float32Array, slot: number): number => l[8 * slot + 7] ?? 0

describe('item lights', sculptSuite, () => {
  it('come only from lit items, one in the slot each is worn in', () => {
    expect([...lights({})].every((v) => v === 0)).toBe(true)
    // At 2.25 s the Rain Cloud strikes; between strikes it casts nothing.
    expect(power(lights({ pet: 'alley-rain-cloud' }), 3)).toBe(0)
    const slots = [[0, 'hat', avatarHats], [1, 'glasses', avatarGlasses], [2, 'neckwear', avatarNeckwear], [3, 'pet', avatarPets]] as const
    for (const [slot, key, ids] of slots) {
      for (const id of ids) {
        const l = lights({ [key]: id, time: 2.25 })
        const cast = [0, 1, 2, 3].filter((s) => power(l, s) > 0)
        expect([id, cast]).toEqual([id, lit.has(id) ? [slot] : []])
        if (lit.has(id)) expect([...l.subarray(8 * slot + 3, 8 * slot + 8)].every((v) => Number.isFinite(v) && v > 0)).toBe(true)
      }
    }
  })

  it('pulse with the harness dock indicator at the chest buckle', () => {
    const charge = (time: number) => power(lights({ neckwear: 'alley-harness-pack', time }), 2)
    expect(charge(5)).toBe(0)
    expect(charge(6)).toBeCloseTo(2.8, 5)
    expect(charge(16)).toBe(charge(6))
  })

  // A catch from 0 s, where the ray points away: it locks on, deepens to red and pulses at most 3 times a second.
  it.each([['neon-patrol-drone', 2.7], ['neon-helper-drone', 2.1]] as const)('lock %s on the cat on a catch and pulse red twice', (pet, most) => {
    const at = (droneCatch?: number): Float32Array => lights({ pet, time: 0, droneCatch }).slice()
    // Both ends are the ordinary sweep, to the byte.
    expect([at(0), at(DRONE_CATCH_SECONDS)]).toEqual([at(), at()])
    for (const fps of [24, 30, 60, 120]) {
      const p = Array.from({ length: Math.ceil(DRONE_CATCH_SECONDS * fps) }, (_, k) => power(at(k / fps), 3))
      expect(p.every((v) => Number.isFinite(v) && v > 0 && v <= most)).toBe(true)
      const peaks = p.flatMap((v, k) => (v > (p[k - 1] ?? Infinity) && v > (p[k + 1] ?? Infinity) ? [k / fps] : []))
      expect(peaks.map((t) => Math.round(t * 10) / 10), `${fps} fps`).toEqual([0.9, 1.4])
    }
    // Red at the pulse: the red channel leads green and blue.
    const [r = 0, g = 0, b = 0] = at(0.92).subarray(8 * 3 + 4, 8 * 3 + 7)
    expect(r).toBeGreaterThan(3 * Math.max(g, b))
  })

  it('come from all four slots at once', () => {
    const l = lights({ hat: 'school-star-chart-hat', glasses: 'school-scry-eyepiece', neckwear: 'school-moon-lariat', pet: 'school-wisp', time: 2.25 })
    expect([0, 1, 2, 3].map((s) => power(l, s) > 0)).toEqual([true, true, true, true])
  })

  it('ride with the pet and keep its rhythm', () => {
    const rest = lights({ pet: 'neon-jellyfish' })
    const moved = lights({ pet: 'neon-jellyfish', droneOffset: [-240, -40, 150] })
    const at = (l: Float32Array, i: number): number => l[8 * 3 + i] ?? 0
    const miss = [-240, -40, 150].map((v, i) => Math.abs(at(moved, i) - at(rest, i) - v))
    expect(Math.max(...miss)).toBeLessThan(1e-3)
    // The bell pulses twice a loop: brightest at 1.25 s, dimmest at 3.75 s.
    expect(power(lights({ pet: 'neon-jellyfish', time: 1.25 }), 3)).toBeCloseTo(1.7, 5)
    expect(power(lights({ pet: 'neon-jellyfish', time: 3.75 }), 3)).toBeCloseTo(0.5, 5)
  })

  it('leave the cat with a roaming pet, with no step at either end', () => {
    // The jellyfish keeps near the cat, so a flying pet gives the roam; its share of the light (droneLight) applies to
    // any lit pet.
    const settings = { ...defaultAvatarSettings, pet: 'neon-helper-drone' as const, droneSeed: 7 }
    const span = 900
    const roam = scheduleScreenRoam(span, settings.droneSeed, settings.pet)
    if (!roam) throw new Error('expected a roam')
    const share = (t: number): number => {
      const q = applyAvatarSettings({}, settings, t, span)
      return q.droneDetached ? q.droneLight ?? 0 : 1
    }
    // One 25 Hz frame either side of each end changes it by under 2 %.
    for (const edge of [roam.start, roam.start + roam.duration]) {
      expect(Math.abs(share(edge - 0.04) - share(edge + 0.04))).toBeLessThan(0.02)
    }
    expect(share(roam.start + roam.duration / 2)).toBe(0)
    // The roaming overlay draws the pet: only its share of the light stays on the cat.
    const half = lights({ pet: 'neon-jellyfish', droneDetached: true, droneLight: 0.5 })
    expect(m.n).toBe(0)
    expect(power(half, 3)).toBeCloseTo(0.85, 5)
    expect([...lights({ pet: 'neon-jellyfish', droneDetached: true })].every((v) => v === 0)).toBe(true)
  })
})
