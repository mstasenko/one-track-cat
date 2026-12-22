import { angelHalo, angelLightWings, angelWings, demonCollar, demonHorns, demonWings } from './celestial'
import { seasonalHat, scarf, bat } from './seasonal'
import { smartGlasses } from './cyber'
import { drawNewEyewear } from './eyewear'
import { b12Drone, goldenSnitch, sentinelDrone } from './companions'
import { isDroneCompanion } from './drone-event'
import { strayDefluxor, strayHarness } from './stray-pack'
import { momoHat, outsiderBandana, paperBag } from './stray'
import { beanieHouse, houseBeanie, houses, houseScarf, houseTie, ravenclawDiadem, scarfHouse, tieHouse } from './hogwarts'
import { dye, gold, brass, thread, sparkle, pom, seam, cushion } from './tailoring'
import { cos, sin, abs, max, tau, PI, profile, smooth, mix, add, elem, type Mesh } from './mesh'
import type { AvatarPose, BodyTransform, SurfaceFn, Transform3, Vec2, Vec3, Vec4 } from './types'

const ink = dye('#231d26', 23)
const ruby = dye('#ae1131', 18)
const red = dye('#e61f39', 18)
const wool = dye('#17787c', 6)
const band = dye('#259493', 6)
const navy = dye('#2f466b', 19)
const cap: readonly (readonly number[])[] = [[0, 2, 2], [0.1, 48, 51], [0.36, 93, 93], [0.71, 108, 111], [1, 112, 120]]

function lensPoint(s: number, a: number, r: number, bounce: number, sun: boolean, star: boolean, wizard: boolean): Vec3 {
  if (star) {
    const t = 10 * a / tau
    const i = Math.floor(t)
    const corner = (j: number): Vec2 => {
      const h = (j % 2 ? 47 : 80) * r
      return [h * sin(j * PI / 5), -h * cos(j * PI / 5)]
    }
    const p = corner(i)
    const b = corner(i + 1)
    const x = mix(p[0], b[0], t - i)
    const y = mix(p[1], b[1], t - i)
    return [s * (83 + x), 368 + y + bounce, 221 - x * 0.23 - 6 * r * r + 26 * smooth(12, 65, y) * smooth(12, -46, x)]
  }
  const x = cos(a) * r
  const y = sin(a) * r
  const X = sun ? x * (1 + 0.26 * y * y) : x
  const Y = sun ? y * (0.82 + 0.23 * x * x) : y
  // Cant the lower rim forward over the rising whisker pad. Lens,
  // wire, and inlay must share this offset all the way to the edge.
  const clearance = 14 * smooth(0.03, 0.76, Y) * smooth(0.48, -0.22, X)
  return [s * (83 + X * (wizard ? 58 : 61)), 367 + Y * 58 + bounce, 215 - X * 15 - r * r * 9 + clearance]
}

function glassesSide(
  m: Mesh, s: number, head: Transform3, bounce: number,
  sun: boolean, star: boolean, wizard: boolean, frame: Vec4, glassColor: Vec4, glass: boolean
): void {
  const lens = (a: number, r = 1): Vec3 => lensPoint(s, a, r, bounce, sun, star, wizard)
  if (glass) {
    m.grid(star ? 80 : 64, 10, (u, v) => {
      const r = v + 0.0001
      const a = tau * u
      m.point(head(lens(a, r)), [s * r * (star ? sin(a) : cos(a)), r * (star ? -cos(a) : sin(a))], glassColor)
    }, s > 0)
    return
  }
  m.tube((u) => head(lens(tau * u)), sun ? 7 : star ? 5.8 : wizard ? 4.1 : 3.9, frame, star ? 80 : 64)
  if (wizard || sun) m.tube((u) => head(add(lens(tau * u, 0.967), [0, 0, 3])), 1.05, sun ? brass : gold, 64, 5)
  const [x, y, z] = lens(star ? tau / 5 : -0.11)
  const temple = (u: number): Vec3 => head([x + s * (181 - abs(x)) * sin(u * PI / 2) - 7 * u ** 8, y - 38 * u + 10 * u ** 4, z - u * 196])
  m.tube(temple, sun ? 6 : 3.7, frame, 23)
  cushion(m, head, [x, y, z], [9, 7, 6], frame, 0.37, 6)
  m.oval([x, y, z + 6], [3.4, 3.4, 2], gold, head, 6)
  if (!star) {
    m.tube((u) => head([s * (24 - u * 6), 372 + u * 15 + bounce, 222 - 20 * u]), 2, frame, 12, 5)
    m.oval([s * 18, 387 + bounce, 201], [5, 10, 6], dye('#af8e66', 23), head, 7)
  }
}

function glasses(m: Mesh, q: AvatarPose, head: Transform3, surface: SurfaceFn, glass: boolean): void {
  if (q.glasses === 'cyber-hud') {
    smartGlasses(m, q, head, glass)
    return
  }
  if (drawNewEyewear(m, q, head, glass)) return
  const bounce = q.bounce * 3
  const sun = q.glasses === 'shades'
  const star = q.glasses === 'star'
  const wizard = q.glasses === 'wizard-round'
  const frame = sun ? ink : wizard ? brass : gold
  const glassColor = dye(sun ? '#0b142e' : '#7099a6', 5)
  for (const s of [-1, 1]) glassesSide(m, s, head, bounce, sun, star, wizard, frame, glassColor, glass)
  if (glass) return
  m.tube((u) => head([(u - 0.5) * (star ? 72 : wizard ? 55 : 48), 364 - 12 * sin(PI * u) + bounce, (star ? 228 : 222) + 4 * sin(PI * u)]), 4, frame)
  if (wizard) {
    // A tapered bronze inlay follows the rise of the brow.
    const bolt: readonly Vec2[] = [[53, 264], [32, 288], [49, 286], [30, 314]]
    const zero: Vec2 = [0, 0]
    for (let i = 0; i < 3; i += 1) {
      const [x, y] = elem(bolt, i, zero)
      const [X, Y] = elem(bolt, i + 1, zero)
      m.tube((t) => surface(mix(x, X, t), mix(y, Y, t), 4), (t) => (i === 2 ? 4.3 - 3.6 * t : i === 0 ? 2 + 2 * t : 3.6), dye('#e39850', 7), 8, 7)
    }
  }
}

function casual(m: Mesh, hat: Transform3, beanie: boolean): void {
  const dome = (u: number, v: number): Vec3 => {
    const a = u * tau
    const [w = 0, d = 0] = profile(cap, v)
    const top = beanie ? 140 : 162
    const r = 1.01 + (beanie ? 0.037 : 0.017) * sin(6 * a) * sin(v * PI)
    return [w * sin(a) * r + (beanie ? -22 * (1 - v) ** 2 : 0), top + (268 - top) * v + 10 * cos(a) * v, 16 + d * cos(a) * r]
  }
  m.grid(106, 34, (u, v) => m.point(hat(dome(u, v)), [u * 79, v * 24], beanie ? wool : navy))
  if (beanie) {
    m.grid(148, 22, (u, v) => {
      const a = tau * u
      const b = tau * v
      const r = 115 + 10 * cos(b) + 1.77 * cos(70 * a)
      m.point(hat([r * sin(a), 262 + 25 * sin(b) + 9 * cos(a), 18 + (r + 5) * cos(a)]), [u * 70, v * 17], band)
    })
    pom(m, hat, [-24, 128, 17], 29, dye('#f3cd8a', 12))
    const patch: Transform3 = ([x, y, z]) => hat([43 + x, 271 + y, 141 + z - x * 0.35])
    cushion(m, patch, [0, 0, 0], [19, 18, 5], dye('#b56d35', 16), 0.32)
    seam(m, (t) => patch([16 * cos(tau * t), 15 * sin(tau * t), 5]), 14, thread, 1.05)
    m.oval([0, 0, 5], [7, 7, 2], gold, patch, 8)
    return
  }
  const stitch = dye('#90a6c6', 19)
  for (let i = 0; i < 6; i += 1) {
    const path = (v: number, offset = 0): Vec3 => hat(dome((i + 0.5) / 6 + offset, v))
    m.tube((u) => path(u), 1.84, dye('#1b2f50', 19), 33, 5)
    seam(m, (u) => path(u, 0.005), 19, stitch, 1.02)
  }
  m.oval([0, 161, 17], [11, 6, 11], gold, hat)
  const bill = (u: number, v: number): Vec3 => hat([130 * u, 267 + 19 * v + 17 * u * u, 64 + Math.sqrt(max(0, 1 - u * u)) * (59 + 109 * v)])
  m.grid(60, 12, (u, v) => m.point(bill(2 * u - 1, v), [u * 45, v * 17], navy), true)
  m.tube((u) => bill(2 * u - 1, 1), 3.6, gold, 48)
  for (const v of [0.78, 0.9]) seam(m, (u) => bill(u * 1.96 - 0.98, v), 36, stitch, 1.25)
  const badge: Transform3 = ([x, y, z]) => hat([x, 221 + y, 123 + z + 0.44 * y - 0.003 * x * x])
  const pads: readonly [number, number, number, number][] = [
    [0, 8, 15, 11], [-21, -6, 5.4, 7], [-8, -15, 5.6, 8], [8, -15, 5.6, 8], [21, -6, 5.4, 7]
  ]
  for (const [x, y, w, h] of pads) m.oval([x, y, 4], [w, h, 5], dye('#ffc654', 18), badge, 9)
}

function coronet(m: Mesh, hat: Transform3): void {
  const pos = (a: number, y: number, r: number): Vec3 => hat([r * sin(a), y, 18 + r * cos(a)])
  const h = (a: number): number => 45 + 54 * (0.5 + 0.5 * cos(7 * a)) ** 3
  m.grid(140, 17, (u, v) => {
    const a = tau * u
    m.point(pos(a, 256 - h(a) * v, 98 + 15 * v), [u, v], gold)
  }, true)
  m.tube((u) => pos(tau * u, 256 - h(tau * u), 113), 3, gold, 140, 6)
  for (const y of [236, 254]) m.tube((u) => pos(tau * u, y, 101), y === 254 ? 7 : 3, gold, 72)
  const gemPalette = ['#bd123d', '#07a36d', '#2756c3'] as const
  for (let i = 0; i < 7; i += 1) {
    const a = tau * i / 7
    m.oval(pos(a, 157, 113), [8, 8, 8], gold, (p) => p, 6)
    const setting: Transform3 = ([x, y, z]) => hat([x * cos(a) + (111 + z) * sin(a), y + 214, 18 + (111 + z) * cos(a) - x * sin(a)])
    for (const s of [-1, 1]) {
      m.tube((u) => setting([s * (15 + 10 * sin(PI * u) + 7 * sin(2 * PI * u)), 25 - 56 * u, -3 + 4 * u]), 2.4, brass, 20, 6)
      m.oval([s * 31, 29, -2], [4, 4, 4], gold, setting, 4)
    }
    m.tube((u) => setting([15 * sin(tau * u), 20 * cos(tau * u), 3]), 3.4, gold, 28, 6)
    const gem = dye(elem(gemPalette, i === 6 ? 2 : i % 3, '#bd123d'), 20)
    for (let k = 0; k < 8; k += 1) {
      const point = (j: number): Vec2 => [13 * sin(PI * j / 4), 17 * cos(PI * j / 4)]
      const p = point(k)
      const q = point(k + 1)
      m.grid(1, 2, (u, v) => {
        const r = 1 - v * v
        m.point(setting([mix(p[0], q[0], u) * r, mix(p[1], q[1], u) * r, 2 + 12 * v]), [u, v], gem)
      }, true)
    }
  }
}

function tie(m: Mesh, knot: Transform3, q: AvatarPose): void {
  const blade = (x: number, v: number): Vec3 => {
    const w = 14 + v * 17 - 31 * smooth(0.82, 1, v)
    return knot([x * w + q.roll * 0.75 * v, 11 + 105 * v, 12 + 7 * (1 - x * x) + 19 * v + 3 * sin(v * 7)])
  }
  m.grid(26, 38, (u, v) => m.point(blade(2 * u - 1, v), [u * 10, v * 21],
    Math.floor(v * 9 + u * 0.86) % 3 ? ruby : red))
  for (const s of [-1, 1]) m.tube((v) => blade(s, v), 1.8, ruby, 24, 6)
  const windsor: Transform3 = ([x, y, z]) => knot([x * (1 - 0.014 * y), y, z + 19])
  cushion(m, windsor, [0, 0, 2], [22, 22, 14], ruby, 0.39)
}

function bow(m: Mesh, knot: Transform3, festive: boolean): void {
  for (const s of [-1, 1]) {
    const shape = (u: number, v: number): Vec3 => {
      const a = tau * u
      const k = 1 - smooth(0.84, 1, v) ** 2
      const x = 10 + 72 * v
      const y = (15 + 26 * v) * sin(a) * k
      const fold = (4 * sin(5 * a + v) + 2 * cos(3 * a)) * (1 - v)
      return knot([s * x, y - 4 * v, ((11 + 8 * v) * cos(a) + fold) * k - 12 * v])
    }
    m.grid(44, 28, (u, v) => m.point(shape(u, v), [u * 12, v * 10], festive ? sparkle : red), s > 0)
    m.tube((u) => shape(u, 0.85), 1.65, festive ? gold : ruby, 32, 6)
    for (const a of [-0.104, 0.104]) m.tube((t) => shape(a + 0.017 * sin(t * PI), t * 0.8), (t) => 1.7 * (1 - t), festive ? gold : ruby, 16, 5)
  }
  cushion(m, knot, [0, 0, 9], [19, 23, 16], festive ? gold : ruby, 0.54)
  for (const x of [-13, 13]) m.tube((u) => knot([x, 22 * sin(tau * u), 9 + 16 * cos(tau * u)]), 1.5, festive ? thread : red, 24, 6)
}

const floatingHatHandlers: Partial<Record<AvatarPose['hat'], (m: Mesh, q: AvatarPose, body: BodyTransform) => void>> = {
  'stray-b12': b12Drone,
  'wizard-snitch': goldenSnitch
}

const wornHatHandlers: Partial<Record<AvatarPose['hat'], (m: Mesh, hat: Transform3, surface: SurfaceFn) => void>> = {
  'demon-horns': demonHorns,
  'stray-paperbag': (m, hat) => paperBag(m, hat),
  'stray-momo-hat': (m, hat) => momoHat(m, hat),
  'wizard-diadem': ravenclawDiadem,
  beanie: (m, hat) => casual(m, hat, true),
  cap: (m, hat) => casual(m, hat, false),
  crown: (m, hat) => coronet(m, hat)
}

function dispatchHat(m: Mesh, q: AvatarPose, hat: Transform3, body: BodyTransform, surface: SurfaceFn): void {
  const floating = floatingHatHandlers[q.hat]
  if (floating) {
    if (!(q.droneDetached && isDroneCompanion(q.hat))) floating(m, q, body)
    return
  }
  const bHouse = beanieHouse[q.hat]
  if (bHouse) { houseBeanie(m, hat, houses[bHouse]); return }
  const worn = wornHatHandlers[q.hat]
  if (worn) { worn(m, hat, surface); return }
  seasonalHat(m, q, hat)
}

const packHandlers: Partial<Record<AvatarPose['neckwear'], (m: Mesh, q: AvatarPose, head: Transform3, body: BodyTransform) => void>> = {
  'angel-wings': angelWings,
  'demon-wings': demonWings,
  'demon-collar': demonCollar,
  'demon-wings-collar': (m, q, head, body) => {
    demonWings(m, q, head, body)
    demonCollar(m, q, head, body)
  },
  'stray-harness': strayHarness,
  'stray-defluxor': strayDefluxor,
  'stray-outsider-scarf': outsiderBandana
}

function neckwear(m: Mesh, q: AvatarPose, head: Transform3, body: BodyTransform, bounce: number): void {
  if (q.neckwear === 'none') return
  const pack = packHandlers[q.neckwear]
  if (pack) { pack(m, q, head, body); return }
  const sHouse = scarfHouse[q.neckwear]
  if (sHouse) { houseScarf(m, q, head, body, houses[sHouse]); return }
  const tHouse = tieHouse[q.neckwear]
  if (tHouse) { houseTie(m, q, head, body, houses[tHouse]); return }
  const knot: Transform3 = ([x, y, z]) => body([x + q.follow * 0.66, y + 586 - bounce + x * q.roll * 0.004, z + 174 + abs(q.bounce) * 3])
  if (q.neckwear === 'scarf') { scarf(m, knot, body); return }
  const festive = q.neckwear === 'gold-bowtie'
  const wings = q.neckwear === 'bat-bowtie'
  const collar = festive ? gold : wings ? dye('#523b71', 17) : dye('#81112b', 18)
  m.tube((u) => body([190 * sin(tau * u), 562 + 19 * cos(tau * u), 171 * cos(tau * u) - 23]), 11, collar, 64)
  if (wings) bat(m, knot)
  else if (q.neckwear === 'bowtie' || festive) bow(m, knot, festive)
  else tie(m, knot, q)
}

export function sculptSoloDrone(m: Mesh, q: AvatarPose): Mesh {
  m.frame = new Float32Array([
    1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0,
    512, 512, 40, 1, 512, 512, 1, 0
  ])
  const idBody: BodyTransform = (p) => [p[0], p[1], p[2]]
  if (q.hat === 'stray-sentinel') sentinelDrone(m, q, idBody, false)
  else if (q.hat === 'stray-b12') b12Drone(m, q, idBody)
  else if (q.hat === 'wizard-snitch') goldenSnitch(m, q, idBody)
  m.fur = 0
  m.opaque = m.count
  if (q.hat === 'stray-sentinel') sentinelDrone(m, q, idBody, true)
  return m
}

export function outfit(m: Mesh, q: AvatarPose, head: Transform3, body: BodyTransform, surface: SurfaceFn, glass: boolean): void {
  const bounce = q.bounce * 3
  if (q.glasses !== 'none') glasses(m, q, head, surface, glass)
  if (q.hat === 'stray-sentinel') {
    if (!q.droneDetached) sentinelDrone(m, q, body, glass)
  } else if (q.hat === 'angel-halo') angelHalo(m, q, head, glass)
  else if (!glass) {
    const hat: Transform3 = ([x, y, z]) => head([x + q.roll * 0.25, y - bounce * (290 - y) * 0.004, z])
    dispatchHat(m, q, hat, body, surface)
  }
  if (q.neckwear === 'angel-light-wings') angelLightWings(m, q, body, glass)
  else if (!glass) neckwear(m, q, head, body, bounce)
}
