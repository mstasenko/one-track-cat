import { add, blend4, cos, mix, PI, rotate, scale, sin, sub, tau, type Mesh } from './mesh'
import { materials, paint } from './finishes'
import { clothSway, neckFit } from './fit'
import { hanging, neckBand, neckCord, tether } from './charms'
import { palettes } from './palettes'
import type { ItemContext, ItemDrawers, Transform3, Vec2, Vec3, Vec4 } from './types'
import { cushion, dye, emitTri, flatDisc, gold, polyFan } from './tailoring'

// Collars and pendants on the charms.ts cords: a band or cord round the neck and one part hanging at the throat
// (hanging frame: x right, y down, z towards the viewer). Swings and pulses close on the 10 s clock.

/** A lathe about the hanging frame's y axis: rows [y, radius]. */
function lathe(m: Mesh, xf: Transform3, rows: readonly (readonly [number, number])[], mat: Vec4): void {
  const last = rows.length - 1
  m.grid(20, last * 2, (u, v) => {
    const k = v * last
    const i = Math.min(last - 1, Math.floor(k))
    const f = k - i
    const [y0, r0] = rows[i] ?? [0, 0]
    const [y1, r1] = rows[i + 1] ?? [y0, r0]
    const r = mix(r0, r1, f)
    m.point(xf([r * sin(tau * u), mix(y0, y1, f), r * cos(tau * u)]), [u * 16, v * 4], mat)
  })
}

const ring = (m: Mesh, xf: Transform3, r: number, thick: number, mat: Vec4, segments = 16): void => {
  m.tube((t) => xf([r * cos(tau * t), r * sin(tau * t), 0]), thick, mat, segments, 4)
}

function capTagCollar(c: ItemContext): void {
  const { m } = c
  const [, brick, , ochre, steel] = palettes.A1
  neckCord(c, 5, dye(brick, 'leather'), 21)
  const tag = hanging(c, 8, 1.5)
  const rim = dye(steel, 'metal')
  tether(c, tag([0, -5, 0]), rim, 5, 21)
  ring(m, tag, 5, 2.5, rim)
  // A crimped bottle cap on the split ring: 21 shallow flutes, all kept at export detail.
  m.grid(42, 1, (u, v, i) => {
    const r = mix(12, i % 2 ? 15.5 : 17.5, v)
    m.point(tag([r * cos(tau * u), 20 + r * sin(tau * u), 3 - 5 * v]), [u, v], rim)
  }, true, [42, 1])
  flatDisc(m, tag, 0, 20, 12, 12, dye(ochre, 'enamel'), 24, 3)
}

function padlockChain(c: ItemContext): void {
  const { m } = c
  const [, asphalt, , , steel] = palettes.A4
  neckBand(c, 3.2, paint('brushed', steel, { second: asphalt, kind: 'hollow' }), 26, 20)
  const lock = hanging(c, 10, 1.5)
  const loop = dye(steel, 'metal')
  tether(c, lock([0, -2, 0]), loop, 3.2, 26)
  m.tube((t) => lock([9 * cos(PI * t), 10 - 12 * sin(PI * t), 0]), 3, loop, 24, 6)
  cushion(m, lock, [0, 20, 0], [13, 12, 5], dye(palettes.A5[4], 'brushed'), 0.25, 6)
  m.oval([0, 20, 5], [2.4, 3.4, 1], dye(asphalt, 'metal'), lock, 5)
}

function bikeChain(c: ItemContext): void {
  const { m } = c
  const [, asphalt, hazard, , steel] = palettes.A4
  const { W } = neckFit(c.q, c.head, c.body)
  const plate = dye(steel, 'brushed')
  const pin = dye(asphalt, 'metal')
  // Waist each plate between the rollers. Keep a full shoulder at every pin at export detail.
  const pitch = tau / 32
  m.grid(128, 6, (u, v) => {
    const a = tau * u
    const h = 8 - 3 * cos(32 * a)
    m.point(W(a, 562 + 21 * cos(a) + h * sin(tau * v), 15 + 6 * cos(tau * v)), [96 * u, 4 * v], plate)
  }, false, [128, 6])
  for (let i = 0; i < 32; i += 1) {
    const a = (i + 0.5) * pitch
    m.oval(W(a, 562 + 21 * cos(a), 21), [4.5, 4.5, 4.5], pin, (p) => p, 4)
  }
  const link = hanging(c, -4, 1.2, 0.2)
  cushion(m, link, [0, 0, -31], [15, 8, 6], dye(hazard, 'metal'), 0.5, 5)
  for (const x of [-9, 9]) m.oval([x, 0, -25], [3.4, 3.4, 1.8], pin, link, 6)
}

function safetyCollar(c: ItemContext): void {
  const { m } = c
  const [, asphalt, hazard, white] = palettes.A4
  neckBand(c, 11, paint('canvas', hazard, { second: white, kind: 'chevron' }), 21, 14)
  // A side-release buckle on the viewer's right.
  const { W } = neckFit(c.q, c.head, c.body)
  const rubber = dye(asphalt, 'rubber')
  const at = W(0.95, 562 + 21 * cos(0.95), 28)
  cushion(m, (p) => add(at, p), [0, 0, 0], [14, 11, 5], rubber, 0.35, 5)
  // One amber flasher clipped to the webbing: five short flashes per loop, a hot core while lit, a dim amber lens between.
  const front = W(0, 583, 29)
  const clip: Transform3 = (p) => add(front, p)
  cushion(m, clip, [0, 0, 0], [22, 14, 6], rubber, 0.32, 6)
  const flash = (0.5 + 0.5 * cos(tau * c.q.time * 0.5)) ** 4
  const lamp: Vec4 = [mix(0.42, 1, flash), mix(0.19, 0.6, flash), mix(0.04, 0.1, flash), materials.led]
  cushion(m, clip, [0, 0, 6], [15, 8, 3], lamp, 0.5, 6)
  cushion(m, clip, [0, 0, 8], [8, 4, 1.5], [mix(0.5, 1, flash), mix(0.24, 0.92, flash), mix(0.05, 0.58, flash), materials.led], 0.5, 5)
  // Each flash casts a soft amber light on the throat fur above it; the unlit lens between flashes casts none.
  c.light(clip, [0, 0, 8], 16, lamp, 2.5 * flash)
}

function tinWhistle(c: ItemContext): void {
  const { m } = c
  const [, tarp, putty, , steel] = palettes.A2
  const cord = dye(putty, 'canvas')
  neckCord(c, 3, cord)
  const w = hanging(c, 4, 2)
  tether(c, w([-5, 10, 0]), cord, 3)
  const tin = dye(steel, 'brushed')
  cushion(m, w, [-7, 15, 0], [11, 11, 7], tin, 0.85, 8)
  cushion(m, w, [11, 12, 0], [12, 5, 5], tin, 0.3, 5)
  cushion(m, w, [6, 11, 5], [4, 2.5, 1], dye(tarp, 'enamel'), 0.3, 4)
}

function fishingFloat(c: ItemContext): void {
  const { m, q } = c
  const [, tarp, putty, orange] = palettes.A2
  const line = dye(putty, 'straw')
  neckCord(c, 2.6, line)
  // The float bobs on its twine, 3 bobs per 10 s.
  const bob = 3 * sin(tau * q.time * 0.3)
  const f = hanging(c, 6 + bob, 1.8)
  tether(c, f([0, 10, 0]), line, 2.6)
  m.oval([0, 26, 0], [10, 9, 10], dye(orange, 'enamel'), f, 10)
  m.oval([0, 34, 0], [10, 9, 10], dye('#f2efe6', 'enamel'), f, 10)
  m.tube((t) => f([0, mix(9, 19, t), 0]), 3, dye(tarp, 'enamel'), 3, 5)
}

function glowLoop(c: ItemContext): void {
  const { m, q } = c
  const [, night] = palettes.N3
  // The loop pulses brighter twice per 10 s.
  const k = 0.5 + 0.5 * cos(tau * q.time * 0.2)
  const lit: Vec4 = [mix(0.45, 0.71, k), mix(0.7, 1, k), mix(0.15, 0.23, k), materials.glow]
  neckCord(c, 3, lit, 24)
  const { W } = neckFit(q, c.head, c.body)
  const joint = hanging(c, -2, 1, 0)
  // Seat the neutral joint (throat knot plus [0, -2, 13]) on the cord, retaining its motion.
  const offset = sub(W(0, 586, 10), c.body([0, 584, 187]))
  const sleeve = (x: number): Vec3 => add(joint([x, 0, 3]), offset)
  m.tube((t) => sleeve(mix(-8, 8, t)), 5, dye(night, 'rubber'), 4, 6)
  m.tube((t) => sleeve(mix(-4, 4, t)), 5.8, dye('#a7b5a6', 'brushed'), 4, 6)
  // Its lime light falls on the chin and the chest from the front of the loop, pulsing with it.
  c.light((p) => p, W(0, 586, 30), 18, lit, 1.2 + 1.2 * k)
}

function hexTag(c: ItemContext): void {
  const { m, q } = c
  const [, rain, teal, mint] = palettes.N6
  neckCord(c, 3.4, dye(rain, 'rubber'), 21)
  // A hexagon tag floats just off the collar, bobbing 3 times per 10 s.
  const tag = hanging(c, 18 + 3 * sin(tau * q.time * 0.3), 1.4, 0.4)
  const hex: Vec2[] = []
  for (let i = 0; i < 6; i += 1) hex.push([13 * cos(tau * i / 6 + PI / 6), 13 * sin(tau * i / 6 + PI / 6)])
  polyFan(m, tag, hex, dye(teal, 'prism'), 0, [0, 0])
  // Keep all six corners aligned with the tag even at reduced mesh detail.
  const rim = dye(mint, 'glow')
  m.grid(6, 1, (u, v) => {
    const a = tau * u + PI / 6
    const r = mix(13, 9.5, v)
    m.point(tag([r * cos(a), r * sin(a), 0.4]), [u, v], rim)
  }, false, [6, 1])
  // The rim's mint light on the chest round the tag.
  c.light(tag, [0, 0, 0], 13, rim, 2)
}

/** The chain meets the top of the bail. Its lower arc enters the pendant at y = 6. */
function pendantBail(c: ItemContext, xf: Transform3, metal: string): void {
  const mat = dye(metal, 'metal')
  const attach = neckCord(c, 1.6, mat, 22)
  const loop: Transform3 = (p) => xf(add(p, [0, 1.6, 0]))
  attach(loop([0, -5.2, 0]))
  ring(c.m, loop, 5.2, 1.6, mat)
}

function acornLocket(c: ItemContext): void {
  const { m } = c
  const [, moss, ochre, , bronze] = palettes.W4
  const nut = hanging(c, 6, 1.5)
  pendantBail(c, nut, bronze)
  // The cap in two-ink check, the nut in wood.
  const cap = paint('brushed', ochre, { second: moss, kind: 'check' })
  m.grid(20, 4, (u, v) => m.point(nut([13 * sin(PI * v / 2) * sin(tau * u), 6 + 7 * (1 - cos(PI * v / 2)), 13 * sin(PI * v / 2) * cos(tau * u)]), [u * 24, v * 4], cap.mat, cap.flow))
  lathe(m, nut, [[13, 13], [22, 12], [32, 7], [36, 1]], dye('#9a6a3a', 'wood'))
}

function compassLocket(c: ItemContext): void {
  const { m } = c
  const [, teal, cream, copper, brass] = palettes.W2
  const disc = hanging(c, 6, 1.5)
  pendantBail(c, disc, brass)
  m.oval([0, 20, 0], [15, 15, 3.5], dye(brass, 'brushed'), disc, 12)
  m.oval([0, 20, 2], [12.5, 12.5, 2], dye(teal, 'enamel'), disc, 12)
  // An eight-point rose with no letters.
  const rose: Vec2[] = []
  for (let i = 0; i < 16; i += 1) {
    const r = i % 2 ? 2.4 : i % 4 ? 7 : 11
    rose.push([r * cos(tau * i / 16 - PI / 2), 20 + r * sin(tau * i / 16 - PI / 2)])
  }
  polyFan(m, disc, rose, dye(cream, 'enamel'), 4.2, [0, 20])
  m.oval([0, 20, 4.6], [1.6, 1.6, 1], dye(copper, 'metal'), disc, 4)
}

function teaBall(c: ItemContext): void {
  const { m } = c
  const [, charcoal, mint, , brass] = palettes.W6
  const ball = hanging(c, 6, 1.6, 1.3)
  pendantBail(c, ball, brass)
  // A mesh ball in two-ink check, its hinge seam and a short chain with a leaf tag.
  const mesh = paint('brushed', '#aaa99d', { second: charcoal, kind: 'check' })
  m.grid(20, 10, (u, v) => m.point(ball([12 * sin(PI * v) * sin(tau * u), 18 - 12 * cos(PI * v), 12 * sin(PI * v) * cos(tau * u)]), [u * 96, v * 48], mesh.mat, mesh.flow))
  m.tube((t) => ball([12.4 * sin(tau * t), 18 + 12.4 * cos(tau * t), 0]), 1, dye(brass, 'metal'), 24, 4)
  m.tube((t) => ball([15 * t, 29 + 14 * t, 2 * t]), 1, dye(brass, 'metal'), 4, 3)
  polyFan(m, ball, [[14, 40], [20, 44], [16, 52], [11, 46]], dye(mint, 'enamel'), 2, [15, 45])
}

function inkBottle(c: ItemContext): void {
  const { m } = c
  const [, ink, parchment, wine, brass] = palettes.W7
  const attach = neckCord(c, 1.6, dye(ink, 'leather'))
  const b = hanging(c, 4, 1.6)
  attach(b([0, 0, 0]))
  m.oval([0, 0, 0], [4.4, 2.6, 4.4], dye(brass, 'brushed'), b, 6)
  // A squat bottle of dark ink, a stopper and one drip down its side.
  lathe(m, b, [[6, 3], [8, 4], [10, 9], [14, 11], [26, 11], [28, 8]], dye('#28324a', 'enamel'))
  lathe(m, b, [[0, 3.4], [5, 4.3], [7, 3]], dye(wine, 'enamel'))
  lathe(m, b, [[14, 10], [15, 11.6], [22, 11.6], [23, 10]], dye(parchment, 'paper'))
  m.oval([4, 16, 10.8], [2, 5, 1.6], dye('#1c2235', 'enamel'), b, 6)
}

function sealMedallion(c: ItemContext): void {
  const { m } = c
  const attach = neckCord(c, 2.4, dye(palettes.W7[1], 'silk'))
  const seal = hanging(c, 8, 1.6, 0.8)
  attach(seal([0, 4, 0]))
  // A lumpy wax disc pressed with a paw: one pad and four toes.
  const blob: Vec2[] = []
  for (let i = 0; i < 18; i += 1) blob.push([(14 + 1.6 * sin(5 * i)) * cos(tau * i / 18), 16 + (14 + 1.6 * sin(5 * i)) * sin(tau * i / 18)])
  const wax = dye('#a63c48', 'wax')
  const print = dye('#531628', 'wax')
  polyFan(m, seal, blob, wax, 0, [0, 16])
  m.oval([0, 16, 0], [14, 14, 3], wax, seal, 10)
  m.oval([0, 19, 2.6], [5.5, 4.5, 1.2], print, seal, 6)
  for (const x of [-7, -2.5, 2.5, 7]) m.oval([x, Math.abs(x) > 5 ? 11 : 9, 2.5], [2.1, 2.5, 1], print, seal, 5)
}

function tagStack(c: ItemContext): void {
  const { m, q } = c
  const [, , violet, amber, steel] = palettes.N4
  // A ball chain and three blank tags fanned, each swinging on its own beat.
  const { W } = neckFit(c.q, c.head, c.body)
  const wire = dye('#697384', 'brushed')
  neckCord(c, 2, wire, 22)
  const anchor = W(0, 584, 9)
  for (let i = 0; i < 56; i += 1) m.oval(W(tau * i / 56, 562 + 22 * cos(tau * i / 56), 9), [3.5, 3.5, 3.5], dye(steel, 'metal'), (p) => p, 4)
  const tags = hanging(c, 4, 1.4)
  const plates = [dye(violet, 'enamel'), dye(amber, 'brushed'), dye('#c9ccd2', 'metal')]
  plates.forEach((plate, i) => {
    const turn = (i - 1) * 0.52 + 0.08 * sin(tau * (q.time * 0.2 + i / 3))
    const xf: Transform3 = ([x, y, z]) => tags([x * cos(turn) - y * sin(turn), x * sin(turn) + y * cos(turn), z + 1.5 * i])
    const tag: Vec2[] = []
    for (let k = 0; k < 16; k += 1) {
      const a = tau * k / 16
      tag.push([8 * Math.sign(cos(a)) * Math.abs(cos(a)) ** 0.4, 18 + 12 * Math.sign(sin(a)) * Math.abs(sin(a)) ** 0.4])
    }
    polyFan(m, xf, tag, plate, 0, [0, 18])
    m.tube((t) => xf([2.4 * cos(tau * t), 9 + 2.4 * sin(tau * t), 0.4]), 0.6, dye('#2a2d34', 'metal'), 8, 3)
    const link = sub(xf([0, 9, 0.4]), anchor)
    m.tube((t) => add(anchor, scale(link, t)), 2.3, wire, 2, 5)
  })
}

function nineKnotCord(c: ItemContext): void {
  const { m } = c
  const [, rust, , sand] = palettes.W3
  const cord = paint('canvas', rust, { second: sand, kind: 'diag' })
  neckBand(c, 3.5, cord, 22, 20)
  const { W } = neckFit(c.q, c.head, c.body)
  // Wind each knot twice and tuck both ends into the braid.
  for (let i = 0; i < 9; i += 1) {
    const a = mix(-1.1, 1.1, i / 8)
    m.tube((t) => {
      const angle = a + 0.065 * (t - 0.5)
      const r = 5 * sin(PI * t) ** 0.5
      return W(angle, 562 + 22 * cos(angle) + r * sin(2 * tau * t), 10.5 - r * cos(2 * tau * t))
    }, 3.3, cord.mat, 30, 6)
  }
}

function quartzChoker(c: ItemContext): void {
  const { m } = c
  const [, heather] = palettes.W8
  neckCord(c, 4, dye(heather, 'leather'), 21)
  const { W } = neckFit(c.q, c.head, c.body)
  const amethyst = dye('#8156a2', 'gem')
  // Give each quartz point six flat faces above and below the widest cut.
  for (let i = 0; i < 5; i += 1) {
    const a = mix(-0.6, 0.6, i / 4)
    const root = W(a, 562 + 21 * cos(a), 11)
    const len = i === 2 ? 26 : i % 2 ? 19 : 15
    const tip = add(root, [0, len, 7])
    const cut = (j: number): Vec3 => add(root, [7 * sin(tau * j / 6), 0.42 * len, 5 + 7 * cos(tau * j / 6)])
    for (let j = 0; j < 6; j += 1) {
      const p = cut(j)
      const next = cut(j + 1)
      emitTri(m, root, next, p, [0.5, 0], [1, 0.42], [0, 0.42], amethyst)
      emitTri(m, p, next, tip, [0, 0.42], [1, 0.42], [0.5, 1], amethyst)
    }
  }
}

function waxCollar(c: ItemContext): void {
  const { m } = c
  const beeswax = dye('#e4b15d', 'wax')
  neckCord(c, 6, beeswax, 21)
  const { W } = neckFit(c.q, c.head, c.body)
  // The broad runs of wax narrow into stems, with heavier drops on the longer runs.
  for (let i = 0; i < 9; i += 1) {
    const a = mix(-1.2, 1.2, i / 8)
    const k = Math.abs(sin(i * 2.3))
    const len = 10 + 12 * k * k
    const r = 3.7 + 2 * k
    const run = (t: number): Vec3 => W(a, 562 + 21 * cos(a) + len * t, 13 + 2 * t)
    m.tube(run, (t) => 2.6 + 2.9 * (1 - t) ** 2, beeswax, 6, 6)
    m.oval(run(1), [r, 1.2 * r, r], beeswax, undefined, 8)
  }
}

function herbSachet(c: ItemContext): void {
  const { m } = c
  const [, moss, ochre, cream] = palettes.W4
  const twine = dye(ochre, 'straw')
  const attach = neckCord(c, 1.6, twine)
  const bag = hanging(c, 6, 1.6)
  // A tied cloth bag with dry sprigs sticking out of its neck.
  m.oval([0, 22, 0], [12, 13, 10], dye(cream, 'canvas'), bag, 10)
  m.tube((t) => bag([7 * cos(tau * t), 12, 6 * sin(tau * t)]), 1.8, twine, 16, 5)
  for (const s of [-1, 1]) attach(bag([s * 7, 12, 0]), s * 0.1)
  for (let i = 0; i < 8; i += 1) {
    const a = tau * i / 8
    m.tube((t) => bag([(3 + 5 * t) * cos(a), 14 - 15 * t, 3 * sin(a)]), 1.4, dye(moss, 'straw'), 3, 4)
  }
}

function ropeCollar(c: ItemContext): void {
  const { m, q } = c
  const [, moss, rust, sand] = palettes.A3
  const rope = paint('straw', sand, { second: rust, kind: 'diag' })
  neckBand(c, 6.5, rope, 21, 22)
  const knot = hanging(c, -2, 1.8, 0)
  tether(c, knot([0, 0, 2]), rope.mat, 6.5, 21)
  for (const s of [-1, 1]) m.oval([s * 5, 0, 2], [7.5, 6.5, 5.2], rope.mat, knot, 9)
  m.tube((t) => knot([0, 5.5 * cos(tau * t), 2 + 6 * sin(tau * t)]), 3, dye(rust, 'straw'), 20, 6)
  // Three unlaid strands per end. Keep the original roll lag on every tip.
  const sway = 2 * sin(tau * q.time * 0.2) - 0.5 * q.roll
  for (const s of [-1, 1]) for (const k of [-1, 0, 1]) {
    const length = 20 - 4 * k + 2 * s
    m.tube((t) => knot([
      s * (5.5 + 1.3 * k + (6 + 4.5 * k) * t * t) + sway * t, 3 + length * t, 3 - k
    ]), (t) => 2.7 - 1.25 * t ** 3, dye(k === 0 ? moss : sand, 'straw'), 10, 5)
  }
}

function contactChoker(c: ItemContext): void {
  const { m, q } = c
  const [, plum, violet, amber, lilac] = palettes.N4
  neckCord(c, 4.5, dye(plum, 'rubber'), 21)
  const { W } = neckFit(c.q, c.head, c.body)
  const pad = (a: number): Vec3 => W(a, 562 + 21 * cos(a), 17)
  for (const a of [-0.55, 0, 0.55]) m.oval(pad(a), [11, 9, 5], dye(amber, 'metal'), (p) => p, 10)
  // A coiled lead from the outer pad, swinging behind the head roll and with clothSway.
  const from = pad(0.55)
  const lead: Transform3 = (p) => add(from, p)
  const sway = 3 * sin(tau * q.time * 0.2) - 0.6 * q.roll + 0.8 * clothSway(q)
  m.tube((t) => lead([6 * t + 4 * cos(tau * 6 * t) + sway * t, 34 * t, 4 * sin(tau * 6 * t)]), 2.2, dye(violet, 'rubber'), 72, 4)
  const tip: Vec3 = [10 + sway, 36, 0]
  const pulse = 0.65 + 0.35 * cos(tau * q.time * 0.4)
  const diode = blend4(dye(violet, 'led'), dye(lilac, 'led'), pulse)
  m.oval(tip, [5, 6, 5], diode, lead, 8)
}

function midnightClock(c: ItemContext): void {
  const { m, q } = c
  const rim = dye('#edac44', 'metal')
  const blue = dye('#172451', 'enamel')
  neckBand(c, 8, paint('velvet', '#192346', { second: '#ffd47c', kind: 'pin' }), 23, 14)
  const bail = hanging(c, 10, 1.35, 0.7)
  tether(c, bail([0, -5, 0]), rim, 8, 23)
  ring(m, bail, 6, 3, rim)
  const clock: Transform3 = ([x, y, z]) => bail([x, 36 + y, 8 + z])
  m.oval([0, -28, -4], [6, 5, 6], rim, clock, 8)
  m.oval([0, 0, 0], [28, 28, 7], rim, clock, 22)
  flatDisc(m, clock, 0, 0, 24, 24, blue, 48, 7)
  m.tube((t) => clock([25 * cos(tau * t), 25 * sin(tau * t), 6]), 3, rim, 64, 6)
  const theta = tau * q.time / 10
  const k = (0.5 + 0.5 * cos(theta)) ** 24
  const gold: Vec4 = [1, 0.58 + 0.36 * k, 0.12 + 0.58 * k, materials.glow]
  // The hour hand waits at twelve. As the sweep reaches it the twelve marks flash together.
  for (let i = 0; i < 12; i += 1) {
    const a = tau * i / 12
    const mark: Transform3 = ([x, y, z]) => clock([x * cos(a) - y * sin(a), x * sin(a) + y * cos(a), z])
    const h = i % 3 ? 2.6 : 5
    polyFan(m, mark, [[-1.6, -22], [1.6, -22], [1.6, h - 22], [-1.6, h - 22]], gold, 8)
  }
  polyFan(m, clock, [[-2, 1], [-2, -10], [0, -16], [2, -10], [2, 1]], dye('#fff8d9', 'enamel'), 9)
  m.tube((t) => clock([(25 * t - 5) * sin(theta), -(25 * t - 5) * cos(theta), 11]), 2.2, gold, 4, 6)
  m.oval([0, 0, 12], [3.6, 3.6, 2], dye('#de2842', 'gem'), clock, 10)
  c.light(clock, [0, 0, 5], 30, gold, 0.25 + 0.25 * k)
}

// Radius and depth from the back of the setting around the gold lip to the edge of the enamel.
const cloverBezel: Vec2[] = [[0, -2], [0.94, -2], [1, 1], [0.96, 2], [0.84, 2]]

function cloverCharm(c: ItemContext): void {
  const { m } = c
  const attach = neckCord(c, 5, dye('#10513b', 'silk'), 23)
  const loop = hanging(c, 12, 1.5, 0.7)
  attach(loop([0, -8, 0]))
  ring(m, loop, 8, 2.8, gold, 40)
  const at: Transform3 = ([x, y, z]) => loop([x, 31 + y, z])
  const green = dye('#08b965', 'enamel')
  const edge = dye('#006138', 'enamel')
  const vein = dye('#a2e87c', 'enamel')
  for (let i = 0; i < 4; i += 1) {
    const turn = rotate(0, 0, (i + 0.5) * PI / 2)
    const leaf: Transform3 = (p) => at(turn(p))
    // Scale the heart about its belly so the enamel follows the notch between the two lobes.
    const heart = (u: number, r: number, z: number) => {
      const a = tau * u
      const x = sin(a) * (16 * sin(a) ** 2 + 1.2 * (1 + cos(a)))
      const y = -19.5 - 13 * cos(a) + 5 * cos(2 * a) + 2 * cos(3 * a) + cos(4 * a)
      return leaf([r * x, mix(-17, y, r), z])
    }
    m.grid(28, 4, (u, v, _i, j) => {
      const [r, z] = cloverBezel[j] ?? [0, 0]
      m.point(heart(u, r, z), [u, v], gold)
    }, false, [28, 4])
    m.grid(28, 4, (u, v) => {
      const r = 1 - v
      m.point(heart(u, 0.84 * r, 5 - 3 * r * r), [u, v], blend4(green, edge, r ** 3))
    }, false, [28, 4])
    m.tube((t) => leaf([0, -18 + 13 * t, 5 - 2.9 * t * t]), (t) => 0.35 + 2 * t, vein, 12, 5)
  }
  m.tube((t) => at([12 * t ** 5, 39 * t, -1]), (t) => 3.5 - 1.6 * t, gold, 24, 6)
  m.oval([12, 39, -1], [1.3, 1.3, 1.3], gold, at, 6)
  m.oval([0, 0, 2], [5.5, 5.5, 4], gold, at, 10)
}

export const pendantItems = {
  'st-patricks-clover': { draw: cloverCharm },
  'new-year-midnight-clock': { draw: midnightClock },
  'alley-cap-tag-collar': { draw: capTagCollar },
  'alley-padlock-chain': { draw: padlockChain },
  'alley-bike-chain': { draw: bikeChain },
  'alley-safety-collar': { draw: safetyCollar },
  'alley-tin-whistle': { draw: tinWhistle },
  'alley-fishing-float': { draw: fishingFloat },
  'neon-glow-loop': { draw: glowLoop },
  'neon-hex-tag': { draw: hexTag },
  'school-acorn-locket': { draw: acornLocket },
  'school-compass-locket': { draw: compassLocket },
  'school-tea-ball': { draw: teaBall },
  'school-ink-bottle': { draw: inkBottle },
  'school-seal-medallion': { draw: sealMedallion },
  'neon-tag-stack': { draw: tagStack },
  'school-knot-cord': { draw: nineKnotCord },
  'school-quartz-choker': { draw: quartzChoker },
  'school-wax-collar': { draw: waxCollar },
  'school-herb-sachet': { draw: herbSachet },
  'alley-rope-collar': { draw: ropeCollar },
  'neon-contact-choker': { draw: contactChoker }
} satisfies ItemDrawers
