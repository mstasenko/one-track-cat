import { abs, add, cos, mix, PI, profile, scale, sin, smooth, tau } from './mesh'
import { materials, paint } from './finishes'
import { knitDome, rolledCuff } from './caps'
import { charmSwing, neckCord, tether } from './charms'
import { hatItem, knotFrame } from './fit'
import { palettes } from './palettes'
import { cushion, dye, effectiveSegs, seam } from './tailoring'
import type { ItemContext, ItemDrawers, Transform3, Vec3, Vec4 } from './types'

// Alley-cat and neon-city street gear in the A and N palettes. Motion uses whole cycles per 10 s so every loop
// closes on the avatar clock.

function watchCap({ m }: ItemContext, hat: Transform3): void {
  const [, brick, oat, ochre] = palettes.A1
  knitDome(m, hat, 158, dye(brick, 'knit'))
  rolledCuff(m, hat, 15, 22, dye(oat, 'knit'))
  // Bend the label over the roll in both directions so its ends sit in the knit.
  const patch: Transform3 = ([x, y, z]) => {
    const a = -0.32 + x / 131
    const r = 131 + z - 0.017 * y * y
    return hat([r * sin(a), 256 + 9 * cos(a) + y, 18 + (r + 5) * cos(a)])
  }
  const cloth = paint('canvas', '#243951', { second: '#435878', kind: 'check' })
  cushion(m, patch, [0, 0, 0], [29, 15, 3], cloth.mat, 0.3, 9, cloth.flow)
  for (const s of [-1, 1]) seam(m, (t) => patch([24 * s, mix(-11, 11, t), 3]), 2, dye(ochre, 'silk'), 1.6)
  const thread = dye('#ffdfa0', 'silk')
  m.tube((t) => patch([mix(-12, 12, t), 0, 3.5]), 2.3, thread, 6, 5)
  m.oval([14, 0, 3.5], [5.8, 5.4, 2.4], thread, patch, 6)
  for (const [x, h] of [[-6, 5.4], [0, 7.4], [6, 6.2]] as const) {
    m.tube((t) => patch([x + 2 * t, mix(-h, h, t), 3.5]), 2, thread, 4, 5)
  }
  for (const s of [-1, 1]) m.tube((t) => patch([-11 - 7 * t, s * 6.5 * t, 3.5]), 2.2, thread, 4, 5)
}

// The top of a street cone up to its rounded tip; the base overhangs the skull so the crown never shows through.
const cone: readonly (readonly number[])[] = [[0, 262, 138], [0.35, 200, 102], [0.7, 132, 60], [0.9, 76, 22], [1, 58, 3]]

function coneTip({ m }: ItemContext, hat: Transform3): void {
  const at = (a: number, v: number, lift = 0): Vec3 => {
    const [y = 0, r = 0] = profile(cone, v)
    // A soft dent on the left side where the cone was stepped on.
    const dent = 1 - 0.07 * smooth(0.5, 0, abs(a - 4.4)) * sin(v * PI)
    return hat([(r * dent + lift) * sin(a) * 1.03, y, 16 + (r * dent + lift) * cos(a) * 0.96])
  }
  const orange = palettes.A2[3]
  m.grid(72, 20, (u, v) => m.point(at(PI + u * tau, v), [u * 30, v * 18], dye(orange, 'rubber')), true)
  // A gouge in the lower edge of the reflective tape exposes the orange rubber.
  m.grid(72, 3, (u, v) => {
    const a = PI + u * tau
    const nick = 0.076 * smooth(0.21, 0, abs(a - 5.5))
    m.point(at(a, mix(0.42 + nick, 0.58, v), 1.6), [u * 30, v * 3], dye('#e5e6de', 'brushed'))
  }, true, [56, 3])
  const [tipY = 0, tipR = 0] = profile(cone, 1)
  m.grid(12, 2, (u, v) => {
    const a = u * tau
    m.point(hat([tipR * v * sin(a) * 1.03, tipY, 16 + tipR * v * cos(a) * 0.96]), [u, v], dye(orange, 'rubber'))
  })
  m.tube((u) => at(u * tau, 0, 4), 8, dye(palettes.A4[1], 'rubber'), 72)
}

function antennaBeanie({ m, q }: ItemContext, hat: Transform3): void {
  const [, ash, graphite, signal] = palettes.N2
  knitDome(m, hat, 146, dye(ash, 'knit'))
  // Signal stripes knitted into the cuff, eight around the head.
  const cuff = paint('knit', graphite, { second: signal, kind: 'bars' })
  rolledCuff(m, hat, 10, 18, cuff.mat, cuff.flow)
  // The spring tip lags the head roll and bobs with the bounce; the sway closes in 10 s (5 cycles).
  const sway = -0.9 * q.roll + 3 * sin(tau * q.time * 0.5)
  const coil = (t: number): Vec3 => hat([
    6 * cos(6 * tau * t) + sway * t * t,
    147 - 80 * t + 2 * q.bounce * t,
    16 + 6 * sin(6 * tau * t)
  ])
  m.oval([0, 143, 16], [11, 7, 11], dye('#ac7049', 'brushed'), hat, 6)
  m.tube(coil, 2.4, dye('#c9ccd2', 'brushed'), effectiveSegs(m, 96, 60), 4)
  const tip = coil(1)
  const blink = 0.5 + 0.5 * sin(tau * q.time * 0.5)
  const bead: Vec4 = [mix(0.35, 1, blink), mix(0.08, 0.29, blink), mix(0.12, 0.24, blink), materials.glow]
  m.oval(tip, [8, 8, 8], bead, (p) => p, 8)
}

function bellCollar(c: ItemContext): void {
  const { m, q } = c
  neckCord(c, 9, dye(palettes.A1[1], 'leather'))
  const knot = knotFrame(c)
  const swing = charmSwing(q, 1)
  const brass = dye('#d7a53d', 'metal')
  const bell: Transform3 = (p) => knot(add([0, 4, 10], swing(scale(p, 1.4))))
  tether(c, bell([0, -6, -6]), brass, 9)
  m.tube((t) => bell([0, -6 + 6 * cos(tau * t), 6 * sin(tau * t)]), 2.8, brass, 24, 6)
  m.oval([0, 13, 0], [13, 13, 13], brass, bell, 24)
  // Project the slit onto the front hemisphere so the middle stays visible on the convex shell.
  const face = (x: number, y: number): Vec3 => bell([x, 13 + y, Math.sqrt(13 ** 2 - x * x - y * y)])
  const slot = dye('#211a16', 'matte')
  m.tube((t) => face(mix(-8, 8, t), 4), 2.2, slot, 14, 6)
  m.tube((t) => face(0, mix(4, 12.5, t)), 2.2, slot, 12, 6)
  for (const s of [-1, 1]) m.oval(face(s * 8, 4), [3.1, 3.1, 2.8], slot, undefined, 7)
}

export const alleyItems = {
  'alley-watch-cap': hatItem(watchCap),
  'alley-cone-tip': hatItem(coneTip),
  'neon-antenna-beanie': hatItem(antennaBeanie),
  'alley-bell-collar': { draw: bellCollar }
} satisfies ItemDrawers
