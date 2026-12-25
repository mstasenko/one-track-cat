import { add, cos, max, mix, PI, profile, rotate, sin, smooth, sqrt, tau, type Mesh } from './mesh'
import { materials, paint } from './finishes'
import { hatItem } from './fit'
import { palettes } from './palettes'
import { cushion, dye } from './tailoring'
import type { ItemContext, ItemDrawers, Transform3, Vec3, Vec4 } from './types'

// Caps of the alley and neon themes on shared parts: a dome from the crown to the cuff line, a rolled cuff, a
// bill, and a brim ring that cuts back at ear depth. Hat coordinates: y down, front at +z, cuff line near y 256.

export type Rows = readonly (readonly number[])[]
const snug: Rows = [[0, 2, 2], [0.12, 50, 53], [0.4, 94, 95], [0.75, 108, 112], [1, 112, 119]]
export const low: Rows = [[0, 2, 2], [0.12, 56, 58], [0.45, 100, 104], [1, 113, 120]]

/** Close-fitting dome from the crown (`top`) to the cuff line; rows [v, half-width, half-depth]. */
export function knitDome(m: Mesh, hat: Transform3, top: number, colour: Vec4, flow?: Vec4, rows: Rows = snug): void {
  m.grid(96, 30, (u, v) => {
    const a = u * tau
    const [w = 0, d = 0] = profile(rows, v)
    const r = 1.01 + 0.03 * sin(6 * a) * sin(v * PI)
    m.point(hat([w * sin(a) * r, top + (262 - top) * v + 10 * cos(a) * v, 16 + d * cos(a) * r]), [u * 72, v * 22], colour, flow)
  })
}

/** Rolled cuff around the dome's lower edge; `roll` is its radial thickness. */
export function rolledCuff(m: Mesh, hat: Transform3, roll: number, height: number, colour: Vec4, flow?: Vec4): void {
  m.grid(120, 18, (u, v) => {
    const a = tau * u
    const b = tau * v
    const r = 116 + roll * cos(b)
    m.point(hat([r * sin(a), 256 + height * sin(b) + 9 * cos(a), 18 + (r + 5) * cos(a)]), [u * 64, v * 14], colour, flow)
  })
}

/** A stiff bill from the cuff line; `reach` its depth, `back` turns it to the nape. */
export function bill(m: Mesh, hat: Transform3, reach: number, colour: Vec4, back = false): (u: number, v: number) => Vec3 {
  const at = (u: number, v: number): Vec3 => {
    const z = 64 + sqrt(max(0, 1 - u * u)) * (55 + reach * v)
    return hat([118 * u, 263 + 12 * v + 14 * u * u - (back ? 22 * v : 0), back ? 32 - z : z])
  }
  m.grid(48, 10, (u, v) => m.point(at(2 * u - 1, v), [u * 40, v * 12], colour), !back)
  m.tube((u) => at(1.96 * u - 0.98, 1), 3, colour, 36, 6)
  return at
}

/** Brim ring from the crown edge outwards; the sides cut back at ear depth, `wave` and `droop` shape the edge. */
export function brimAt(a: number, v: number, inner: number, outer: number, wave: number, droop: number): Vec3 {
  const r = mix(inner, mix(inner + 18, outer, smooth(-0.3, 0.6, cos(a))), v)
  return [r * sin(a), 250 + 8 * cos(a) + v * v * (droop + wave * sin(5 * a + 0.7)), 22 + mix(inner * 0.85, outer * 0.92, v) * cos(a)]
}

/** The three work caps share a 114 by 121 lower edge. Cut the peak from that arc and bind its two ends into the cuff. */
function fittedPeak(m: Mesh, hat: Transform3, reach: number, cloth: Vec4, binding: Vec4, back = false): void {
  const edge = (a: number, out = 0): Vec3 => hat([
    (114 + 16 * out) * sin(a), 262 + 10 * cos(a) + (back ? -12 : 17) * out, 16 + 121 * cos(a) + (back ? -reach : reach) * out
  ])
  const peak = (u: number, v: number): Vec3 => edge((back ? PI : 0) + 1.16 * u, v * (1 - 0.97 * u * u))
  m.tube((t) => edge(tau * t), 4.8, binding, 80, 6)
  m.grid(40, 8, (u, v) => m.point(peak(2 * u - 1, v), [u * 40, v * 12], cloth))
  m.tube((t) => peak(2 * t - 1, 1), 4, binding, 40, 6)
}

function newsboyCap({ m }: ItemContext, hat: Transform3): void {
  const denim = palettes.A5[1]
  const check = paint('canvas', denim, { second: '#b08d5d', kind: 'check' })
  // A flat crown that puffs out over the brow; the peak is short and bent down.
  const flat: Rows = [[0, 2, 2], [0.15, 76, 82], [0.45, 118, 128], [0.8, 122, 132], [1, 113, 120]]
  const pull: Transform3 = ([x, y, z]) => hat([x, y + 0.08 * max(0, z - 40), z + 10 * smooth(60, 120, z)])
  knitDome(m, pull, 172, check.mat, check.flow, flat)
  const leather = dye('#875737', 'leather')
  fittedPeak(m, pull, 52, check.mat, leather)
  m.oval([0, 172, 18], [11, 6, 11], leather, hat, 9)
}

function dotWorkcap({ m }: ItemContext, hat: Transform3): void {
  const [, tarp, putty] = palettes.A2
  const dots = paint('canvas', tarp, { second: putty, kind: 'dots' })
  knitDome(m, hat, 162, dots.mat, dots.flow, low)
  // Worn backwards: the bill shades the nape.
  const binding = dye('#233750', 'canvas')
  fittedPeak(m, hat, 46, dye(putty, 'canvas'), binding, true)
  m.oval([0, 162, 16], [10, 6, 10], binding, hat, 8)
}

function sweepCap({ m }: ItemContext, hat: Transform3): void {
  const [, , hazard, , steel] = palettes.A4
  const soot = dye('#3b3a3c', 'canvas')
  // A flat-topped drum, a short peak and a blank metal tag; a hazard-yellow piping keeps it apart from dark coats.
  const drum: Rows = [[0, 2, 2], [0.05, 100, 105], [0.12, 112, 118], [1, 114, 121]]
  knitDome(m, hat, 176, soot, undefined, drum)
  m.tube((t) => hat([115 * sin(tau * t), 186 + cos(tau * t), 16 + 121 * cos(tau * t)]), 5, dye(hazard, 'canvas'), 80, 6)
  fittedPeak(m, hat, 29, soot, dye('#96603c', 'leather'))
  cushion(m, (p) => hat(add([0, 224, 140], rotate(0, -0.12, 0)(p))), [0, 0, 0], [16, 10, 3], dye(steel, 'brushed'), 0.25, 5)
}

function pixelBeanie(c: ItemContext, hat: Transform3): void {
  const { m } = c
  const [, night, teal, lime] = palettes.N3
  knitDome(m, hat, 146, dye(teal, 'knit'))
  const check = paint('knit', night, { second: lime, kind: 'check' })
  rolledCuff(m, hat, 12, 20, check.mat, check.flow)
  // One lit stitch-block on the cuff, blinking twice per 10 s.
  const k = 0.5 + 0.5 * cos(tau * c.q.time * 0.2)
  const light: Vec4 = [mix(0.3, 0.71, k), mix(0.45, 1, k), mix(0.1, 0.23, k), materials.glow]
  const turn = rotate(-0.36, 0, 0)
  const patch: Transform3 = (p) => hat(add([-45, 264, 144], turn(p)))
  cushion(m, patch, [0, 0, 0], [13, 13, 4], dye(night, 'rubber'), 0.32, 4)
  cushion(m, patch, [0, 0, 4], [9, 9, 2], light, 0.32, 4)
  c.light(patch, [0, 0, 4], 14, light, 1.2 + 1.2 * k)
}

function fanCap({ m, q }: ItemContext, hat: Transform3): void {
  const [, rain, teal, , lamp] = palettes.N6
  knitDome(m, hat, 162, dye(rain, 'canvas'), undefined, low)
  // Follow the curve of the front panel but keep the salvaged tape's two stripes straight.
  const tape = paint('canvas', '#315756', { second: '#c3a257', kind: 'diag' })
  m.grid(12, 8, (u, v) => {
    const x = mix(-22, 22, u)
    const y = mix(-13, 13, v)
    const z = 121 + 0.36 * x + 0.24 * y - 0.004 * x * x
    m.point(hat([-46 + x, 236 + y, z]), [14 * u, 6 * v - 2], tape.mat, tape.flow)
  })
  // Three blades on the crown turn five times per 10 s.
  const spin = tau * q.time * 0.5
  const hub: Vec3 = [0, 150, 18]
  const enamel = dye(teal, 'enamel')
  const tip = dye(lamp, 'enamel')
  for (let i = 0; i < 3; i += 1) {
    const a = spin + i * tau / 3
    const blade: Transform3 = ([x, y, z]) => hat(add(hub, [x * cos(a) - y * sin(a), z + 0.6 * y - 6, x * sin(a) + y * cos(a)]))
    m.grid(8, 3, (u, v) => {
      const r = mix(8, 62, u)
      m.point(blade([r, mix(-9, 9, v) * (1 - 0.4 * u), 2 * sin(PI * v)]), [u * 8, v * 3], u === 1 ? tip : enamel)
    })
  }
  m.oval(add(hub, [0, -8, 0]), [9, 5, 9], dye(lamp, 'metal'), hat, 6)
  m.tube((t) => hat(add(hub, [0, mix(-4, 16, t), 0])), 3, dye('#9aa0a8', 'brushed'), 3, 6)
}

export const capItems = {
  'alley-newsboy-cap': hatItem(newsboyCap),
  'alley-dot-workcap': hatItem(dotWorkcap),
  'alley-sweep-cap': hatItem(sweepCap),
  'neon-pixel-beanie': hatItem(pixelBeanie),
  'neon-fan-cap': hatItem(fanCap)
} satisfies ItemDrawers
