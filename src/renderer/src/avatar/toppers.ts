import { abs, add, cos, mix, profile, sin, tau, type Mesh } from './mesh'
import { paint } from './finishes'
import { perch } from './perches'
import { palettes } from './palettes'
import { marquee } from './ruffs'
import { dye, effectiveSegs, lightOf } from './tailoring'
import { puff } from './wigs'
import type { ItemContext, ItemDrawers, Transform3, Vec3, Vec4 } from './types'

// Small circus hats perched on the crown between the free ears. Perch coordinates as in perches.ts: local y is down,
// parts are drawn at 1.4 times their local units. Motion closes on the 10 s clock.

const [, red, white, yellow, blue] = palettes.C1
const [, pink, green, orange, purple] = palettes.C2

type Rows = readonly (readonly number[])[]

/** A turned part from rows [v, y, radius] round the local y axis; returns its surface sampler. */
function turned(m: Mesh, xf: Transform3, rows: Rows, mat: Vec4, flow?: Vec4, around = 32, along = 6): (a: number, v: number, out?: number) => Vec3 {
  const at = (a: number, v: number, out = 0): Vec3 => {
    const [y = 0, r = 0] = profile(rows, v)
    return xf([(r + out) * sin(a), y, (r + out) * cos(a)])
  }
  m.grid(around, along, (u, v) => m.point(at(tau * u, v), [u * 32, v * 8], mat, flow), true)
  return at
}

/** A flat brim ring from `inner` to `outer`, lifted `curl` at the sides, with a rolled edge. */
function brimRing(m: Mesh, xf: Transform3, inner: number, outer: number, curl: number, mat: Vec4): void {
  const at = (a: number, v: number): Vec3 => {
    const r = mix(inner, outer, v)
    return xf([r * sin(a), -curl * v * v * sin(a) ** 2, r * cos(a)])
  }
  m.grid(32, 3, (u, v) => m.point(at(tau * u, v), [u * 32, v * 3], mat), false, [32, 3])
  m.tube((u) => at(tau * u, 1), 2.4, mat, 32, 6)
}

/** A daisy facing local +z at `at`: `n` petals round a centre button, turned by `spin`. */
function daisy(m: Mesh, xf: Transform3, at: Vec3, size: number, petal: string, middle: Vec4, spin = 0, n = 8): void {
  for (let i = 0; i < n; i += 1) {
    const a = spin + (i * tau) / n
    const long = size * 0.36
    const r: Vec3 = [long * (0.5 + 0.5 * abs(cos(a))), long * (0.5 + 0.5 * abs(sin(a))), size * 0.12]
    m.oval(add(at, [size * 0.62 * cos(a), size * 0.62 * sin(a), 0]), r, dye(petal, 'silk'), xf, 5)
  }
  m.oval(add(at, [0, 0, size * 0.12]), [size * 0.32, size * 0.32, size * 0.2], middle, xf, 6)
}

function miniTopHat(c: ItemContext): void {
  const { m, q } = c
  const xf = perch(c, 16, 26, -8, 0.25, 0.08, 0.24)
  const felt = dye(purple, 'velvet')
  turned(m, xf, [[0, 0, 28], [0.5, -34, 27], [1, -64, 30]], felt)
  m.grid(32, 3, (u, v) => m.point(xf([30 * v * sin(tau * u), -64, 30 * v * cos(tau * u)]), [u * 32, v * 3], felt), true)
  brimRing(m, xf, 27, 46, 9, felt)
  // The daisy covers the first three dots. Fit a bulb over each of the others.
  const dots = paint('silk', red, { second: white, kind: 'dots' })
  const count = 15
  m.grid(32, 2, (u, v) => m.point(xf([28.6 * sin(tau * u), mix(-5, -17, v), 28.6 * cos(tau * u)]), [u * count * 8, v * 8], dots.mat, dots.flow), true)
  for (let i = 3; i < count; i += 1) {
    const a = tau * (i + 0.5) / count
    // The crown is 27.7 units out here: a bulb any deeper shows through its open bottom.
    m.oval([32 * sin(a), -11, 32 * cos(a)], [4.3, 4.3, 4.3], marquee(q.time, i), xf, 6)
  }
  // The last bulb before the daisy lights the fur as the chase reaches the front.
  lightOf(c)?.(xf, [0, -11, 0], 33, marquee(q.time, count - 1), 1.2)
  const tilt = (p: Vec3): Vec3 => add([18, -14, 24], [p[0] * cos(0.6) + p[2] * sin(0.6), p[1], p[2] * cos(0.6) - p[0] * sin(0.6)])
  daisy(m, (p) => xf(tilt(p)), [0, 0, 0], 20, white, dye(yellow, 'fleece'))
}

function flowerBowler(c: ItemContext): void {
  const { m, q } = c
  const xf = perch(c, -12, 26, -12, -0.2, 0.08, -0.16)
  const felt = dye(green, 'velvet')
  turned(m, xf, [[0, 0, 32], [0.3, -18, 33], [0.7, -36, 26], [1, -44, 2]], felt, undefined, 32, 8)
  brimRing(m, xf, 32, 46, 7, felt)
  m.grid(32, 2, (u, v) => m.point(xf([33.4 * sin(tau * u), mix(-4, -12, v), 33.4 * cos(tau * u)]), [u * 32, v * 2], dye(orange, 'silk')), true)
  // A flower on a coiled spring from the crown: it bobs five times per 10 s.
  const bob = 8 * sin(tau * q.time * 0.5)
  const top: Vec3 = [0, -44, 0]
  const coil = (t: number): Vec3 => add(top, [6 * sin(tau * 5 * t), -(40 + bob) * t, 6 * cos(tau * 5 * t)])
  const steel = dye('#c9ccd2', 'metal')
  m.oval(top, [10, 4, 10], dye(orange, 'metal'), xf, 8)
  m.tube((t) => xf(coil(t)), 2.6, steel, effectiveSegs(m, 48, 36), 6)
  // Anchor the spring to the flower's centre so it stays attached as the petals turn.
  const tip = coil(1)
  const stem = (t: number): Vec3 => add(tip, [0, -10 * t, 4 * t])
  m.tube((t) => xf(stem(t)), 2.6, steel, 3, 6)
  const lamp = marquee(q.time, 0)
  lightOf(c)?.(xf, stem(1), 36, lamp, 0.8)
  daisy(m, xf, stem(1), 20, pink, lamp, tau * q.time * 0.1, 10)
}

function pompomCone(c: ItemContext): void {
  const { m, q } = c
  const xf = perch(c, 0, 28, -8, 0, 0.06, 0.2)
  const stripes = paint('silk', yellow, { second: blue, kind: 'diag' })
  const at = turned(m, xf, [[0, 4, 40], [0.5, -50, 22], [1, -100, 1]], stripes.mat, stripes.flow, 32, 8)
  m.tube((u) => at(tau * u, 0, 1.5), 3, dye(red, 'fleece'), 32, 6)
  // Three pom-poms down the front and one on the tip, which wobbles three times per 10 s.
  for (const [v, r] of [[0.16, 9], [0.42, 8], [0.66, 7]] as const) {
    puff(m, (p) => p, at(0, v, r * 0.8), [r * 1.4, r * 1.4, r * 1.4], 1, () => dye(red, 'fleece'), 12, 8)
  }
  const wobble = 4 * sin(tau * q.time * 0.3)
  const tip = xf([wobble, -106, 0])
  puff(m, (p) => p, tip, [17, 17, 17], 1, () => dye(pink, 'fleece'), 16, 10)
}

export const topperItems = {
  'circus-mini-top-hat': { draw: miniTopHat },
  'circus-flower-bowler': { draw: flowerBowler },
  'circus-pompom-cone': { draw: pompomCone }
} satisfies ItemDrawers
