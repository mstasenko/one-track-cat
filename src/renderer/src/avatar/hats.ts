import { abs, add, cos, mix, PI, profile, rotate, sin, smooth, tau, type Mesh } from './mesh'
import { materials, paint } from './finishes'
import { hatFrame, hatItem } from './fit'
import { palettes } from './palettes'
import { cushion, dye, polyFan } from './tailoring'
import type { ItemContext, ItemDrawers, Transform3, Vec2, Vec3, Vec4 } from './types'

// Turned hats: a crown lathe from rows [v, y, radius, optional half-width] and a brim whose width follows the angle.
// The brims sit over the cuff line and lift at the sides so the ears fit under them (`brim` fit).

type Rows = readonly (readonly number[])[]

type RingTransform = (p: Vec3, height: number, depth: number) => Vec3

function lathe(m: Mesh, xf: RingTransform, rows: Rows, mat: Vec4, flow?: Vec4, around = 72, along = 16): (a: number, v: number, out?: number) => Vec3 {
  const at = (a: number, v: number, out = 0): Vec3 => {
    const [y = 0, r = 0, w = r] = profile(rows, v)
    const depth = (r + out) * 1.05
    return xf([(w + out) * sin(a), y + 6 * cos(a) * v, 18 + depth * cos(a)], y, depth)
  }
  // Straw uses the second coordinate as a lightness ramp along the weave.
  const rowsV = mat[3] === materials.straw ? 1 : 20
  m.grid(around, along, (u, v) => m.point(at(tau * u, v), [u * 48, v * rowsV], mat, flow), true)
  return at
}

/** A brim from the crown edge; `width(a)` is its outer radius, `droop` bends the edge down, `wave` ripples it. */
function brim(m: Mesh, xf: Transform3, width: (a: number) => number, droop: number, wave: number, mat: Vec4, edge: Vec4, flow?: Vec4): (a: number) => Vec3 {
  const at = (a: number, v: number): Vec3 => {
    const r = mix(112, width(a), v)
    const lift = 14 * smooth(0.5, 0, abs(cos(a)))
    return xf([r * sin(a), 252 + 7 * cos(a) - lift * v + v * v * (droop + wave * sin(6 * a + 0.5)), 18 + r * 1.04 * cos(a)])
  }
  const rowsV = mat[3] === materials.straw ? 1 : 8
  m.grid(96, 8, (u, v) => m.point(at(tau * u, v), [u * 70, v * rowsV], mat, flow), true)
  m.tube((u) => at(tau * u, 1), 3, edge, 80, 6)
  return (a) => at(a, 1)
}

function bucketHat({ m }: ItemContext, hat: Transform3): void {
  const [, moss, rust] = palettes.A3
  const cloth = dye(moss, 'canvas')
  // A dented crown and a soft brim that droops all round.
  const dent: Transform3 = ([x, y, z]) => hat([x, y + 8 * smooth(200, 180, y) * smooth(30, 0, abs(x)), z])
  const at = lathe(m, dent, [[0, 184, 4], [0.12, 186, 84], [0.5, 206, 104], [1, 254, 114]], cloth)
  brim(m, hat, () => 168, 22, 5, cloth, dye(rust, 'canvas'))
  const webbing = dye('#997044', 'canvas')
  m.grid(72, 3, (u, v) => m.point(at(tau * u, mix(0.78, 0.95, v), 1.6), [u * 48, v * 4], webbing), true)
  // Sit both eyelets on the sloping canvas, with shadow inside the metal lip.
  for (const side of [-1, 1]) {
    const vent = (t: number, r: number): Vec3 => at(side * 0.9 + 0.092 * r * cos(tau * t), 0.59 + 0.095 * r * sin(tau * t), 1.8)
    m.grid(20, 2, (u, v) => m.point(vent(u, v), [u, v], dye('#28251e', 'matte')))
    m.tube((t) => vent(t, 1), 2.8, dye(palettes.A5[4], 'metal'), 20, 6)
  }
}

function stormHat({ m, head }: ItemContext, hat: Transform3): void {
  const [, tarp, , orange] = palettes.A2
  const slick = dye(orange, 'rubber')
  lathe(m, hat, [[0, 176, 4], [0.15, 178, 88], [0.6, 210, 110], [1, 254, 115]], slick)
  // Short at the front, long over the nape, as storm hats are cut.
  const rim = brim(m, hat, (a) => 150 + 70 * smooth(0.3, -1, cos(a)), 16, 2, slick, dye(tarp, 'rubber'))
  const toggle: Vec3 = [0, 560, 178]
  for (const s of [-1, 1]) {
    // The brim can tip independently. Guide the cord around the cheek to the fixed toggle.
    const cord: Rows = [
      [0, ...rim(s * 1.7)], [0.38, ...head([s * 190, 375, 85])], [0.7, ...head([s * 155, 475, 135])],
      [0.87, ...head([s * 95, 530, 178])], [1, ...head(toggle)]
    ]
    m.tube((t) => {
      const [x = 0, y = 0, z = 0] = profile(cord, t)
      return [x, y, z]
    }, 3.6, dye(tarp, 'canvas'), 32, 6)
  }
  cushion(m, head, toggle, [14, 10, 8], dye('#a57a4c', 'wood'), 0.62, 7)
}

function botanistHat({ m }: ItemContext, hat: Transform3): void {
  const [, moss, ochre, cream, brown] = palettes.W4
  const straw = dye(ochre, 'straw')
  const at = lathe(m, hat, [[0, 186, 4], [0.12, 188, 90], [0.6, 214, 108], [1, 254, 114]], straw)
  brim(m, hat, () => 186, 10, 3, straw, dye(brown, 'leather'))
  m.tube((u) => at(tau * u, 0.86, 2), 6, dye(moss, 'canvas'), 64, 6)
  // Two seed packets tucked in the band and a snail resting on the brim.
  for (const [a, tilt] of [[0.62, 0.2], [0.92, -0.15]] as const) {
    const xf: Transform3 = (p) => add(at(a, 0.8, 6), rotate(a, 0, tilt)(p))
    cushion(m, xf, [0, -10, 0], [12, 16, 1.5], dye(cream, 'paper'), 0.2, 4)
  }
  const snail: Transform3 = (p) => hat(add([-92, 248, 128], p))
  m.oval([0, 0, 0], [13, 5, 6], dye('#cdbb94', 'matte'), snail, 6)
  m.tube((t) => snail([2 + 7 * t * cos(5 * t), -8 - 7 * t * sin(5 * t), 0]), (t) => 5 * (1 - 0.7 * t), dye(moss, 'enamel'), 16, 6)
}

function toadstoolCap({ m }: ItemContext, hat: Transform3): void {
  const [, , , parchment] = palettes.W3
  const dots = paint('canvas', '#c0392b', { second: parchment, kind: 'dots' })
  const at = lathe(m, hat, [[0, 148, 0], [0.3, 160, 84], [0.7, 206, 146], [1, 236, 154]], dots.mat, dots.flow)
  m.tube((u) => at(tau * u, 1), 4, dye(parchment, 'fleece'), 72, 6)
  // Warm shadows between the radial gills under the rolled edge.
  const gills = paint('paper', parchment, { second: '#956342', kind: 'bars' })
  m.grid(72, 3, (u, v) => {
    const a = tau * u
    const r = mix(154, 112, v)
    m.point(hat([r * sin(a), 236 + 14 * v + 6 * cos(a), 18 + r * 1.05 * cos(a)]), [u * 192, v * 3], gills.mat, gills.flow)
  })
}

/** A beret: a soft disc slumped to the viewer's right; returns its surface sampler. */
function beret(c: ItemContext, mat: Vec4, flow?: Vec4): (a: number, v: number, out?: number) => Vec3 {
  const hat = hatFrame(c)
  const tip = rotate(0, 0, -0.14)
  const turn = smooth(0, 45, abs(c.q.yaw))
  const slump: RingTransform = ([x, y, z], height, depth) => {
    // Tip each whole ring about the top of the hat. On a turn, the brow comes forward and the nape shortens.
    const w = smooth(231, 159, height)
    const [tx, ty] = tip([x, y - 165, z])
    const u = mix(x, tx + 12, w)
    const h = mix(y, ty + 167, w)
    const band = 5 + 0.21 * turn * depth + (0.86 - 0.1 * turn) * (z - 18)
    return hat([u, h, mix(band, z, w)])
  }
  const felt: Rows = [[0, 157, 4, 4], [0.3, 159, 112, 107], [0.62, 179, 143, 121], [0.86, 226, 124, 105], [1, 242, 108, 100]]
  return lathe(c.m, slump, felt, mat, flow, 80, 18)
}

function quillBeret(c: ItemContext): void {
  const { m, q } = c
  const [, heather, bone, moss] = palettes.W8
  const at = beret(c, dye(heather, 'fleece'))
  m.tube((u) => at(tau * u, 1), 4, dye(moss, 'fleece'), 64, 6)
  // Bow the quill clear of the felt as it lags the head roll (2 sways per 10 s).
  const root = at(-0.55, 0.86, 4.5)
  const sway = 0.9 * q.roll + 4 * sin(tau * q.time * 0.2)
  const shaft = (t: number): Vec3 => add(root, [-80 * t + sway * t * t, -144 * t + 30 * t * t, 64 * sin(PI * t)])
  m.tube(shaft, (t) => 3.4 * (1 - 0.6 * t), dye(bone, 'silk'), 20, 6)
  vane(m, shaft, 2.3, dye(bone, 'feather'), -1)
}

/** A feather vane along `shaft` from 0.2 to its tip, `width` times the quill's; mirror across a left-leaning shaft. */
export function vane(m: Mesh, shaft: (t: number) => Vec3, width: number, mat: Vec4, side = 1): void {
  const pts: Vec2[] = []
  for (let i = 0; i <= 10; i += 1) pts.push([-11 * width * sin(PI * i / 10), i / 10])
  for (let i = 10; i >= 0; i -= 1) pts.push([7 * width * sin(PI * i / 10), i / 10])
  polyFan(m, ([x, y]) => add(shaft(mix(0.2, 1, y)), [side * x * 0.6, x * 0.5, side * x * 0.3]), pts, mat, 0, [0, 0.6])
}

function inkblotBeret(c: ItemContext): void {
  const { m } = c
  const [, ink, parchment, , brass] = palettes.W7
  const speckle = paint('fleece', parchment, { second: ink, kind: 'speckle' })
  const at = beret(c, speckle.mat, speckle.flow)
  m.tube((u) => at(tau * u, 1), 4, dye(ink, 'fleece'), 64, 6)
  // Follow the slumped felt around the brow. Behind the nib, a round splash with soft lobes and three flung drops: sharp
  // points read as a star badge.
  const nib: Transform3 = ([x, y, z]) => at(-0.12 + x / 126, 0.86 + y / 210, z)
  const blot = dye(ink, 'fleece')
  const splash: Vec2[] = []
  for (let i = 0; i < 24; i += 1) {
    const a = tau * i / 24
    const r = 25 + 3 * sin(3 * a + 1) + 2 * sin(5 * a + 0.4)
    splash.push([1.15 * r * cos(a), 0.85 * r * sin(a)])
  }
  polyFan(m, nib, splash, blot, 2.5, [0, 0])
  for (const [x, y, r] of [[-38, 12, 4], [35, -15, 3.4], [39, 9, 2.6]] as const) m.oval([x, y, 2.5], [r, r, 1.2], blot, nib, 6)
  polyFan(m, nib, [[0, -24], [14, -3], [9, 8], [9, 16], [-9, 16], [-9, 8], [-14, -3]],
    dye(brass, 'brushed'), 6, [0, 0])
  const slit = dye(ink, 'matte')
  m.tube((t) => nib([0, mix(-20, -2, t), 6.5 + 0.5 * t]), (t) => 0.6 + 2 * t, slit, 6, 6)
  m.oval([0, -2, 6.5], [4.6, 4.6, 2], slit, nib, 8)
}

export const turnedHats = {
  'alley-bucket-hat': hatItem(bucketHat),
  'alley-storm-hat': hatItem(stormHat),
  'school-botanist-hat': hatItem(botanistHat),
  'school-toadstool-cap': hatItem(toadstoolCap),
  'school-quill-beret': { draw: quillBeret },
  'school-inkblot-beret': { draw: inkblotBeret }
} satisfies ItemDrawers
