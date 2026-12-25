import { add, cos, mix, PI, profile, rotate, sin, smooth, sub, tau } from './mesh'
import { paint } from './finishes'
import { bill, knitDome, low, type Rows } from './caps'
import { hatItem, patchFrame } from './fit'
import { vane } from './hats'
import { palettes } from './palettes'
import { dye, polyFan } from './tailoring'
import type { ItemContext, ItemDrawers, Transform3, Vec2, Vec3 } from './types'

// Skullcaps: a close dome to the cuff line (ears tuck) with one feature each. Hat coordinates as in caps.ts.

const flat: Rows = [[0, 2, 2], [0.1, 84, 88], [0.4, 112, 118], [1, 114, 121]]

/** Point on the dome surface at angle a (front 0) and height v from the crown, `out` units proud of it. */
function domeAt(hat: Transform3, rows: Rows, top: number, a: number, v: number, out = 0): Vec3 {
  const [w0 = 0, d0 = 0] = profile(rows, v)
  const w = w0 + out
  const d = d0 + out
  return hat([w * sin(a), top + (262 - top) * v + 10 * cos(a) * v, 16 + d * cos(a)])
}

function knotBandana({ m, q }: ItemContext, hat: Transform3): void {
  const [, brick, oat] = palettes.A1
  const dots = paint('canvas', brick, { second: oat, kind: 'dots' })
  knitDome(m, hat, 160, dots.mat, dots.flow, low)
  // Tie the corners high on the side, keeping both tails in the hat frame as they flap.
  const knot = domeAt((p) => p, low, 160, -1.05, 0.2, 6)
  m.oval(knot, [18, 15, 16], dots.mat, hat, 10)
  for (const s of [-1, 1]) {
    const flap = 5 * sin(tau * (q.time * 0.3 + (s + 1) / 4)) + 1.2 * q.roll
    m.grid(10, 2, (u, v) => {
      const w = mix(-10, 10, v) * sin(PI * u)
      const spread = s * (22 * u + w)
      const p: Vec3 = [spread - 36 * u + flap * u * u, -spread - 36 * u, 6 + 4 * sin(PI * v)]
      m.point(hat(add(knot, p)), [u * 10, v * 3], dots.mat, dots.flow)
    })
  }
}

function tickCap(c: ItemContext, hat: Transform3): void {
  const { m, q } = c
  const [, ink, slate, cyan] = palettes.N1
  const panels = paint('canvas', slate, { second: '#272d38', kind: 'bars' })
  knitDome(m, hat, 150, panels.mat, panels.flow)
  const trim = dye(ink, 'canvas')
  m.oval([0, 149, 16], [9, 5, 9], trim, hat, 8)
  const at = bill(m, hat, 52, trim)
  // Stand the ticks on the lip so they stay visible at eye level, one pass per 2 s.
  m.tube((t) => at(mix(-0.84, 0.84, t), 1), 3.8, dye('#255465', 'enamel'), 36, 6)
  const origin = hat([0, 0, 0])
  for (let i = 0; i < 9; i += 1) {
    const u = ((i / 9 + q.time * 0.5) % 1) * 1.6 - 0.8
    const p = at(u, 1)
    m.tube((t) => add(p, sub(hat([0, mix(-4, 4, t), 3.5]), origin)), 2.6, dye(cyan, 'glow'), 2, 6)
  }
  // The ticks' cyan light from the lip onto the brow.
  c.light(hat, [0, 274, 196], 22, dye(cyan, 'glow'), 1.2)
}

function alchemistCap({ m }: ItemContext, hat: Transform3): void {
  const [, rust, , , steel] = palettes.W3
  knitDome(m, hat, 160, dye(rust, 'leather'), undefined, low)
  const belt = dye('#57322a', 'leather')
  m.grid(96, 10, (u, v) => {
    // Turn the edges into the leather on either side of the raised belt.
    const out = mix(-4, 6, smooth(0, 0.2, Math.min(v, 1 - v)))
    m.point(domeAt(hat, low, 160, tau * u, mix(0.57, 0.87, v), out), [u * 72, v * 5], belt)
  })
  for (let i = 0; i < 8; i += 1) {
    const a = (i + 0.5) * tau / 8
    m.oval(domeAt(hat, low, 160, a, 0.72, 7), [7, 7, 7], dye(steel, 'metal'), (p) => p, 8)
  }
  const gem = domeAt(hat, low, 160, 0, 0.72, 10)
  m.oval(gem, [16, 19, 8], dye(palettes.W1[4], 'brushed'), (p) => p, 12)
  m.oval(add(gem, [0, 0, 6]), [11, 13, 7], dye('#398d83', 'gem'), (p) => p, 8)
}

function featherCap({ m, q }: ItemContext, hat: Transform3): void {
  const [, heather, bone, moss, steel] = palettes.W8
  knitDome(m, hat, 176, dye(heather, 'velvet'), undefined, flat)
  const band = (a: number): Vec3 => hat([116 * sin(a), 252 + 8 * cos(a), 18 + 124 * cos(a)])
  m.tube((u) => band(tau * u), 4, dye(moss, 'velvet'), 64, 6)
  // Fan the plumes from one pin, bowing the quills clear of the velvet as they lag the roll.
  const root = band(0.42)
  const feather = dye(bone, 'feather')
  for (let i = 0; i < 3; i += 1) {
    const sway = 0.7 * q.roll + 3 * sin(tau * (q.time * 0.2 + i / 3))
    const shaft = (t: number): Vec3 => add(root, [
      (15 + 38 * i) * t + sway * t * t,
      -(160 - 14 * i) * t + 30 * t * t,
      26 * sin(PI * t) - (10 + 6 * i) * t
    ])
    m.tube(shaft, (t) => 3.1 * (1 - 0.6 * t), feather, 16, 6)
    vane(m, shaft, 1.9, feather)
  }
  m.oval(add(root, [0, -5, 4]), [15, 14, 9], dye(steel, 'brushed'), (p) => p, 10)
  m.oval(add(root, [0, -5, 10]), [9, 8, 6], dye(moss, 'enamel'), (p) => p, 8)
}

/** Gear outline of `teeth` teeth, radius r. */
function gear(teeth: number, r: number): Vec2[] {
  const pts: Vec2[] = []
  for (let i = 0; i < teeth * 4; i += 1) {
    const a = (i / (teeth * 4)) * tau
    const k = i % 4 < 2 ? 1 : 0.78
    pts.push([r * k * cos(a), r * k * sin(a)])
  }
  return pts
}

function gearCap({ m, q }: ItemContext, hat: Transform3): void {
  const [, rust, , , steel] = palettes.W3
  knitDome(m, hat, 160, dye(rust, 'leather'), undefined, low)
  // Mount each axle normal to the sloping leather before turning the gear. The teeth clear the dome's raised seams.
  const at = (a: number, v: number): Vec3 => domeAt(hat, low, 160, a, v)
  // Aged brass and gunmetal: the flat faces turn up to the sky reflection, where the palette's metals flare white.
  const [brass, gunmetal] = ['#7d5a2c', '#3a3f47']
  const tick = Math.floor(q.time) + smooth(0, 0.25, q.time % 1)
  for (const [a, v, r, dir, mat] of [[-0.38, 0.61, 26, 1, brass], [0, 0.5, 18, -1, gunmetal], [-0.72, 0.47, 16, -1, gunmetal]] as const) {
    const axle = patchFrame(at(a, v), sub(at(a + 0.01, v), at(a - 0.01, v)),
      sub(at(a, v + 0.01), at(a, v - 0.01)), hat([0, 240, 16]))
    const turn = rotate(0, 0, dir * tick * tau / 10)
    polyFan(m, (p) => axle(turn(p)), gear(10, r), dye(mat, 'brushed'), 7, [0, 0])
    m.oval([0, 0, 4], [7, 7, 9], dye(steel, 'metal'), axle, 8)
  }
}

export const skullcapItems = {
  'alley-knot-bandana': hatItem(knotBandana),
  'neon-tick-cap': hatItem(tickCap),
  'school-alchemist-cap': hatItem(alchemistCap),
  'school-feather-cap': hatItem(featherCap),
  'school-gear-cap': hatItem(gearCap)
} satisfies ItemDrawers
