import { bell, blend4, cos, PI, profile, rotate, sin, smooth, sub, tau, type Mesh } from '../mesh'
import { dye } from '../tailoring'
import type { ItemContext, Transform3, Vec2, Vec3, Vec4 } from '../types'
import { hover, plumage } from './kit'
import { bloom, tongue } from './wisp'

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, Number.isFinite(x) ? x : 0))
const wrap = (a: number): number => ((a + PI) % tau + tau) % tau - PI

// The stub's wax (local units, y down): wall radius R about the axis, the lip rounded with radius LIP, the molten pool
// at POOL. SPILL is the side, front right, where the rim melted low and wax ran over.
const R = 10.5
const LIP = 1.7
const POOL = -2.6
const SPILL = 1.0

const wall = (a: number): number => R + 0.3 * sin(3 * a + 1) + 0.2 * sin(5 * a)
const rim = (a: number): number => -6 + 2.6 * bell(wrap(a - SPILL) / 0.45) + 0.5 * sin(3 * a + 0.4) + 0.3 * sin(7 * a + 2)

/** The stub's surface at angle a, v 0..1: up the wall from the socket, over the rounded lip, down into the cup. The
 * straight wall takes few rows, the curved lip and cup most of them. */
function wax(a: number, v: number): Vec2 {
  const r = wall(a)
  const top = rim(a)
  if (v < 0.2) return [r, 11 + (top + LIP - 11) * v / 0.2]
  if (v < 0.65) {
    const phi = PI * (v - 0.2) / 0.45
    return [r - LIP + LIP * cos(phi), top + LIP - LIP * sin(phi)]
  }
  const s = (v - 0.65) / 0.35
  return [r - 2 * LIP + (5.5 - r + 2 * LIP) * s, top + LIP + (POOL - top - LIP) * sin(PI / 2 * s)]
}

/** A run of wax at angle a, `len` down the wall from the lip: a strip laid over the lip and the wall, its margins
 * buried in the surface so no seam shows, a broad tongue where it leaves the lip, thinning down the wall to a round
 * drop at its end. The width and relief share the wax's transform (tube radii would be output units). */
function drip(m: Mesh, at: Transform3, a: number, len: number, mat: (y: number) => Vec4): void {
  const lip = LIP * PI / 2
  const start = rim(a)
  const drop = a === SPILL ? 2.2 : 1.75
  const end = len - drop
  const rows = a > PI ? 8 : 10
  m.grid(6, rows, (u, v) => {
    // Rows gather at both ends, where the lip bends and the drop rounds off; s is the distance down from the lip.
    const t = 0.5 - 0.5 * cos(PI * v)
    const s = (lip + len) * t - lip
    const phi = Math.max(0, -s / LIP)
    const bulb = Math.sqrt(Math.max(0, drop * drop - (s - end) ** 2))
    const width = s > end ? bulb : Math.max(1.95 - 0.8 * smooth(0, 0.5, t), bulb)
    const p = PI * (u - 0.5)
    const b = a + 0.05 * sin(5 * t) + width * sin(p) / R
    const lift = width * cos(p) * smooth(0, 0.13, t) - 0.32
    // Across the lip the strip follows the uneven rim; down the wall it keeps the height where it left it.
    const top = start + (rim(b) - start) * (1 - smooth(0, 0.45, t))
    const r = wall(b) - LIP + (LIP + lift) * cos(phi)
    const y = top + LIP - (LIP + lift) * sin(phi) + Math.max(0, s)
    m.point(at([r * cos(b), y, r * sin(b)]), [u, v], mat(y))
  }, true, [6, rows])
}

/** A burnt-down candle in a brass chamberstick, as carried through castle corridors at night: a melted cup with an
 * uneven lip, wax drips with round ends, a glowing molten pool, a curled wick, and a layered flame that flickers and
 * leans against the candle's travel. */
export function candleStub(c: ItemContext): void {
  const { m, q } = c
  const { at: up, theta } = hover(c, 1.4, 4)
  // Tube radii are output units, added after the transform: one local unit is `unit` of them.
  const unit = Math.hypot(...sub(up([1, 0, 0]), up([0, 0, 0])))
  // The stub tips its top a little towards the camera, so the cup, the pool and the dish read; the flame stays upright.
  const turn = rotate(0, 0.38, 0)
  const at: Transform3 = (p) => up(turn(p))
  // Wax lit from inside: cool ivory at the foot, warming towards the flame, glowing in the cup.
  const ivory = dye('#d6c49c', 'wax')
  const warm = dye('#f6e2b6', 'wax')
  const glowing: Vec4 = [1.22, 0.98, 0.66, ivory[3]]
  const waxAt = (y: number, inside = 0): Vec4 => blend4(blend4(ivory, warm, 1 - smooth(-6, 10, y)), glowing, inside)
  m.grid(36, 12, (u, v) => {
    const [r, y] = wax(tau * u, v)
    m.point(at([r * cos(tau * u), y, r * sin(tau * u)]), [u * 16, v * 4], waxAt(y, smooth(0.4, 1, v)))
  }, false, [32, 10])
  // The drips catch more light than the wall, being fresher wax; the long one from the low side reached the socket.
  for (const [a, len] of [[SPILL, 12.5], [0.2, 6], [1.85, 7.5], [2.75, 4.5], [4.4, 7]] as const) drip(m, at, a, len, (y) => waxAt(y - 6))
  // The wax that ran over has set in a puddle on the dish beside the socket.
  plumage(m, at, [(R + 2.8) * cos(SPILL), 13.6, (R + 2.8) * sin(SPILL)], [4.2, 1, 3.2], () => waxAt(10), 12, 4)
  chamberstick(m, at, unit)
  // The molten pool and the wick: charred, curling over at the tip, with an ember.
  const k = 0.5 + 0.5 * sin(4 * theta)
  m.oval([0, POOL - 0.15, 0], [6.2, 0.3, 6.2], blend4(dye('#e9a24a', 'glow'), dye('#ffc46e', 'glow'), k), at, 8)
  const wick = (t: number): Vec3 => [1.6 * t * t, POOL - 5 * t, 0]
  m.tube((t) => at(wick(t)), 0.6 * unit, dye('#1f1a17', 'matte'), 6, 4)
  m.oval(wick(1), [0.8, 0.8, 0.8], dye('#ff6a1e', 'glow'), at, 4)
  const base = turn([0, POOL - 2.2, 0])
  // The flame's warm light reaches the cat from its middle, swaying and flickering with it.
  c.light(up, [base[0] + 0.75 * sin(4 * theta), base[1] - 8, base[2]], 42, dye('#ffb04a', 'glow'), 0.6 + 0.8 * k)
  flame(m, up, base, theta, k, q.droneX, q.droneY, q.droneBank?.[2] ?? 0)
}

/** A shallow brass dish with a rolled rim, the socket that holds the stub, and a ring handle on the far side. */
function chamberstick(m: Mesh, at: Transform3, unit: number): void {
  // [s, radius, y] from the dish centre out over the rim and back underneath.
  const keys = [[0, 0, 13.6], [0.25, 10, 13.6], [0.5, 16, 13.2], [0.64, 18.8, 11.9], [0.74, 20, 12.9], [0.84, 18.8, 14.3],
    [0.93, 11, 15.1], [1, 0, 15.4]]
  const dark = dye('#6e4f26', 'metal')
  const brass = dye('#b8873c', 'metal')
  const bright = dye('#d9aa58', 'metal')
  m.grid(28, 10, (u, v) => {
    const [r = 0, y = 0] = profile(keys, v)
    // Dull patina in the hollow, worn bright on the rolled rim.
    const k = blend4(blend4(dark, brass, smooth(0.15, 0.5, v)), bright, bell((v - 0.66) / 0.07))
    m.point(at([r * cos(tau * u), y, r * sin(tau * u)]), [u * 20, v * 6], k)
  }, false, [28, 8])
  // The socket: from under the wax, over its bright rolled top, down to the dish.
  m.grid(24, 3, (u, v, _i, j) => {
    const a = tau * u
    const r = j === 0 ? wall(a) - 0.2 : j === 1 ? 11.7 : 12.1
    const y = j === 0 ? 9.7 : j === 1 ? 9.35 : j === 2 ? 9.85 : 13.6
    m.point(at([r * cos(a), y, r * sin(a)]), [u * 20, v], j === 1 ? bright : brass)
  }, true, [24, 3])
  // The ring handle, riveted to the rim, with a flat thumb rest on top.
  m.tube((t) => at([25.2 + 4.75 * cos(tau * t + PI), 11.6 + 4.75 * sin(tau * t + PI), 0]), unit, brass, 28, 6)
  m.oval([20.2, 12.3, 0], [1.8, 1.4, 1.8], bright, at, 6)
  m.oval([24.6, 6.2, 0], [3.4, 0.7, 2.2], bright, at, 6)
}

/** The flame in the upright frame `up`, its base at `base`: a teardrop round a bent axis, blue at its foot, white-yellow
 * in its body, orange at the tip and edges. It flickers four times a loop with a faster flutter on top, stretches as
 * the candle bobs down and squats as it rises, trails against the companion's travel (droneX, droneY), and stays
 * upright when the companion banks through a flyby (roll). */
function flame(m: Mesh, up: Transform3, base: Vec3, theta: number, k: number, droneX: number, droneY: number, roll: number): void {
  const H = 17 * (0.92 + 0.08 * k) * (1 + 0.05 * cos(2 * theta)) * (1 + 0.006 * clamp(droneY, -30, 30))
  const W = 3.3 * (0.88 + 0.12 * k)
  const lean = 1.5 * sin(4 * theta) + 0.5 * sin(13 * theta + 1) + 0.25 * sin(23 * theta) - 0.1 * clamp(droneX, -40, 40) - H * sin(clamp(roll, -1, 1))
  const [x, y, z] = base
  const flameAt: Transform3 = (p) => up([p[0], p[1], z + p[2]])
  const blue = dye('#3a5ad8', 'glow')
  const white = dye('#fff6d8', 'glow')
  const yellow = dye('#ffd45a', 'glow')
  const orange = dye('#ff8a24', 'glow')
  const hue = (t: number, facing: number): Vec4 => {
    const body = blend4(blend4(white, yellow, smooth(0.2, 0.62, t)), orange, smooth(0.62, 1, t))
    const mantle = blend4(body, orange, 0.55 * (1 - facing * facing) * smooth(0.15, 0.4, t))
    return blend4(blue, mantle, smooth(0.025, 0.16, t))
  }
  bloom(m, flameAt, [x + 0.4 * lean, y - 0.45 * H, -9], [2.6 * W, 0.8 * H, 8], dye('#ffb04a', 'beam'), 7)
  bloom(m, flameAt, [x, y - 0.2 * H, -18], [22, 20, 16], dye('#ffcf8a', 'beam'), 7)
  tongue(m, flameAt, [[x, y], [x, y - 0.35 * H], [x + 0.35 * lean, y - 0.7 * H], [x + lean, y - H]],
    (t) => W * Math.sqrt(t) * (1 - t) ** 1.35 / 0.34, hue)
}
