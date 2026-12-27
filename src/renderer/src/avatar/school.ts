import { abs, add, cos, mix, PI, profile, rotate, scale, sin, smooth, tau } from './mesh'
import { charmSwing, neckCord } from './charms'
import { materials, paint } from './finishes'
import { hatFrame, hatItem, knotFrame } from './fit'
import { palettes } from './palettes'
import { glowOf } from './pets/kit'
import { crown } from './seasonal'
import { dye, star } from './tailoring'
import type { ItemContext, ItemDrawers, Transform3, Vec2, Vec3, Vec4 } from './types'

// Wizard-school items: original shapes in the W palettes; no school marks or crests.

const [, plum, pewter, bone, agedBrass] = palettes.W1
const brass = dye(agedBrass, 'brushed')

// Bent-spine rows [v, x, y, width, depth, z]: the soft tip leans back over the crown.
const apprentice: readonly (readonly number[])[] = [
  [0, 0, 241, 95, 106, 26], [0.3, 0, 176, 80, 84, 16], [0.55, 4, 118, 52, 55, 4],
  [0.75, 12, 78, 32, 34, -16], [0.9, 22, 60, 17, 18, -40], [1, 30, 58, 5, 5, -60]
]

function apprenticeHat({ m, q }: ItemContext, hat: Transform3): void {
  // The upper cone droops with the head roll and the bounce.
  const flop = (p: Vec3, v: number): Vec3 => {
    const k = smooth(0.4, 1, v) ** 2
    return hat([p[0] - 1.1 * q.roll * k, p[1] + 3 * q.bounce * k, p[2]])
  }
  const velvet = dye(plum, 'velvet')
  m.grid(100, 48, (u, v) => m.point(flop(crown(apprentice, u * tau, v), v), [u * 60, v * 30], velvet), true)
  m.grid(100, 4, (u, v) => {
    const t = mix(0.02, 0.11, v)
    m.point(flop(crown(apprentice, u * tau, t, 2.4), t), [u * 60, v * 4], dye(pewter, 'silk'))
  }, true)
  // The clasp follows the slope of the silk, just left of the front fold.
  const pin = crown(apprentice, -0.35, 0.065, 5)
  const tilt = rotate(-0.35, -0.38, 0)
  const clasp: Transform3 = (p) => hat(add(pin, tilt(p)))
  m.oval([0, 0, 0], [17, 15, 6], brass, clasp, 12)
  // Curve the enamel over the brass so the notches stay above the dome.
  star(m, ([x, y, z]) => clasp([x, y, 6.5 + 0.5 * z - 0.014 * (x * x + y * y)]), 12, dye(plum, 'enamel'))
  const [x = 0, y = 0, , , z = 0] = profile(apprentice, 1)
  m.oval(flop([x, y, z], 1), [6, 6, 6], velvet, (p) => p, 8)
}

/** A soft cone of bent-spine rows whose upper part lags the head roll, the bounce and a slow sway (3 per 10 s). */
export function softCone(c: ItemContext, rows: readonly (readonly number[])[], sway: number): (a: number, v: number, lift?: number) => Vec3 {
  const { q } = c
  const hat = hatFrame(c)
  return (a, v, lift = 0) => {
    const k = smooth(0.35, 1, v) ** 2
    const p = crown(rows, a, v, lift)
    return hat([p[0] + k * (sway * sin(tau * q.time * 0.3) - 1.1 * q.roll), p[1] + 3 * q.bounce * k, p[2]])
  }
}

const chart: readonly (readonly number[])[] = [
  [0, 0, 241, 95, 106, 26], [0.3, 0, 182, 82, 85, 16], [0.6, 3, 114, 50, 52, 6], [0.85, 8, 64, 22, 23, -8], [1, 12, 44, 4, 4, -14]
]
// Constellations as [angle, height] stations on the cone; thread lines join them, a bright point marks each star.
const constellations: readonly (readonly Vec2[])[] = [
  [[-0.55, 0.12], [-0.25, 0.22], [0.05, 0.16], [0.3, 0.3]],
  [[0.6, 0.35], [0.85, 0.5], [0.55, 0.62]],
  [[-0.35, 0.45], [-0.1, 0.58], [0.15, 0.52], [0.05, 0.72]],
  [[-1, 0.3], [-0.8, 0.4], [-0.95, 0.55]]
]

function starChartHat(c: ItemContext): void {
  const { m } = c
  const [, midnight, , , roseGold] = palettes.W5
  const at = softCone(c, chart, 2)
  const cloth = paint('velvet', midnight, { second: roseGold, kind: 'stars' })
  m.grid(80, 40, (u, v) => m.point(at(u * tau, v), [u * 60, v * 30], cloth.mat, cloth.flow), true)
  m.grid(80, 4, (u, v) => m.point(at(u * tau, mix(0.02, 0.1, v), 2.4), [u * 60, v * 4], dye(roseGold, 'silk')), true)
  const thread = dye(roseGold, 'silk')
  for (const [index, line] of constellations.entries()) {
    const k = 0.5 + 0.5 * cos(tau * (c.q.time * 0.4 - index / constellations.length))
    const starLight: Vec4 = [mix(0.54, 1, k), mix(0.34, 0.82, k), mix(0.25, 0.62, k), materials.glow]
    const zero: Vec2 = [0, 0]
    for (let i = 0; i + 1 < line.length; i += 1) {
      const [a, v] = line[i] ?? zero
      const [b, w] = line[i + 1] ?? zero
      m.tube((t) => at(mix(a, b, t), mix(v, w, t), 2), 1.8, thread, 6, 6)
    }
    for (const [a, v] of line) m.oval(at(a, v, 3), [5.5, 5.5, 5.5], starLight, (p) => p, 4)
  }
  // Faint starlight from the cone's axis, with the cone's radius there (78) so it falls on the ears and brow, not the
  // velvet; a quarter cycle apart, the constellations' pulses keep its sum steady.
  c.light((p) => p, scale(add(at(0, 0.35), at(PI, 0.35)), 0.5), 78, [1, 0.78, 0.56], 0.8)
}

// The night cap's spine bends to the viewer's left and hangs its tip beside the ear.
const nightcap: readonly (readonly number[])[] = [
  [0, 0, 241, 94, 109, 29], [0.25, -4, 172, 78, 96, 18], [0.45, -26, 118, 64, 66, 0],
  [0.65, -70, 106, 40, 42, -10], [0.82, -99, 118, 24, 25, -16], [1, -109, 156, 8, 8, -20]
]

function nightStudyCap(c: ItemContext): void {
  const { m } = c
  const [, teal, cream] = palettes.W2
  const at = softCone(c, nightcap, 6)
  // Rings of the second ink run around the cap: uv is turned so the pattern's bars follow the spine.
  const knit = paint('knit', teal, { second: cream, kind: 'bars' })
  m.grid(72, 40, (u, v) => m.point(at(u * tau, v), [v * 40, u * 56], knit.mat, knit.flow), true)
  const fleece = dye(cream, 'fleece')
  // Sink the fleece into the knit to clear the folded ears on a tilt. Hide its seam at the back.
  m.tube((u) => at((u + 0.5) * tau, 0.03), 6, fleece, 72, 8)
  const tip = at(0, 1)
  m.oval(tip, [15, 15, 15], fleece, (p) => p, 10)
  for (let i = 0; i < 14; i += 1) {
    const a = i * 2.39996
    const b = Math.asin(1 - (2 * (i + 0.5)) / 14)
    const ray: Vec3 = [sin(a) * cos(b), sin(b), cos(a) * cos(b)]
    m.oval(add(tip, scale(ray, 12)), [7, 7, 7], fleece, (p) => p, 6)
  }
}

/** A felt brim around a soft cone; `edge` is the bound rim. */
function brim(c: ItemContext, outer: number, wave: number, felt: Vec4, edge: Vec4, base: (a: number) => Vec3): (a: number) => Vec3 {
  const { m } = c
  const hat = hatFrame(c)
  // Curl up over the ears, keeping the full sweep and droop of the felt in front of them.
  const outerAt = (a: number): Vec3 => {
    const front = cos(a)
    const y = 224 + 40 * smooth(0, 0.86, front) + wave * sin(5 * a + 0.7)
    const width = mix(112, outer, smooth(-0.14, 0.64, front))
    return [width * sin(a), y, 32 + outer * 0.87 * front]
  }
  const rim = (a: number): Vec3 => hat(outerAt(a))
  // Match the cone samples at the ears. Shape the droop before turning the hat with the head.
  m.grid(72, 10, (u, v) => {
    const [x, y, z] = base(tau * u)
    const [rx, ry, rz] = outerAt(tau * u)
    m.point(hat([mix(x, rx, v), mix(y, ry, v * v), mix(z, rz, v)]), [u * 70, v * 8], felt)
  }, true)
  m.tube((u) => rim(tau * u), 3.2, edge, 80, 6)
  return rim
}

const hedge: readonly (readonly number[])[] = [
  [0, 0, 240, 98, 108, 21], [0.4, -4, 188, 78, 81, 18], [0.75, -10, 150, 44, 46, 12], [1, -18, 128, 6, 6, 8]
]

function hedgeHat(c: ItemContext): void {
  const { m } = c
  const [, moss, ochre, cream] = palettes.W4
  const at = softCone(c, hedge, 2)
  const felt = dye(moss, 'fleece')
  m.grid(72, 24, (u, v) => m.point(at(u * tau, v), [u * 40, v * 16], felt), true)
  brim(c, 178, 9, felt, felt, (a) => crown(hedge, a, 0))
  m.grid(72, 3, (u, v) => m.point(at(u * tau, mix(0.03, 0.15, v), 1.8), [u * 60, v * 4], dye(ochre, 'silk')), true)
  // A sprig of dry grass tucked into the band at the viewer's right.
  const root = at(0.48, 0.1, 3)
  for (const lean of [-0.18, 0.1, 0.38, 0.66]) {
    m.tube((t) => add(root, [50 * t * sin(lean), -50 * t * cos(lean), 4 * t]),
      (t) => 3.6 * (1 - t * t), dye(cream, 'straw'), 4, 6)
  }
}

const frost: readonly (readonly number[])[] = [
  [0, 0, 240, 98, 108, 21], [0.35, 2, 170, 72, 75, 16], [0.7, 8, 100, 36, 38, 4], [1, 14, 60, 4, 4, -6]
]

function frostHat(c: ItemContext): void {
  const { m, q } = c
  const [, , mint, cream] = palettes.W6
  const at = softCone(c, frost, 3)
  const felt = dye(mint, 'fleece')
  m.grid(72, 30, (u, v) => m.point(at(u * tau, v), [u * 40, v * 20], felt), true)
  const rim = brim(c, 168, 4, felt, dye(cream, 'fleece'), (a) => crown(frost, a, 0))
  // Nine icicles hang from the front of the brim and swing a little behind the head (2 cycles per 10 s).
  const ice = dye('#d8f4ff', 'prism')
  for (let i = 0; i < 9; i += 1) {
    const top = rim(mix(-1.2, 1.2, i / 8))
    const len = 18 + 12 * abs(sin(i * 1.9))
    const swing = 2 * sin(tau * (q.time * 0.2 + i / 9)) - 0.4 * q.roll
    m.tube((t) => add(top, [swing * t * t, len * t, 0]), (t) => 5.6 * (1 - t) + 0.4, ice, 4, 6)
  }
}

function candleCrown(c: ItemContext, hat: Transform3): void {
  const { m, q } = c
  const at = (a: number, y: number, r: number): Vec3 => hat([r * sin(a), y, 18 + r * cos(a)])
  m.grid(120, 3, (u, v) => m.point(at(tau * u, mix(256, 238, v), 103), [u * 40, v], brass), true)
  for (const y of [238, 256]) m.tube((u) => at(tau * u, y, 104), 2.6, brass, 72, 6)
  const wax = dye(bone, 'wax')
  let middle: Vec3 = [0, 0, 0]
  for (let i = 0; i < 4; i += 1) {
    const a = (i - 1.5) * 0.78
    const base = at(a, 238, 104)
    const up = (y: number): Vec3 => add(base, [0, -y, 0])
    const height = 50 - (i % 2) * 10
    const flameHeight = height + 19
    middle = add(middle, scale(up(flameHeight), 0.25))
    m.oval(up(0), [12, 6, 12], brass, (p) => p, 8)
    m.tube((t) => up(height * t), 8.5, wax, 4, 12)
    m.oval(up(height), [10, 4, 10], wax, (p) => p, 8)
    if (height < 50) m.oval(add(up(height - 7), [-3, 0, 7]), [4, 10, 4], wax, (p) => p, 7)
    m.tube((t) => up(height + 10 * t), 2.5, dye('#2b2320', 'matte'), 2, 6)
    // Each flame flickers with its own phase; 10 cycles per 10 s.
    const k = 0.5 + 0.5 * sin(tau * (q.time + i * 0.25))
    const flame: Vec4 = [1, mix(0.6, 0.9, k), mix(0.16, 0.55, k), materials.glow]
    const centre = up(flameHeight + 1.5 * k)
    m.oval([0, 0, 0], [6, 10 + 1.5 * k, 6], flame, ([x, y, z]) => {
      const taper = 1 + 0.05 * y
      return add(centre, [x * taper, y, z * taper])
    }, 10)
  }
  // One light for the four flames, from their middle and as wide as the inner pair is apart; a quarter cycle apart,
  // their flickers keep its sum steady.
  c.light((p) => p, middle, 60, [1, 0.75, 0.35], 1)
}

function vialPendant(c: ItemContext): void {
  const { m, q, glass } = c
  const knot = knotFrame(c)
  const swing = charmSwing(q, 1.4)
  const vial: Transform3 = (p) => knot(add([0, 24, 22], swing(scale(p, 1.7))))
  // Rows [v, y, r] of a round-bottomed vial below its neck.
  const shape: readonly (readonly number[])[] = [[0, 0, 4], [0.2, 4, 5], [0.45, 14, 10], [0.8, 30, 11], [1, 38, 0.5]]
  const lathe = (r: number, from: number, tint: Vec4, flow?: Vec4): void => {
    m.grid(24, 10, (u, t) => {
      const [y = 0, w = 0] = profile(shape, mix(from, 1, t))
      const a = tau * u
      m.point(vial([w * r * sin(a), y, w * r * cos(a)]), [u, t], tint, flow)
    })
  }
  if (glass) {
    lathe(1, 0, dye('#cfe8e0', 'glass'), [0, 0, 0, 0.12])
    return
  }
  const [, teal, , , cap] = palettes.W2
  const attach = neckCord(c, 1.6, dye(teal, 'leather'))
  for (const s of [-1, 1]) attach(vial([0, -2, 0]), s * 0.09)
  m.tube((t) => vial([0, mix(-4, 2, t), 0]), 5.2, dye('#a57a4c', 'wood'), 3, 10)
  m.oval([0, 1.5, 0], [5.8, 2, 5.8], dye(cap, 'brushed'), vial, 10)
  // The liquid glows a little brighter and dimmer; 4 cycles per 10 s.
  const k = 0.5 + 0.5 * sin(tau * q.time * 0.4)
  const liquid: Vec4 = [mix(0.32, 0.5, k), mix(0.78, 0.95, k), mix(0.45, 0.62, k), materials.glow]
  lathe(0.82, 0.4, liquid)
  c.light(vial, [0, 24, 0], 9, liquid, 1.5)
}

function moonLariat(c: ItemContext): void {
  const { m, q } = c
  const knot = knotFrame(c)
  const [, , , pale, roseGold] = palettes.W5
  const gold = dye(roseGold, 'metal')
  const attach = neckCord(c, 1.6, gold, 22)
  const moon: Transform3 = (p) => knot(add([0, 4, 6], scale(p, 1.5)))
  for (const s of [-1, 1]) attach(moon([10 * s, -4, 0]), 0.08 * s)
  m.tube((t) => moon([11 * cos(mix(-2.3, 2.3, t) - PI / 2), -11 * sin(mix(-2.3, 2.3, t) - PI / 2), 0]),
    (t) => 0.4 + 3.6 * sin(PI * t), dye(pale, 'brushed'), 24, 8)
  const swing = charmSwing(q, 1)
  const drop: Transform3 = (p) => moon(add([0, 11, 2], swing(p)))
  m.tube((t) => drop([0, 32 * t, 0.6 * t]), 0.9, gold, 6, 4)
  const twinkle = 0.5 + 0.5 * cos(tau * q.time * 0.2)
  const glow = glowOf('#ffb646', twinkle)
  star(m, (p) => drop(add([0, 40, 0], p)), 10, glow)
  // The star warms the chest fur as it twinkles.
  c.light(drop, [0, 40, 0], 10, glow, 0.5 + 1.5 * twinkle)
}

export const schoolItems = {
  'school-apprentice-hat': hatItem(apprenticeHat),
  'school-candle-crown': hatItem(candleCrown),
  'school-star-chart-hat': { draw: starChartHat },
  'school-night-study-cap': { draw: nightStudyCap },
  'school-hedge-hat': { draw: hedgeHat },
  'school-frost-hat': { draw: frostHat },
  'school-vial-pendant': { glass: true, draw: vialPendant },
  'school-moon-lariat': { draw: moonLariat }
} satisfies ItemDrawers
