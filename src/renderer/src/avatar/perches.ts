import { abs, add, blend4, cos, max, mix, PI, rotate, scale, sin, sqrt, tau, type Mesh } from './mesh'
import { materials, paint } from './finishes'
import { hatFrame, hatItem } from './fit'
import { palettes } from './palettes'
import { beam, dye, emitTri, polyFan } from './tailoring'
import type { ItemContext, ItemDrawers, Transform3, Vec2, Vec3, Vec4 } from './types'

// Small things perched on the crown between the ears, which stay up. Hat coordinates: y down, front at +z; the
// furred crown is close to a flat ellipsoid round [0, 262, 16] with radii 113, 56 and 120 (top near y 206, as the
// sheets show), and perched parts are drawn at 1.4 times their local units.

/** Point on the skull at (x, z), `lift` units above it. */
function skull(x: number, z: number, lift = 0): Vec3 {
  const k = 1 - (x / 113) ** 2 - ((z - 16) / 120) ** 2
  return [x, 262 - 56 * sqrt(max(0, k)) - lift, z]
}

/** A frame on the crown at (x, z) turned by yaw, pitch and roll; local y is down. */
export function perch(c: ItemContext, x: number, z: number, lift: number, yaw = 0, pitch = 0, roll = 0): Transform3 {
  const hat = hatFrame(c)
  const at = skull(x, z, lift)
  const turn = rotate(yaw, pitch, roll)
  return (p) => hat(add(at, scale(turn(p), 1.4)))
}

/** An open box of plates: top face of w by d at y 0, walls `h` deep that flare by `flare`. */
function box(m: Mesh, xf: Transform3, w: number, d: number, h: number, flare: number, mat: Vec4, flow?: Vec4): void {
  m.grid(4, 4, (u, v) => m.point(xf([mix(-w, w, u), 0, mix(-d, d, v)]), [u * 8, v * 8], mat, flow))
  const corner = (i: number, out: number): Vec3 => {
    const a = (i + 0.5) * PI / 2
    return [Math.sign(sin(a)) * (w + out), 0, Math.sign(cos(a)) * (d + out)]
  }
  for (let i = 0; i < 4; i += 1) {
    m.grid(4, 3, (u, v) => {
      const p = corner(i, flare * v)
      const q = corner(i + 1, flare * v)
      m.point(xf([mix(p[0], q[0], u), h * v, mix(p[2], q[2], u)]), [u * 8, v * 3], mat, flow)
    })
  }
}

function noodleLid(c: ItemContext): void {
  const { m } = c
  const [, paper, , red, steel] = palettes.A6
  const xf = perch(c, -8, 30, 2, 0.25, 0.12, -0.1)
  const card = paint('paper', paper, { second: red, kind: 'hollow' })
  box(m, xf, 40, 34, 16, 4, card.mat, card.flow)
  const wire = dye(steel, 'metal')
  m.tube((t) => xf([mix(-30, 30, t), 1 - 27 * sin(PI * t), 0]), 2.8, wire, 28, 6)
  for (const s of [-1, 1]) m.oval([s * 30, 0, 0], [5, 2.4, 5], wire, xf, 7)
}

function leafCap(c: ItemContext): void {
  const { m } = c
  const xf = perch(c, 0, 48, -20, 0.18, 0.44, -0.08)
  const [, moss, rust, sand] = palettes.A3
  // Curl the edges up as the leaf tips down the brow; y is the leaf's surface at x. Rust turns to ochre at the edge.
  const y = (x: number): number => -4 * (x / 70) ** 2
  const [rr, rg, rb, paper] = dye(rust, 'paper')
  const [er, eg, eb] = dye(palettes.A1[3], 'paper')
  m.grid(40, 4, (u, v) => {
    const a = tau * u
    const r = 70 * v * (0.45 + 0.55 * abs(cos(2.5 * a)) ** 0.6)
    const x = r * sin(a)
    const k = 0.6 * v * v
    m.point(xf([x, y(x), r * cos(a)]), [u * 40 + 4, v * 4], [mix(rr, er, k), mix(rg, eg, k), mix(rb, eb, k), paper])
  }, false, [40, 3])
  // One thin pale vein from the stalk to each lobe tip (the tips are at multiples of 2 pi / 5).
  for (let k = 0; k < 5; k += 1) {
    const a = tau * k / 5
    m.tube((t) => xf([60 * t * sin(a), y(60 * t * sin(a)) - 1.2, 60 * t * cos(a)]), (t) => mix(2.2, 0.6, t), dye(sand, 'paper'), 4, 4)
  }
  m.tube((t) => xf([3 * sin(PI * t), -15 * t * t, mix(-20, -62, t)]), 3.5, dye(moss, 'wood'), 12, 6)
  m.oval([-13, -4, 14], [7, 5, 7], dye('#cfe8f0', 'glass'), xf, 9)
}

function cardVisor({ m }: ItemContext, hat: Transform3): void {
  const [, , ink, red] = palettes.A6
  // Kraft card printed with dark bars, as cut from a box.
  const bars = paint('paper', '#c4965c', { second: ink, kind: 'bars' })
  const band = (a: number, v = 0): Vec3 => hat([
    118 * sin(a), 238 + 7 * cos(a) + v * (30 + 9 * sin(a) ** 2), 18 + (124 + 58 * v) * cos(a)
  ])
  const bill = (u: number, v: number): Vec3 => band(mix(-1.04, 1.04, u), v)
  m.grid(32, 6, (u, v) => m.point(bill(u, v), [u * 32, v * 6], bars.mat, bars.flow))
  m.tube((u) => bill(u, 1), 3, dye(ink, 'paper'), 32, 6)
  m.tube((u) => band(tau * u), 4.5, dye(red, 'rubber'), 64, 6)
}

function sardineHelm(c: ItemContext): void {
  const { m } = c
  const [, , , pale, steel] = palettes.A4
  const xf = perch(c, 0, 26, 2, 0.12, 0.05, 0)
  const tin = dye(steel, 'brushed')
  box(m, (p) => xf([p[0], -p[1] + 22, p[2]]), 46, 30, 22, -2, tin)
  // The lid rolls onto its key halfway across the open top (y = 0).
  const key = dye(pale, 'metal')
  m.grid(4, 2, (u, v) => m.point(xf([mix(-44, 44, u), 0, mix(-28, 0, v)]), [u, v], tin))
  m.tube((t) => xf([mix(-44, 44, t), -4, 0]), (t) => t === 0 || t === 1 ? 2.6 : 7, key, 32, 10)
  m.tube((t) => xf([mix(44, 53, t), -4, 0]), 2.6, key, 4, 6)
  m.tube((t) => xf([60 + 8 * cos(tau * t), -4 + 10 * sin(tau * t), 0]), 3, key, 24, 6)
  // The paper label follows the slope of the front wall.
  const label: Transform3 = ([x, y, z]) => xf([x, y, 28 + y / 11 + z])
  const fish = dye(pale, 'paper')
  polyFan(m, label, [[-39, 2], [39, 2], [39, 20], [-39, 20]], dye(palettes.A1[1], 'paper'), 0.4)
  polyFan(m, label, [[-24, 11], [-12, 4], [2, 4], [15, 11], [2, 18], [-12, 18]], fish, 0.8)
  polyFan(m, label, [[12, 11], [26, 4], [26, 18]], fish, 0.8)
}

function newsBoat(c: ItemContext): void {
  const { m } = c
  const [, paper, ink] = palettes.A6
  const xf = perch(c, 0, 24, -28, 0.15, 0, 0.06)
  const print = paint('paper', paper, { second: ink, kind: 'pin' })
  // Hull halves meet at the keel; the sail is the middle fold standing up.
  for (const s of [-1, 1]) {
    m.grid(24, 3, (u, v) => {
      const x = 64 * cos(PI * u) * mix(0.72, 1, v)
      m.point(xf([x, -30 * v, s * 22 * v * sin(PI * u)]), [u * 16, v * 4], print.mat, print.flow)
    })
  }
  const sail: Vec2[] = [[-44, 0], [-44, -30], [0, -86], [44, -30], [44, 0]]
  polyFan(m, xf, sail, print.mat, 0, [0, -36])
  // Match the twine to the hull section at v = 0.3.
  m.tube((t) => xf([51.5 * sin(tau * t), -9, 6.6 * cos(tau * t)]), 2.2, dye('#c9a36a', 'straw'), 48, 6)
}

function tinCrown(c: ItemContext): void {
  const { m } = c
  const [, , hazard, , steel] = palettes.A4
  const xf = perch(c, 0, 24, -36, 0, 0.08, -0.08)
  // A can wall cut into nine teeth, with an enamel label band a hair proud of the metal.
  const wall = (a: number, v: number, out = 1): Vec3 => {
    const teeth = 1 - abs(((9 * a / tau) % 1) * 2 - 1)
    return [54 * out * sin(a), -v * (34 + 12 * teeth), 46 * out * cos(a)]
  }
  m.grid(72, 4, (u, v) => m.point(xf(wall(tau * u, v)), [u * 48, v * 4], dye(steel, 'brushed')))
  m.grid(72, 2, (u, v) => m.point(xf(wall(tau * u, mix(0.18, 0.42, v), 1.015)), [u * 48, v * 2], dye(hazard, 'enamel')))
  // A rivet through the front wall holds the bent-up ring pull.
  const pull = dye(palettes.A4[3], 'metal')
  m.oval([0, -28, 47], [5, 5, 4], pull, xf, 8)
  m.tube((t) => xf([10 * sin(tau * t), -40 - 12 * cos(tau * t), 50 + 2 * cos(tau * t)]), 3, pull, 32, 6)
}

function signHat(c: ItemContext): void {
  const { m } = c
  const [, ink, hazard, , steel] = palettes.A4
  const xf = perch(c, 0, 6, 60, 0, -0.3, 0)
  // Keep eight segments per side on both surfaces so the border and sign share every edge vertex.
  const at = (u: number, v: number, r = 39): Vec3 => {
    const x = (u - v) * r
    return [x, (u + v - 1) * r, -0.006 * x * x]
  }
  m.grid(8, 8, (u, v) => m.point(xf(at(u, v)), [u * 8, v * 8], dye(hazard, 'enamel')), false, [8, 8])
  const corners: Vec2[] = [[0, 0], [1, 0], [1, 1], [0, 1]]
  m.grid(32, 2, (t, v) => {
    const k = (t * 4) % 1
    const i = Math.floor(t * 4) % 4
    const a = corners[i] ?? [0, 0]
    const b = corners[(i + 1) % 4] ?? [0, 0]
    const p = at(mix(a[0], b[0], k), mix(a[1], b[1], k), 39 + 6 * v)
    m.point(xf(p), [t * 32, v], dye(ink, 'enamel'))
  }, true, [32, 2])
  // A stub of sign post holds it to a clip on the crown.
  m.tube((t) => xf([0, mix(30, 66, t), -2.5]), 3.5, dye(steel, 'brushed'), 4, 6)
  for (const [u, v] of [[0.5, 0.1], [0.5, 0.9], [0.1, 0.5], [0.9, 0.5]] as const) {
    const p = at(u, v)
    m.oval(add(p, [0, 0, 0.6]), [4.5, 4.5, 1.1], dye(palettes.A3[2], 'matte'), xf, 7)
    m.oval(add(p, [0, 0, 1.8]), [3, 3, 1.9], dye(steel, 'metal'), xf, 7)
  }
}

function strawTiara({ m }: ItemContext, hat: Transform3): void {
  const [, tarp, , orange] = palettes.A2
  const paper = dye('#f4f1ea', 'paper')
  // Set the straw roots in the same paper band that sits on the fur.
  const band = (t: number): Vec3 => skull(96 * sin(t), 40, -24)
  m.tube((t) => hat(band(mix(-1.15, 1.15, t))), 6, paper, 32, 6)
  for (let i = 0; i < 7; i += 1) {
    const t = mix(-0.6, 0.6, i / 6)
    const root = band(t)
    const out: Vec3 = [sin(t), -cos(t), 0]
    const path = (k: number): Vec3 => {
      const len = 72 * k
      const bend = max(0, k - 0.72) * 60
      return hat(add(root, [out[0] * len + bend * 0.8, out[1] * len, 6 * k + bend]))
    }
    // Tube UVs span just one unit, so split out the pale stripe below the bend.
    const colour = dye(i % 2 === 0 ? orange : tarp, 'wax')
    m.tube((k) => path(0.42 * k), 5.2, colour, 3, 6)
    m.tube((k) => path(mix(0.42, 0.6, k)), 5.2, paper, 3, 6)
    m.tube((k) => path(mix(0.6, 1, k)), 5.2, colour, 9, 6)
  }
}

function notesHat(c: ItemContext): void {
  const { m } = c
  const [, ink, parchment, wine] = palettes.W7
  // The bare skull starts at y 232. Let the folds settle over it, with room at the corners for the ears.
  const xf = perch(c, 0, 26, -39, 0.2, 0, 0.05)
  const base: Vec3[] = [[-40, 0, -38], [40, 0, -38], [40, 0, 38], [-40, 0, 38]]
  const apex: Vec3 = [4, -72, 2]
  const paper = dye(parchment, 'paper')
  for (let i = 0; i < 4; i += 1) {
    const a = base[i] ?? apex
    const b = base[(i + 1) % 4] ?? apex
    const fold = (u: number, v: number, out = 0): Vec3 => {
      const crease = 1 + 0.08 * sin(PI * u) * (1 - v) + out
      const x = mix(mix(a[0], b[0], u), apex[0], v)
      const z = mix(mix(a[2], b[2], u), apex[2], v)
      return xf([x * crease, apex[1] * v, z * crease])
    }
    m.grid(8, 4, (u, v) => m.point(fold(u, v), [u * 12, v * 12], paper))
    // Three uneven lines of writing on each slip: two short centred strokes over a seal read as a face.
    for (const [v, end] of [[0.3, 0.8], [0.42, 0.68], [0.54, 0.76]] as const) {
      m.tube((t) => fold(mix(0.2, end, t), v + 0.015 * t, 0.05), 1.7, dye(ink, 'matte'), 8, 6)
    }
  }
  // The wax seal sits low and off-centre on the front slip.
  m.oval([0, 0, 0], [10, 9, 4], dye(wine, 'wax'), ([x, y, z]) => xf([x + 16, y - 10, 35 + y * 0.5 + z]), 10)
}

function mortarboard(c: ItemContext): void {
  const { m, q } = c
  const [, ink, parchment, wine, brass] = palettes.W7
  const xf = perch(c, 0, 16, 6, PI / 4, -0.1, 0)
  const velvet = dye(ink, 'velvet')
  // A tapered velvet cap meets the underside of the pitched board and levels out around the crown.
  m.grid(48, 4, (u, v) => {
    const a = tau * u
    const r = mix(37, 43, v)
    const y = mix(-5, 39 + 6 * cos(a + PI / 4), v)
    m.point(xf([r * sin(a), y, r * cos(a)]), [u * 24, v * 4], velvet)
  })
  // The board overhangs the cap by a quarter of its width; its corners stay clear of the ears in a head turn.
  box(m, (p) => xf([p[0], -p[1] - 4, p[2]]), 52, 52, 5, 0, velvet)
  m.grid(1, 1, (u, v) => m.point(xf([mix(-52, 52, u), -9, mix(-52, 52, v)]), [u * 8, v * 8], velvet))
  // Let the cord clear the front edge before it drops. A brass ferrule gathers the silk strands.
  const metal = dye(brass, 'metal')
  const cord = dye(parchment, 'silk')
  m.oval([0, -10, 0], [6, 4, 6], metal, xf, 8)
  const swing = 6 * sin(tau * q.time * 0.2) + 1.4 * q.roll
  const drop = (t: number): Vec3 => xf([-22, -10 + 40 * t, 59 + swing * 0.3 * t])
  m.tube((t) => xf([-22 * t, -10, 59 * t]), 2.8, cord, 4, 6)
  m.tube(drop, 2.8, cord, 4, 6)
  const end = drop(1)
  m.oval(end, [6, 7, 6], metal, (p) => p, 8)
  for (let i = 0; i < 10; i += 1) {
    m.tube((t) => add(end, [6 * sin(tau * i / 10) * t, 22 * t, 6 * cos(tau * i / 10) * t]), 2.3, dye(wine, 'silk'), 3, 5)
  }
}

function lidHat(c: ItemContext): void {
  const { m, q, glass } = c
  const [, , mint, , brass] = palettes.W6
  const iron = dye('#4a4c50', 'brushed')
  // The rim rests on the fur at its low edge; deeper, the fur swallows the back of the lid.
  const xf = perch(c, 0, 16, -20, 0, 0.06, -0.12)
  if (glass) {
    // Three steam wisps drift up from under the rim (one rise each per 10 s, offset by a third).
    for (let i = 0; i < 3; i += 1) {
      const k = (q.time / 10 + i / 3) % 1
      const x0 = mix(-30, 30, i / 2)
      beam(m, (t) => xf([x0 + 8 * sin(tau * (t + k)), -10 - 70 * t - 30 * k, 30]), (t) => 6 + 4 * t, [1, 0, 0], dye(mint, 'beam'))
    }
    return
  }
  m.grid(64, 6, (u, v) => {
    const a = tau * u
    m.point(xf([44 * v * sin(a), -18 * (1 - v * v), 48 * v * cos(a)]), [u * 40, v * 6], iron)
  })
  const trim = dye(brass, 'metal')
  m.tube((t) => xf([44 * sin(tau * t), 0, 48 * cos(tau * t)]), 3.8, trim, 64, 6)
  m.tube((t) => xf([12 * sin(tau * t), -30 - 12 * cos(tau * t), 0]), 3.6, trim, 32, 6)
  m.oval([0, -18, 0], [8, 4, 8], trim, xf, 8)
}

function bookmarkCap(c: ItemContext): void {
  const { m, q } = c
  const [, plum, , cream, brass] = palettes.W1
  const xf = perch(c, 0, 22, -36)
  const velvet = dye(plum, 'velvet')
  m.grid(48, 6, (u, v) => {
    const cap: Vec3 = [44 * sin(PI * v / 2) * sin(tau * u), -22 * cos(PI * v / 2), 40 * sin(PI * v / 2) * cos(tau * u)]
    m.point(xf(cap), [u * 32, v * 6], velvet)
  }, true)
  m.tube((t) => xf([44 * sin(tau * t), 0, 40 * cos(tau * t)]), 2.4, velvet, 40, 6)
  // Pin the silk to the front rim. The notched end follows the brow outwards as it trails the roll.
  const ribbon = paint('silk', plum, { second: cream, kind: 'bars' })
  const sway = 4 * sin(tau * q.time * 0.2) + 1.1 * q.roll
  m.grid(2, 12, (u, v) => {
    const x = mix(-18, 0, u) + sway * v * v
    const notch = 7 * (1 - abs(2 * u - 1)) * v ** 6
    const y = 30 * v ** 1.5 - notch
    m.point(xf([x, y, 40 + 58 * v]), [u * 8, v * 12], ribbon.mat, ribbon.flow)
  })
  m.oval([-9, -2, 40], [7, 6, 4], dye(brass, 'metal'), xf, 8)
}

function headlamp(c: ItemContext, hat: Transform3): void {
  const { m, q } = c
  const [, ash, graphite] = palettes.N2
  m.tube((u) => hat([122 * sin(tau * u), 262 + 2 * cos(tau * u), 2 + 121 * cos(tau * u)]), 6, dye(graphite, 'canvas'), 64, 6)
  // The lamp on the brow.
  const lamp: Transform3 = (p) => hat(add([0, 246, 121], scale(p, 1.6)))
  m.grid(32, 4, (u, v) => m.point(lamp([16 * sin(tau * u), 12 * cos(tau * u), 18 * v]), [u * 16, v * 4], dye(ash, 'enamel')), true)
  m.tube((u) => lamp([15 * sin(tau * u), 11 * cos(tau * u), 18]), 4, dye('#d48e32', 'enamel'), 32, 6)
  // A forward beam is edge-on from the camera, so the lamp face itself breathes, twice per 10 s.
  const k = 0.5 + 0.5 * cos(tau * q.time * 0.2)
  const bulb: Vec4 = [1, mix(0.78, 0.95, k), mix(0.35, 0.72, k), materials.glow]
  m.oval([0, 0, 18], [13, 10, 2], bulb, lamp, 12)
  c.light(lamp, [0, 0, 18], 18, bulb, 0.8 + 0.55 * k)
}

function finStrip(c: ItemContext, hat: Transform3): void {
  const { m, q } = c
  const [, ink, , cyan, pink] = palettes.N1
  // Follow the measured crown along the centre line, about four units above the skin.
  const seat = (x: number, z: number, lift = 0): Vec3 => {
    const t = z / 100
    return [x, 228 + t * (-3 + t * (17 + 12.5 * t)) - lift, z]
  }
  m.tube((t) => hat(seat(0, mix(120, -60, t))), 5, dye(ink, 'rubber'), 24, 6)
  // Seven fins front to back; the lit one steps backwards once a second.
  const lit = Math.floor(q.time * 0.7) % 7
  for (let i = 0; i < 7; i += 1) {
    const z = mix(104, -46, i / 6)
    const h = 34 + 26 * sin(PI * (i + 0.5) / 7)
    // Fold the fins over the rail so the crest still has a silhouette head-on; gaps between the bases and tips
    // leaning alternately left and right keep seven separate spikes in a turned view.
    const front = hat(seat(0, z + 9, 1))
    const left = hat(seat(-6, z - 9, 1))
    const right = hat(seat(6, z - 9, 1))
    const tip = hat(add(seat(0, z, 1), [i % 2 ? 5 : -5, -h, -6]))
    const fin = dye(i === lit ? pink : cyan, i === lit ? 'glow' : 'led')
    emitTri(m, left, tip, front, [0, 1], [0.5, 0], [1, 1], fin)
    emitTri(m, front, tip, right, [0, 1], [0.5, 0], [1, 1], fin)
    emitTri(m, right, tip, left, [0, 1], [0.5, 0], [1, 1], fin)
    // The lit fin's pink light on the crown, stepping back with it.
    if (i === lit) c.light(hat, add(seat(0, z, 1), [0, -h / 3, -3]), h / 3, blend4(dye(pink, 'glow'), dye(cyan, 'glow'), 0.25), 3.5)
  }
}

function songbirdNest(c: ItemContext): void {
  const { m, q } = c
  const [, teal, cream, copper] = palettes.W2
  const xf = perch(c, -4, 16, -34, 0, 0.05, 0.08)
  const twig = dye('#7a5a3a', 'wood')
  m.grid(48, 4, (u, v) => m.point(xf([(30 + 8 * v) * sin(tau * u), -16 * v, (26 + 7 * v) * cos(tau * u)]), [u * 24, v * 4], twig), true)
  m.oval([0, -13, 0], [36, 5, 31], dye('#b78c52', 'straw'), xf, 12)
  // Weave two willow switches over and under each other around the lip.
  for (const s of [-1, 1]) {
    m.tube((t) => {
      const a = tau * t
      const r = 37 + 2 * s * cos(6 * a)
      return xf([r * sin(a), -14 + 3 * s * sin(6 * a), (r - 5) * cos(a)])
    }, 3.6, dye(s < 0 ? '#a46c37' : '#dab577', 'wood'), 88, 6)
  }
  // Two birds; the one in front lifts a wing twice per 10 s.
  for (const [x, z, col, wing] of [[-14, 8, teal, true], [14, -6, copper, false]] as const) {
    const body: Transform3 = (p) => xf(add([x, -24, z], p))
    const plumage = dye(col, 'feather')
    m.oval([0, 0, 0], [11, 10, 13], plumage, body, 10)
    m.oval([0, -11, 8], [8, 8, 8], plumage, body, 9)
    for (const s of [-1, 1]) m.oval([4 * s, -13, 14], [2.4, 2.4, 2], dye('#261e1a', 'enamel'), body, 6)
    polyFan(m, body, [[-4, -10], [4, -10], [0, -5]], dye(cream, 'enamel'), 16)
    const lift = wing ? 0.9 * Math.max(0, sin(tau * q.time * 0.2)) : 0
    polyFan(m, ([px, py]) => body([8 + px * cos(lift), py - px * sin(lift), -2]), [[0, -4], [10, 0], [6, 8], [0, 6]], dye(cream, 'feather'), 0, [4, 2])
  }
}

export const perchItems = {
  'alley-noodle-lid': { draw: noodleLid },
  'alley-leaf-cap': { draw: leafCap },
  'alley-card-visor': hatItem(cardVisor),
  'alley-sardine-helm': { draw: sardineHelm },
  'alley-news-boat': { draw: newsBoat },
  'alley-tin-crown': { draw: tinCrown },
  'alley-sign-hat': { draw: signHat },
  'alley-straw-tiara': hatItem(strawTiara),
  'school-notes-hat': { draw: notesHat },
  'school-mortarboard': { draw: mortarboard },
  'school-lid-hat': { glass: true, draw: lidHat },
  'school-bookmark-cap': { draw: bookmarkCap },
  'neon-headlamp': hatItem(headlamp),
  'neon-fin-strip': hatItem(finStrip),
  'school-songbird-nest': { draw: songbirdNest }
} satisfies ItemDrawers
