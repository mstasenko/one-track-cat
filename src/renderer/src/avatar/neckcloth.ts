import { add, blend4, cos, mix, PI, scale, sin, smooth, sub, tau, type Mesh } from './mesh'
import { materials, paint } from './finishes'
import { clothSway, knotFrame, neckFit } from './fit'
import { neckBand, neckCord, tether } from './charms'
import { palettes } from './palettes'
import { cushion, dye, effectiveSegs, seam } from './tailoring'
import type { ItemContext, ItemDrawers, Vec3, Vec4 } from './types'

// Cloth at the neck: kerchiefs, bows, ties, collars and ruffs. The knot frame sits at the throat (x right, y down,
// z towards the viewer); swings and pulses close on the 10 s clock.

interface Ink { mat: Vec4; flow: Vec4 }

/** A ribbon along `centre`, `side(t)` its half-width vector; uv runs `periods` pattern periods along it. */
function ribbon(m: Mesh, centre: (t: number) => Vec3, side: (t: number) => Vec3, ink: Ink, periods = 4): void {
  m.grid(2, 18, (u, t) => m.point(add(centre(t), scale(side(t), 2 * u - 1)), [8 * periods * t, 2 * u], ink.mat, ink.flow))
}

/** A triangle of cloth from the band down the chest, with half-width w and length h. */
function chestPoint(c: ItemContext, w: number, h: number, ink: Ink, lag: number, radius: number): (u: number, v: number) => Vec3 {
  const { m, q } = c
  const knot = knotFrame(c)
  const { W } = neckFit(q, c.head, c.body)
  const at = (u: number, v: number): Vec3 => {
    const x = (2 * u - 1) * w * (1 - v)
    const cloth = knot([x + lag * q.roll * v * v, h * v - 4, 14 + 10 * sin(PI * v) * (1 - (2 * u - 1) ** 2) + 6 * v])
    // Sew the top edge into the band, blending out to the swinging cloth over the first quarter.
    if (v >= 0.25) return cloth
    const a = x / 210
    const band = W(a, 562 + 21 * cos(a), 7 + radius)
    return add(band, scale(sub(cloth, band), smooth(0, 0.25, v)))
  }
  const across = 8 * Math.round(w / 40)
  m.grid(14, 12, (u, v) => m.point(at(u, v), [across * u, h * v * 0.2], ink.mat, ink.flow), false, [10, 12])
  return at
}

function triangleBandana(c: ItemContext): void {
  const { m } = c
  const [, brick, oat] = palettes.A1
  const dots = paint('canvas', brick, { second: oat, kind: 'dots' })
  neckBand(c, 5, dots, 21, 14)
  const at = chestPoint(c, 64, 78, dots, -0.6, 5)
  for (const u of [0.055, 0.945]) seam(m, (t) => add(at(u, t * 0.97), [0, 0, 1.5]), 7, dye(oat, 'silk'), 1.85)
}

function denimKerchief(c: ItemContext): void {
  const { m } = c
  const [, denim, , thread, brass] = palettes.A5
  const pin = paint('canvas', denim, { second: thread, kind: 'pin' })
  neckBand(c, 4.5, pin, 21, 14)
  const at = chestPoint(c, 52, 64, pin, -0.4, 4.5)
  // The lower corner shares the top seam, then falls to the right behind the striped flap.
  const knot = knotFrame(c)
  const offset = sub(knot([20, 10, -8]), knot([0, 0, 0]))
  const fold = (u: number, v: number): Vec3 => add(at(mix(0.15, 0.95, u), v), scale(offset, v))
  const backing = dye('#304460', 'canvas')
  m.grid(12, 12, (u, v) => m.point(fold(u, v), [u * 8, v * 10], backing), false, [8, 12])
  seam(m, (t) => add(fold(0.94, mix(0.3, 1, t)), [0, 0, 1.5]), 5, dye(thread, 'silk'), 1.7)
  m.oval(add(at(0.73, 0.34), [0, 0, 2]), [5.8, 5.8, 3.5], dye(brass, 'metal'), undefined, 9)
}

/** Two loops and two tails of a bow at the knot; tails trail the roll. */
function bowLoops(c: ItemContext, loop: Ink, tail: Ink, size: number, width: number, aglet?: Vec4): void {
  const { m, q } = c
  const knot = knotFrame(c)
  const sway = 3 * sin(tau * q.time * 0.2) - 0.8 * q.roll
  for (const s of [-1, 1]) {
    // Each loop is a ring of ribbon facing the viewer: from 55 % of the way out from its centre to its edge.
    const centre: Vec3 = [s * size * 0.55, 0, 22]
    const edge = (t: number): Vec3 => [s * size * (0.5 - 0.5 * cos(tau * t)) * 1.1, -size * 0.42 * sin(tau * t), 22 + 4 * sin(PI * t)]
    m.grid(20, 2, (u, v) => {
      const e = edge(u)
      const k = mix(0.55, 1, v)
      m.point(knot([mix(centre[0], e[0], k), mix(centre[1], e[1], k), mix(centre[2], e[2], k)]), [8 * u, 2 * v], loop.mat, loop.flow)
    })
    const tl = (t: number): Vec3 => knot([s * (4 + size * 0.35 * t) + sway * t * t, 6 + size * 1.1 * t, 20 - 4 * t])
    ribbon(m, tl, () => [width * 0.9, 0, 0] as Vec3, tail, 2)
    if (aglet) {
      // Crimp the sleeve onto the last quarter of the moving lace.
      const end = ([x, y, z]: Vec3): Vec3 => add(tl(0.875 + 0.125 * y), [x, 0, z])
      cushion(m, end, [0, 0, 0], [width, 1, 2.5], aglet, 0.3, 6)
    }
  }
  cushion(m, knot, [0, 0, 22], [width * 1.1, width * 1.2, width * 0.8], loop.mat, 0.45, 6)
}

function shoelaceBow(c: ItemContext): void {
  const [, tarp, putty] = palettes.A2
  const bars = paint('canvas', tarp, { second: putty, kind: 'bars' })
  neckCord(c, 4, bars.mat, 21)
  tether(c, knotFrame(c)([0, 0, 22]), bars.mat, 4, 21)
  bowLoops(c, bars, bars, 38, 7, dye(palettes.A5[4], 'brushed'))
}

function bookmarkBow(c: ItemContext): void {
  const [, teal, cream, copper] = palettes.W2
  const attach = neckCord(c, 3, dye(teal, 'silk'), 21)
  attach(knotFrame(c)([0, 0, 20]))
  bowLoops(c, paint('silk', cream, { second: teal, kind: 'pin' }), paint('silk', copper, { second: copper, kind: 'bars' }), 44, 7)
}

function outlineBow(c: ItemContext): void {
  const { m, q } = c
  const [, chrome, ink] = palettes.N5
  neckCord(c, 4, dye(ink, 'rubber'), 21)
  const knot = knotFrame(c)
  const { W } = neckFit(q, c.head, c.body)
  const anchor = W(0, 583, 11)
  const socket = sub(knot([0, 0, 22]), anchor)
  m.tube((t) => add(anchor, scale(socket, t)), 4.5, dye(chrome, 'brushed'), 3, 6)
  // A bow drawn as one glowing outline; it pulses twice per 10 s.
  const k = 0.5 + 0.5 * cos(tau * q.time * 0.2)
  const lit: Vec4 = [1, mix(0.36, 0.6, k), mix(0.56, 0.75, k), materials.glow]
  for (const s of [-1, 1]) m.tube((t) => {
    const a = tau * t
    const u = 0.5 - 0.5 * cos(a)
    return knot([s * 44 * u, -26 * sin(a) * (0.18 + u), 22])
  }, 3, lit, effectiveSegs(m, 64, 26), 6)
  m.oval([0, 0, 22], [8, 10, 6], dye(chrome, 'metal'), knot, 8)
  // Its pink light falls on the chin and chest.
  c.light(knot, [0, 0, 22], 20, lit, 1.4)
}

function stripeTie(c: ItemContext): void {
  const { m, q } = c
  const [, rust, slate, sand, steel] = palettes.W3
  const diag = paint('silk', rust, { second: slate, kind: 'diag' })
  const attach = neckCord(c, 6, dye('#f2efe6', 'silk'), 21)
  const knot = knotFrame(c)
  attach(knot([0, 2, 12]))
  const blade = (x: number, v: number, lift = 0): Vec3 => {
    const w = 12 + v * 14 - 26 * smooth(0.84, 1, v)
    return knot([x * w + q.roll * 0.7 * v, 10 + 96 * v, 14 + 6 * (1 - x * x) + 16 * v + lift])
  }
  m.grid(12, 24, (u, v) => m.point(blade(2 * u - 1, v), [u * 6, v * 22], diag.mat, diag.flow))
  cushion(m, knot, [0, 2, 18], [14, 13, 9], diag.mat, 0.4, 6, diag.flow)
  // A quill tie pin across the blade.
  m.tube((t) => blade(mix(-1.15, 1.15, t), 0.4, 1.5), 2.2, dye(steel, 'metal'), 10, 6)
  m.oval(blade(1, 0.4, 2), [7, 4, 2.5], dye(sand, 'feather'), undefined, 6)
}

function wingCollar(c: ItemContext): void {
  const { m } = c
  const [, ink, parchment] = palettes.W7
  const { W } = neckFit(c.q, c.head, c.body)
  const paper = dye(parchment, 'paper')
  // A tall stand collar, open at the throat, with its two front tips folded down into wings, and a small black bow.
  const stand = (a: number, f: number): Vec3 => W(a, 538 + 19 * cos(a) + 28 * f, 8 + 4 * f)
  m.grid(96, 4, (u, f) => m.point(stand(PI * mix(-0.93, 0.93, u) + PI, f), [60 * u, 4 * f], paper))
  const knot = knotFrame(c)
  for (const s of [-1, 1]) {
    const wing = (u: number, v: number): Vec3 => knot([s * (6 - 5 * v + 22 * u * (1 - 0.5 * v)), -24 + 22 * v + 8 * u, 18 + 2 * v])
    m.grid(4, 4, (u, v) => m.point(wing(u, v), [u * 4, v * 4], paper))
    m.grid(1, 4, (u, v) => m.point(u ? wing(1, v) : stand(s * 0.07 * PI, v), [u * 8, v * 4], paper))
  }
  const silk = paint('silk', ink)
  bowLoops(c, silk, silk, 22, 5.6)
}

function mantleCollar(c: ItemContext): void {
  const { m } = c
  const [, plum, , cream, brass] = palettes.W1
  const { band } = neckFit(c.q, c.head, c.body)
  // A plush shoulder collar with a velvet lining showing at the edge and a round clasp.
  const fleece = (a: number, f: number): Vec3 => add(band(a, f, false), [0, 18 * f, 6 * f])
  m.grid(96, 10, (u, f) => m.point(fleece(tau * (u - 0.5), f), [80 * u, 10 * f], dye(cream, 'fleece')))
  m.tube((u) => add(fleece(tau * (u - 0.5), 1), [0, 1, 1]), 4, dye(plum, 'velvet'), 64, 6)
  const knot = knotFrame(c)
  const offset = sub(fleece(0, 0.5), knot([0, 0, 0]))
  const clasp = (p: Vec3): Vec3 => add(offset, knot(p))
  m.oval([0, 4, 0], [14, 14, 6], dye(brass, 'metal'), clasp, 12)
  m.oval([0, 4, 5], [9, 9, 4], dye(plum, 'enamel'), clasp, 10)
}

/** Short tufts round the neck band, `n` of them, `len` long; `tip` colours the last third. */
function ruff(c: ItemContext, n: number, len: number, mat: Vec4, tip: (i: number) => Vec4, r: number, drop = 6): void {
  const { m, q } = c
  const { W } = neckFit(q, c.head, c.body)
  for (let i = 0; i < n; i += 1) {
    const a = tau * i / n
    const root = W(a, 562 + 19 * cos(a), 12)
    const out = W(a, 562 + 19 * cos(a) + drop, 12 + len)
    // Each fibre flutters on the 10 s clock; clothSway leans every tip the same way.
    const flutter = 1.5 * sin(tau * (q.time * 0.3 + i / n)) + 0.6 * clothSway(q)
    const at = (t: number): Vec3 => [mix(root[0], out[0], t) + flutter * t, mix(root[1], out[1], t) + 4 * t * t, mix(root[2], out[2], t)]
    m.tube((t) => at(t * 0.7), r, mat, 3, 4)
    m.tube((t) => at(0.7 + 0.3 * t), (t) => r * (1 - 0.6 * t), tip(i), 2, 4)
  }
}

function downRuff(c: ItemContext): void {
  const { m, q } = c
  const [, heather, bone] = palettes.W8
  const root = blend4(dye(heather, 'fleece'), dye(bone, 'fleece'), 0.6)
  const ivory = dye('#fff9ed', 'fleece')
  neckCord(c, 9, root, 19, PI)
  const { W } = neckFit(q, c.head, c.body)
  // Alternate long down with a shorter, fuller row. Cup each vane and lay the tips away from the throat.
  for (let i = 0; i < 54; i += 1) {
    const a = tau * i / 54
    const upper = i % 2 === 1
    const drop = (upper ? 16 : 25) + 3 * sin(7 * a) + 2 * cos(11 * a)
    const flutter = 1.5 * sin(tau * (q.time * 0.3 + i / 54)) + 0.6 * clothSway(q)
    m.grid(4, 4, (u, v) => {
      const w = 2 * u - 1
      const t = v * (1 - 0.38 * w * w)
      const angle = a + 0.15 * w + 0.08 * sin(a) * t
      const y = 562 + 19 * cos(angle) - (upper ? 6 : 2) + drop * t
      const depth = 16 + (upper ? 22 : 14) * t + 7 * (1 - w * w) * sin(PI * v)
      const [x, h, z] = W(angle, y, depth)
      m.point([x + flutter * v, h, z], [8 * u + 3 * i, 5 * v], blend4(root, ivory, t))
    }, false, [4, 4])
  }
}

function fibreRuff(c: ItemContext): void {
  const { q } = c
  const [, ink, , cyan, pink] = palettes.N1
  neckCord(c, 4, dye(ink, 'rubber'), 19)
  // The lit tip steps round the ruff, one fibre per 0.25 s, so 40 steps make the 10 s loop.
  const lit = Math.floor(q.time * 4) % 40
  ruff(c, 40, 32, dye('#2a3442', 'rubber'), (i) => dye(i === lit || (i + 20) % 40 === lit ? pink : cyan, 'glow'), 3.4, 18)
  // The tips' cyan light on the chest and chin from the front of the ruff, turning pink each time (every 5 s) one of
  // the two pink tips passes the front.
  const front = (0.5 + 0.5 * cos(PI * lit / 10)) ** 4
  c.light((p) => p, neckFit(q, c.head, c.body).W(0, 596, 40), 20, blend4(dye(cyan, 'glow'), dye(pink, 'glow'), front), 1.8)
}

export const neckclothItems = {
  'alley-triangle-bandana': { draw: triangleBandana },
  'alley-denim-kerchief': { draw: denimKerchief },
  'alley-shoelace-bow': { draw: shoelaceBow },
  'neon-outline-bow': { draw: outlineBow },
  'neon-fibre-ruff': { draw: fibreRuff },
  'school-bookmark-bow': { draw: bookmarkBow },
  'school-stripe-tie': { draw: stripeTie },
  'school-wing-collar': { draw: wingCollar },
  'school-mantle-collar': { draw: mantleCollar },
  'school-down-ruff': { draw: downRuff }
} satisfies ItemDrawers
