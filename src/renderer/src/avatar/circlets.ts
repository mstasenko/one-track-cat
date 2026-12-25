import { add, cos, mix, PI, rotate, sin, tau, type Mesh } from './mesh'
import { materials, paint } from './finishes'
import { hatItem } from './fit'
import { palettes } from './palettes'
import { champagne, dye, flatDisc, polyFan, sparkler } from './tailoring'
import type { ItemContext, ItemDrawers, Transform3, Vec2, Vec3, Vec4 } from './types'

// Circlets: a band over the brow and temples with parts set along it. The arc stops in front of the ears (like the
// shipped diadem), so every circlet keeps both ears up. Motion closes on the 10 s avatar clock.

/** Brow arc in hat coordinates for u in -1..1 (temple to temple), `out` units outward from the band. */
function brow(u: number, out = 0): Vec3 {
  const len = Math.hypot(129, 144 * u)
  return [129 * u + out * 144 * u / len, 265 - 14 * u * u, 150 - 72 * u * u + out * 129 / len]
}

/** Local frame of a part on the arc: x along the band, y down, z outward; `tilt` leans it back (radians). */
function onBrow(hat: Transform3, u: number, tilt = 0): Transform3 {
  const o = brow(u)
  const len = Math.hypot(129, 144 * u)
  const t: Vec3 = [129 / len, -28 * u / len, -144 * u / len]
  const n: Vec3 = [144 * u / len, 0, 129 / len]
  const c = cos(tilt)
  const s = sin(tilt)
  return ([x, y, z]) => hat([
    o[0] + t[0] * x + n[0] * (z * c - y * s),
    o[1] + t[1] * x + y * c + z * s,
    o[2] + t[2] * x + n[2] * (z * c - y * s)
  ])
}

function band(m: Mesh, hat: Transform3, r: number, mat: Vec4, reach = 1, out = 0): void {
  m.tube((t) => hat(brow(mix(-reach, reach, t), out)), r, mat, 48, 6)
}

function capCrown({ m }: ItemContext, hat: Transform3): void {
  const [, brick, oat, ochre, steel] = palettes.A1
  const metal = dye(steel, 'metal')
  band(m, hat, 4.5, metal)
  const caps = [brick, oat, ochre]
  for (let i = 0; i < 7; i += 1) {
    // Tighten the spacing in x as the band turns away towards the temples.
    const t = (i - 3) / 3
    const cap = onBrow(hat, 0.93 * t - 0.1 * t ** 3, 0.15 + 0.08 * sin(i * 2.1))
    const lift: Transform3 = (p) => cap(add(p, [0, -15, 1]))
    flatDisc(m, lift, 0, 0, 13, 13, dye(caps[i % 3] ?? brick, 'enamel'), 24, 4)
    // 21 shallow flutes, all kept at export detail. The back edge bites into the wire.
    m.grid(42, 1, (a, v, j) => {
      const r = mix(13, j % 2 === 0 ? 18.5 : 16.5, v)
      m.point(lift([r * cos(tau * a), r * sin(tau * a), 4 - 8 * v]), [a * 4, v], metal)
    }, true, [42, 1])
  }
}

function aerialCirclet({ m, q }: ItemContext, hat: Transform3): void {
  const [, , graphite, signal] = palettes.N2
  band(m, hat, 5, dye(graphite, 'brushed'))
  const ferrule = dye('#ac7049', 'brushed')
  const heights = [52, 84, 110, 74, 46]
  heights.forEach((h, i) => {
    const mast = onBrow(hat, (i - 2) * 0.42, -0.15)
    // The masts lag the head roll and sway, 5 cycles per 10 s; the beads light in a chase around the band.
    const sway = -0.7 * q.roll + 2.5 * sin(tau * (q.time * 0.5 + i * 0.2))
    const at = (t: number): Vec3 => mast([sway * t * t, -h * t, 2])
    m.tube(at, 2.8, dye('#b9bdc4', 'brushed'), 8, 6)
    m.tube((t) => at(13 * t / h), (t) => mix(7, 4.5, t), ferrule, 2, 6)
    const k = 0.5 + 0.5 * cos(tau * (q.time * 0.5 - i / 5))
    const bead: Vec4 = [mix(0.35, 1, k), mix(0.1, 0.29, k), mix(0.1, 0.24, k), materials.glow]
    m.oval(at(1), [7, 8, 7], i % 2 ? bead : dye(signal, 'glow'), (p) => p, 8)
  })
}

/** Lit part of a moon disc between the limb (right half) and the terminator; k from 1 (new) to -1 (full). */
function phase(m: Mesh, xf: Transform3, r: number, k: number, mat: Vec4): void {
  m.grid(28, 3, (t, s) => {
    const a = mix(-PI / 2, PI / 2, t)
    m.point(xf([mix(k * r * cos(a), r * cos(a), s), r * sin(a), 0.8]), [t, s], mat)
  })
}

function moonCirclet(c: ItemContext, hat: Transform3): void {
  const { m } = c
  const [, midnight, , , roseGold] = palettes.W5
  band(m, hat, 2.6, dye(roseGold, 'brushed'))
  const dark = dye(midnight, 'enamel')
  const k = 0.5 + 0.5 * cos(tau * c.q.time * 0.3)
  const lit: Vec4 = [mix(0.35, 0.72, k), mix(0.44, 0.78, k), mix(0.68, 0.95, k), materials.glow]
  for (let i = 0; i < 5; i += 1) {
    const disc = onBrow(hat, (i - 2) * 0.38, 0.2)
    const xf: Transform3 = (p) => disc(add(p, [0, -16, 2]))
    flatDisc(m, xf, 0, 0, 14, 14, dark, 16)
    m.tube((t) => xf([14.5 * cos(tau * t), 14.5 * sin(tau * t), 0.4]), 2.6, dye(roseGold, 'brushed'), 32, 6)
    phase(m, xf, 13.2, 1 - i / 2, lit)
  }
  // The middle disc's pearl light, in its pulse, on the brow fur round the band.
  c.light(onBrow(hat, 0, 0.2), [0, -16, 6], 18, lit, 3)
}

// Five-lobed ivy leaf outline, stem at the origin, tip up (-y).
const ivy: readonly Vec2[] = [[0, 0], [-6, -2], [-11, -7], [-6, -9], [-7, -15], [-2, -14], [0, -21], [2, -14], [7, -15], [6, -9], [11, -7], [6, -2]]

function ivyWreath({ m }: ItemContext, hat: Transform3): void {
  const [, moss, ochre, cream] = palettes.W4
  // The vine winds around the band line.
  m.tube((t) => {
    const u = mix(-1.05, 1.05, t)
    return hat(add(brow(u, 3), [0, 3.5 * sin(9 * tau * t), 3.5 * cos(9 * tau * t)]))
  }, 3, dye('#5a4632', 'wood'), 64, 6)
  // Light ivy leaves with every third one in the palette's darker moss, so the wreath reads on dark coats too.
  const light = dye('#a4ba58', 'enamel')
  const dark = dye(moss, 'matte')
  for (let i = 0; i < 14; i += 1) {
    const u = mix(-1, 1, (i + 0.5) / 14)
    const side = i % 2 ? 1 : -1
    const xf = onBrow(hat, u, -0.15)
    const turn = side * 0.7 + 0.2 * sin(i * 1.7)
    const size = 1.8 + 0.3 * sin(i * 2.3)
    const leaf = (p: Vec3): Vec3 => xf([size * (p[0] * cos(turn) - p[1] * sin(turn)), size * (p[0] * sin(turn) + p[1] * cos(turn)), 4 + p[2]])
    polyFan(m, leaf, ivy, i % 3 === 2 ? dark : light, 0, [0, -8])
  }
  for (const u of [-0.55, 0.08, 0.62]) {
    for (const [dx, dy] of [[0, 0], [4.5, 2], [1, 4.5]] as const) {
      m.oval(onBrow(hat, u)([1.8 * dx, 1.8 * dy - 12, 7]), [5.6, 5.6, 5.6], dye(u > 0 ? cream : ochre, 'enamel'), (p) => p, 5)
    }
  }
}

function zigzagBand({ m }: ItemContext, hat: Transform3): void {
  const [, teal, cream] = palettes.W2
  const cloth = paint('canvas', teal, { second: cream, kind: 'chevron' })
  // One full repeat across the width centres the chevron tips between the silk bindings.
  m.grid(48, 6, (u, v) => m.point(onBrow(hat, mix(-1.02, 1.02, u))([0, mix(-11, 11, v), 1 + 1.5 * sin(PI * v)]), [u * 56, v * 8], cloth.mat, cloth.flow))
  for (const y of [-11, 11]) m.tube((t) => onBrow(hat, mix(-1.02, 1.02, t))([0, y, 1]), 3, dye(teal, 'silk'), 48, 6)
}

// Half a leaf, from the stem to the tip and back along the fold.
const laurel: readonly Vec2[] = [[0, 0], [6, -7], [8, -15], [5, -24], [0, -32]]

function gildedLaurel({ m }: ItemContext, hat: Transform3): void {
  const gilt = dye('#c9a14a', 'metal')
  const pale = dye('#ecc363', 'brushed')
  // Two sprays from the temples that stop short of each other over the brow.
  for (const s of [-1, 1]) {
    m.tube((t) => hat(brow(s * mix(1.02, 0.14, t), 2)), 2.8, gilt, 24, 6)
    for (let i = 0; i < 6; i += 1) {
      const xf = onBrow(hat, s * mix(0.96, 0.22, i / 5), -0.12)
      for (const [turn, size, metal] of [[0.52, 1, pale], [2.04, 0.78, gilt]] as const) {
        const a = -s * turn
        // Two facets pressed along the midrib catch the light separately as the head turns.
        for (const side of [-1, 1]) {
          const leaf: Transform3 = ([x, y]) => xf([
            size * (side * x * cos(a) - y * sin(a)),
            size * (side * x * sin(a) + y * cos(a)),
            4 - 0.4 * size * x
          ])
          polyFan(m, leaf, laurel, metal)
        }
      }
    }
  }
}

function crescentPin({ m }: ItemContext, hat: Transform3): void {
  const [, midnight, , pale, roseGold] = palettes.W5
  const silver = dye(pale, 'brushed')
  // A crescent hair clip above the viewer-right brow, pinned through the fur.
  const pin = onBrow(hat, 0.36, 0.25)
  const at: Transform3 = (p) => pin(add([0, -26, 6], [1.5 * p[0], 1.5 * p[1], 1.5 * p[2]]))
  m.tube((t) => {
    const a = mix(-2, 2.5, t)
    return at([17 * sin(a), -17 * cos(a), 0])
  }, (t) => 0.6 + 8.9 * sin(PI * t), dye(roseGold, 'metal'), 40, 12)
  m.tube((t) => at([mix(-27, 24, t), mix(6, 2, t), mix(-3, 2, t)]), 2.6, silver, 6, 6)
  m.oval([24, 2, 2], [7, 7, 3.5], silver, at, 10)
  m.oval([24, 2, 4.5], [4.8, 4.8, 3.5], dye(midnight, 'gem'), at, 8)
}

/** Eight arc segments in a tilted ring over the head; the ring turns and a bright head chases round it. */
function loadingRing(c: ItemContext, hat: Transform3): void {
  const { m, q } = c
  const [, , , cyan] = palettes.N1
  const tilt = rotate(0, 0.45, 0)
  const arc = (a: number): Vec3 => add([0, 112, 18], tilt([100 * sin(a), 0, 100 * cos(a)]))
  const leading = dye(cyan, 'glow')
  const spin = tau * q.time * 0.4
  for (let i = 0; i < 8; i += 1) {
    const a0 = spin + i * tau / 8
    const k = (((i / 8 - q.time * 0.4) % 1) + 1) % 1
    const lit: Vec4 = [0.13, mix(0.3, 0.9, k), mix(0.36, 1, k), materials.glow]
    m.tube((t) => hat(arc(a0 + 0.6 * t)), 4.2, i === 0 ? leading : lit, 14, 6)
  }
  c.light(hat, arc(spin + 0.3), 30, leading, 1.4)
}

/** Five bent pages orbiting over the head, one turn per 10 s, each fluttering on its own beat. */
function pageHalo({ m, q }: ItemContext, hat: Transform3): void {
  const [, ink, parchment, wine] = palettes.W7
  const paper = dye(parchment, 'paper')
  const writing = dye(ink, 'paper')
  for (let i = 0; i < 5; i += 1) {
    const a = tau * (q.time / 10 + i / 5)
    const flutter = 0.25 * sin(tau * (q.time * 0.4 + i / 5))
    const o: Vec3 = [104 * sin(a), 148 + 6 * sin(2 * a), 18 + 104 * cos(a)]
    const page: Transform3 = ([x, y, z]) => {
      const bend = x * x / 100 + flutter * x + z
      return hat(add(o, [x * cos(a) + bend * sin(a), y, -x * sin(a) + bend * cos(a)]))
    }
    m.grid(8, 1, (u, v) => m.point(page([mix(-20, 20, u), mix(-26, 26, v), 0]), [u * 4, v * 6], paper), false, [4, 1])
    // Both faces turn into view. Keep the writing just clear of the chords of the bent paper.
    for (const z of [-0.5, 0.5]) {
      for (const [y, end] of [[-16, 14], [-5, 4]] as const) {
        m.grid(4, 1, (u, v) => m.point(page([mix(-14, end, u), y + 5.5 * v, z]), [u, v], writing))
      }
    }
    m.oval([8, 13, 0], [7, 7, 2.5], dye(wine, 'wax'), page, 8)
  }
}

function sparklerHeadband(c: ItemContext, hat: Transform3): void {
  const { m, q } = c
  const gold = dye('#f4b643', 'metal')
  band(m, hat, 8, dye('#17274a', 'velvet'))
  band(m, hat, 2.5, gold, 1, 7)
  const theta = tau * q.time / 10
  for (const s of [-1, 0, 1]) {
    const base = brow(s * 0.38, 6)
    const tip: Vec3 = [74 * s + 3 * sin(4 * theta + s), 153 + 48 * Math.abs(s), 134]
    m.tube((t) => hat([mix(base[0], tip[0], t), mix(base[1], tip[1], t), mix(base[2], tip[2], t)]), 3, gold, 5, 6)
    m.oval(base, [9, 10, 6], gold, hat, 8)
    const k = sparkler(m, hat, tip, theta, s)
    if (s === 0) c.light(hat, tip, 55, champagne, 0.2 + 0.16 * k)
  }
}

export const circletItems = {
  'new-year-sparkler-headband': hatItem(sparklerHeadband),
  'alley-cap-crown': hatItem(capCrown),
  'neon-aerial-circlet': hatItem(aerialCirclet),
  'school-moon-circlet': hatItem(moonCirclet),
  'school-ivy-wreath': hatItem(ivyWreath),
  'school-zigzag-band': hatItem(zigzagBand),
  'school-gilded-laurel': hatItem(gildedLaurel),
  'school-crescent-pin': hatItem(crescentPin),
  'neon-loading-ring': hatItem(loadingRing),
  'school-page-halo': hatItem(pageHalo)
} satisfies ItemDrawers

