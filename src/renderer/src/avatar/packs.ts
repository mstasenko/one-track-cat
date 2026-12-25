import { add, cos, mix, PI, rotate, scale, sin, tau } from './mesh'
import { materials, paint } from './finishes'
import { neckFit, packFrame } from './fit'
import { palettes } from './palettes'
import { strapPoint } from './harness-pack'
import { glowOf } from './pets/kit'
import { cushion, dye, polyFan, rounded } from './tailoring'
import type { ItemContext, ItemDrawers, Transform3, Vec2, Vec3, Vec4 } from './types'

// Back items worn in the neckwear slot with the `pack` fit. They sit behind the viewer-left shoulder so that a
// good part shows beside the cat's outline; pack coordinates (packFrame): x right, y down, z away from the back.

/** Shoulder straps of the shipped harness path, as plain tubes; `sides` picks one or both shoulders. The path uses
 * the pack transform only for its rear station: a load's anchor takes that place, so the strap leaves the load itself
 * and shows beside the cat's outline (a tie from the load to the rear station hid behind the back). */
function straps(c: ItemContext, mat: Vec4, sides: readonly number[], r = 4, anchor?: (side: number) => Vec3): void {
  const { D, W } = neckFit(c.q, c.head, c.body)
  const K = packFrame(c.body, c.q.bounce)
  for (const s of sides) {
    const rear = anchor?.(s)
    const mount = rear ? () => rear : K
    c.m.tube((v) => strapPoint(s, 0, v, D, mount, W), r, mat, 32, 6)
  }
}

/** A cylinder-like part slung across the back: its axis runs from centre - d * len / 2 to centre + d * len / 2
 * in the pack's x-y plane (d unit, z 0); around(t, a, r) is the point at angle a and radius r about it. */
function slung(K: Transform3, centre: Vec3, d: Vec3, len: number): { axis: (t: number) => Vec3; n: Vec3; around: (t: number, a: number, r: number) => Vec3 } {
  const n: Vec3 = [-d[1], d[0], 0]
  const axis = (t: number): Vec3 => add(centre, [d[0] * len * (t - 0.5), d[1] * len * (t - 0.5), 0])
  return { axis, n, around: (t, a, r) => K(add(axis(t), [r * (n[0] * cos(a)), r * (n[1] * cos(a)), r * sin(a)])) }
}

/** A rolled blanket across the shoulders, rising to the viewer's left, tied twice. */
function bedroll(c: ItemContext): void {
  const { m } = c
  const K = packFrame(c.body, c.q.bounce)
  const [, moss, rust, tan] = palettes.A3
  const d: Vec3 = [0.82, 0.57, 0]
  const { axis, n, around } = slung(K, [-150, -110, 40], d, 380)
  const cloth = paint('canvas', moss, { second: rust, kind: 'pin' })
  m.grid(32, 20, (u, t) => m.point(around(t, tau * u, 34 + 1.5 * sin(5 * tau * t)), [u * 24, t * 40], cloth.mat, cloth.flow))
  // Rolled ends: a disc and the spiral of the roll on it, in the plane across the axis.
  for (const t of [0, 1]) {
    const out = 2 * t - 1
    const end: Transform3 = ([x, y, z]) => K(add(axis(t), [x * n[0] + out * z * d[0], x * n[1] + out * z * d[1], y]))
    const pts: Vec2[] = []
    for (let i = 0; i < 16; i += 1) pts.push([34 * cos(tau * i / 16), 34 * sin(tau * i / 16)])
    polyFan(m, end, pts, cloth.mat, 0.5, [0, 0])
    m.tube((s) => end([s * 30 * cos(3 * tau * s), s * 30 * sin(3 * tau * s), 1.5]), 1.6, dye(rust, 'canvas'), 24, 3)
  }
  const tie = dye(tan, 'straw')
  for (const t of [0.24, 0.76]) m.tube((a) => around(t, tau * a, 36.5), 2.6, tie, 32, 6)
  straps(c, tie, [-1, 1], 4, (s) => around(s < 0 ? 0.24 : 0.76, 0, 36.5))
}

/** Three bound books behind the viewer-left shoulder, strapped and carried on two shoulder straps. */
function bookStrap(c: ItemContext): void {
  const { m } = c
  const K = packFrame(c.body, c.q.bounce)
  const [, ink, parchment, wine, brass] = palettes.W7
  const turn = rotate(0, 0, 0.38)
  const stack: Transform3 = (p) => K(add([-230, -135, 46], turn(scale(p, 1.3))))
  const covers = [dye(wine, 'leather'), dye('#6b4a2e', 'leather'), dye(palettes.W4[1], 'leather')]
  const pages = dye(parchment, 'paper')
  for (let i = 0; i < 3; i += 1) {
    const w = 62 - 7 * i
    const y = 23 - 21 * i
    cushion(m, stack, [3 * i, y, 0], [w, 11, 46 - 3 * i], covers[i] ?? pages, 0.22, 6)
    cushion(m, stack, [3 * i + 8, y, 4], [w - 4, 7.5, 44 - 3 * i], pages, 0.18, 5)
  }
  const strap = dye('#6b4a2e', 'leather')
  // The binding follows the stepped fore-edges. Both shoulder straps fasten to it under the stack.
  const binding = (t: number): Vec3 => {
    const [x, y] = rounded(tau * t, 0.25)
    return stack([4, 2 + 32 * y, (45 + 3 * y) * x])
  }
  m.tube(binding, 3.6, dye(ink, 'leather'), 32, 6)
  m.tube((t) => stack([mix(-22, 26, t), -28 - 18 * sin(PI * t), 0]), 3.2, strap, 12, 6)
  m.oval([4, 23, 48], [6, 5, 3], dye(brass, 'brushed'), stack, 6)
  straps(c, strap, [-1, 1], 4, (s) => binding(0.25 + 0.08 * s))
}

/** Rolled rims seat a solid cap or a lens at each end of the barrel. */
function caseTube(
  c: ItemContext, len: number, r: (t: number) => number, body: Vec4, rim: Vec4, face = rim
): (t: number, a: number, r: number) => Vec3 {
  const { m } = c
  const K = packFrame(c.body, c.q.bounce)
  const { around } = slung(K, [-170, -120, 46], [0.6, 0.8, 0], len)
  m.grid(24, 16, (u, t) => m.point(around(t, tau * u, r(t)), [u * 16, t * 24], body))
  for (const t of [0, 1]) {
    m.tube((a) => around(t, tau * a, r(t)), 4, rim, 24, 6)
    m.grid(24, 3, (u, v) => m.point(around(t + (2 * t - 1) * 0.02 * (1 - v * v), tau * u, r(t) * v), [u, v], face))
  }
  return around
}

function scrollCase(c: ItemContext): void {
  const [, rust, slate] = palettes.W3
  const brass = dye(palettes.W1[4], 'brushed')
  const at = caseTube(c, 300, () => 22, dye(rust, 'leather'), brass)
  for (const t of [0.12, 0.88]) c.m.tube((a) => at(t, tau * a, 22), 3.6, brass, 24, 6)
  straps(c, dye(slate, 'leather'), [-1, 1], 4, (s) => at(s < 0 ? 0.12 : 0.88, 0, 0))
}

function spyglass(c: ItemContext): void {
  const [, rust, , sand, steel] = palettes.W3
  // Three telescoped tubes, each a little narrower.
  const rim = dye(steel, 'metal')
  const at = caseTube(c, 320, (t) => (t < 0.4 ? 20 : t < 0.75 ? 16 : 12.5), dye(sand, 'brushed'), rim, dye('#528b90', 'prism'))
  for (const t of [0.4, 0.75]) c.m.tube((a) => at(t, tau * a, t < 0.5 ? 19 : 15), 2.8, rim, 24, 5)
  straps(c, dye(rust, 'leather'), [-1, 1], 4, (s) => at(s < 0 ? 0.4 : 0.75, 0, 0))
}

function starMap(c: ItemContext): void {
  const [, midnight, , pale] = palettes.W5
  const stars = paint('paper', midnight, { second: pale, kind: 'stars' })
  const { m } = c
  const K = packFrame(c.body, c.q.bounce)
  const { around } = slung(K, [-170, -120, 46], [0.6, 0.8, 0], 300)
  m.grid(24, 16, (u, t) => m.point(around(t, tau * u, 15), [u * 16, t * 40], stars.mat, stars.flow))
  // Curl the parchment margin out beside the guide star, clear of the roll's silhouette.
  const page = (u: number, v: number): Vec3 => around(mix(0.02, 0.98, v), 0.75 - 0.7 * u, 14 + 11 * u * u)
  const edge = dye(palettes.W7[2], 'paper')
  m.grid(4, 6, (u, v) => m.point(page(0.64 * u, v), [u * 8, v * 16], stars.mat, stars.flow))
  m.grid(2, 6, (u, v) => m.point(page(mix(0.64, 1, u), v), [u, v * 16], edge))
  const star: Vec2[] = [[0, -16], [3, -4], [10, 0], [3, 4], [0, 16], [-3, 4], [-10, 0], [-3, -4]]
  const pulse = 0.5 + 0.5 * cos(tau * c.q.time * 0.2)
  polyFan(m, ([x, y]) => around(0.12 + y / 300, PI / 2 + x / 15, 16), star, glowOf('#ffbf6b', pulse))
  straps(c, dye(midnight, 'silk'), [-1, 1], 2.6, (s) => around(s < 0 ? 0.26 : 0.84, 0, 0))
}

function slungBesom(c: ItemContext): void {
  const { m, q } = c
  const [, rust, slate, sand] = palettes.W3
  const K = packFrame(c.body, c.q.bounce)
  const { axis, around } = slung(K, [-160, -150, 46], [-0.55, -0.83, 0], 360)
  m.tube((t) => around(t * 0.7, 0, 0), 5, dye('#7a5a3a', 'wood'), 16, 6)
  // The twig fan rides above the shoulder and trails the roll a little.
  const lag = 0.6 * q.roll
  for (let i = 0; i < 30; i += 1) {
    const a = tau * i / 30
    m.tube((t) => {
      const p = axis(mix(0.68, 1.02, t))
      return K(add(p, [6 * t * cos(a) * (1 + 3 * t) + lag * t, 6 * t * sin(a) * 0.4, 18 * t * sin(a)]))
    }, (t) => 1.8 - 0.6 * t, dye(i % 3 ? sand : '#bc8a48', 'straw'), 3, 3)
  }
  for (const t of [0.68, 0.74]) m.tube((a) => around(t, tau * a, 5), 2.6, dye(rust, 'canvas'), 16, 4)
  straps(c, dye(slate, 'canvas'), [-1, 1], 3, (s) => K(axis(s < 0 ? 0.68 : 0.18)))
}

/** Frame of a boxy pack behind the viewer-left shoulder, turned a little to show its face. */
function boxFrame(c: ItemContext, lift = 0): Transform3 {
  const K = packFrame(c.body, c.q.bounce)
  const turn = rotate(0, 0, 0.3)
  return (p) => K(add([-215, -150 - lift, 52], turn(p)))
}

function shoeboxPack(c: ItemContext): void {
  const { m } = c
  const [, card, ink, red] = palettes.A6
  const xf = boxFrame(c)
  cushion(m, xf, [0, 0, 0], [62, 40, 34], dye(card, 'paper'), 0.15, 6)
  cushion(m, xf, [0, -40, 0], [66, 8, 37], dye(red, 'paper'), 0.15, 5)
  // A length of cloth tape folded under the box.
  const tape = dye(ink, 'canvas')
  cushion(m, xf, [-34, 3, 34], [10, 37, 2], tape, 0.2, 5)
  cushion(m, xf, [-34, 40, 0], [10, 2, 35], tape, 0.2, 5)
  straps(c, dye('#c9a36a', 'straw'), [-1, 1], 3.4, (s) => xf([s * 34, 40, 0]))
}

function fishCrate(c: ItemContext): void {
  const { m } = c
  const [, tarp, , orange] = palettes.A2
  const xf = boxFrame(c)
  const wood = dye('#a27a50', 'wood')
  // Eight slats with gaps, two end boards and a tail fin poking out of the top.
  for (let i = 0; i < 8; i += 1) cushion(m, xf, [0, -36 + i * 10.4, -30], [60, 4, 3], wood, 0.25, 4)
  for (const x of [-58, 58]) cushion(m, xf, [x, 0, 0], [4, 42, 30], wood, 0.25, 4)
  polyFan(m, ([x, y]) => xf([-28 + x, -35 + y, -30]), [[0, 0], [21, -36], [1, -23], [-18, -40]], dye(tarp, 'enamel'), 0, [1, -19])
  straps(c, dye(orange, 'rubber'), [-1, 1], 3.5, (s) => xf([s * 58, 32, 0]))
}

function instrumentCase(c: ItemContext): void {
  const { m } = c
  const [, denim, orange, cream, brass] = palettes.A5
  const xf = boxFrame(c, 20)
  // A waisted case: two lobes and a neck, three blank stickers and a handle.
  cushion(m, xf, [-28, 0, 0], [36, 30, 16], dye(denim, 'leather'), 0.3, 7)
  cushion(m, xf, [30, 0, 0], [26, 24, 15], dye(denim, 'leather'), 0.3, 7)
  cushion(m, xf, [72, 0, 0], [22, 9, 12], dye(denim, 'leather'), 0.3, 5)
  for (const [x, y, ink] of [[-34, -8, orange], [-16, 12, cream], [28, -6, orange]] as const) {
    m.oval([x, y, x > 0 ? 15 : 16], [10, 8, 1.5], dye(ink, 'enamel'), xf, 8)
  }
  m.tube((t) => xf([mix(-16, 20, t), -20 - 19 * sin(PI * t), 0]), 3, dye(brass, 'metal'), 16, 6)
  straps(c, dye('#634433', 'leather'), [-1, 1], 5, (s) => xf([s * 38, 20, 0]))
}

function bindle(c: ItemContext): void {
  const { m, q } = c
  const [, brick, oat] = palettes.A1
  const dots = paint('canvas', brick, { second: oat, kind: 'dots' })
  const K = packFrame(c.body, c.q.bounce)
  const { axis } = slung(K, [-150, -170, 50], [0.75, -0.66, 0], 300)
  m.tube((t) => K(axis(t)), 3.6, dye('#7a5a3a', 'wood'), 12, 6)
  // The bundle hangs from the stick's high end and swings behind the roll (2 swings per 10 s).
  const end = axis(0.06)
  const swing = 5 * sin(tau * q.time * 0.2) + 0.8 * q.roll
  const bag: Transform3 = (p) => K(add(end, [p[0] + swing * (p[1] + 40) / 70, p[1] + 34, p[2]]))
  m.grid(44, 24, (u, v) => {
    const a = tau * u
    const r = (9 * (1 - v) + 30 * sin(PI * v) * (0.62 + 0.86 * v)) * (1 + 0.12 * cos(6 * a) * (1 - v))
    m.point(bag([r * sin(a), mix(-34, 27, v), r * cos(a)]), [u * 56, v * 20], dots.mat, dots.flow)
  })
  m.oval([0, -32, 0], [13, 7, 12], dye(oat, 'canvas'), bag, 10)
}

function slungUmbrella(c: ItemContext): void {
  const { m } = c
  const [, ink, hazard] = palettes.A4
  const K = packFrame(c.body, c.q.bounce)
  const { around, axis } = slung(K, [-160, -130, 46], [0.6, 0.8, 0], 330)
  // A furled canopy tapering to the tip, a hooked wooden handle and a carry loop.
  m.grid(16, 12, (u, t) => m.point(around(mix(0.2, 1, t), tau * u, 15 * (1 - t) + 2 + 2 * cos(8 * tau * u) * (1 - t)), [u * 16, t * 20], dye(ink, 'canvas')))
  m.tube((t) => K(axis(t)), 2.4, dye('#9aa0a8', 'brushed'), 4, 5)
  const top = axis(0)
  m.tube((t) => K(add(top, [-16 * sin(PI * t), -16 + 16 * cos(PI * t), 0])), 5, dye('#90613b', 'wood'), 20, 6)
  straps(c, dye(hazard, 'canvas'), [-1, 1], 3.5, (s) => K(axis(s < 0 ? 0.3 : 0.88)))
}

function cauldronPack(c: ItemContext): void {
  const { m, q } = c
  const [, charcoal, mint] = palettes.W6
  const xf = boxFrame(c, 10)
  const iron = dye('#3e4044', 'brushed')
  m.grid(24, 8, (u, v) => {
    const a = tau * u
    const r = 42 * (1 - v ** 5) + 5 * sin(PI * v)
    m.point(xf([r * cos(a), mix(-30, 34, v), r * sin(a) * 0.8]), [u * 16, v * 8], iron)
  })
  m.tube((t) => xf([42 * cos(tau * t), -30, 34 * sin(tau * t)]), 4, iron, 24, 6)
  // The brew wells up over the near lip. It casts no light: the pot hangs behind the shoulder, where a light reaches
  // none of the fur in view (measured: at most 2 levels at the 99th percentile).
  const brew = glowOf(mint, 0.5 + 0.5 * sin(tau * q.time * 0.3))
  m.oval([0, -30, 0], [41, 15, 33], brew, xf, 12)
  // Three glowing bubbles rise from the brew in turn, a third of the loop apart.
  for (let i = 0; i < 3; i += 1) {
    const k = (q.time / 10 * 3 + i / 3) % 1
    const glow: Vec4 = [0.62, 0.85 + 0.15 * (1 - k), 0.75, materials.glow]
    m.oval([mix(-16, 16, i / 2), -32 - 24 * k, 0], [5 * (1 - 0.5 * k), 5 * (1 - 0.5 * k), 5 * (1 - 0.5 * k)], i === 1 ? dye(mint, 'glow') : glow, xf, 6)
  }
  straps(c, dye(charcoal, 'leather'), [-1, 1], 4, (s) => xf([42 * s, -30, 0]))
}

export const packItems = {
  'alley-bedroll': { draw: bedroll },
  'school-book-strap': { draw: bookStrap },
  'school-scroll-case': { draw: scrollCase },
  'school-spyglass': { draw: spyglass },
  'school-star-map': { draw: starMap },
  'school-slung-besom': { draw: slungBesom },
  'school-cauldron-pack': { draw: cauldronPack },
  'alley-shoebox-pack': { draw: shoeboxPack },
  'alley-fish-crate': { draw: fishCrate },
  'alley-instrument-case': { draw: instrumentCase },
  'alley-bindle': { draw: bindle },
  'alley-slung-umbrella': { draw: slungUmbrella }
} satisfies ItemDrawers
