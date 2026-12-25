import { add, blend4, cos, mix, norm, PI, profile, scale, sin, smooth, sub, tau, type Mesh } from '../mesh'
import { paint } from '../finishes'
import { palettes } from '../palettes'
import { dye, polyFan } from '../tailoring'
import type { ItemContext, Transform3, Vec2, Vec3, Vec4 } from '../types'
import { glowOf, hover } from './kit'

// Book Moth (Wizard School): a moth of book pages at the companion anchor. theta turns once per 10 s, so every motion
// closes on the avatar clock.

const [, , parchment, wine] = palettes.W7
const sepia = '#8c7556'
const toast = '#b48d58'

/** A page leaf as a fan from `root` to its margin, which runs through `keys` ([u, x, y], u 0 to 1 from the costa base
 * round to the inner margin) in the page plane (x out from the body, y down). `place` puts a page point in the moth
 * frame. The fan keeps its rows at every detail, and they crowd towards the margin, where old paper browns; a `marked`
 * leaf edges its outer margin (apex to tornus) with a russet band, as a moth's marginal line. */
function leaf(m: Mesh, keys: readonly (readonly number[])[], root: Vec2, place: (x: number, y: number) => Vec3, paper: Vec4, marked = true): void {
  const edge = dye(toast, 'paper')
  const russet = dye('#813e32', 'paper')
  m.grid(24, 6, (u, v, _i, j) => {
    const [bx = 0, by = 0] = profile(keys, u)
    // A small positive inner radius keeps the first row's normals defined.
    const r = mix(0.02, 1, v * (1.52 - 0.52 * v))
    const x = mix(root[0], bx, r)
    const y = mix(root[1], by, r)
    const aged = blend4(paper, edge, 0.76 * smooth(0.74, 1, r))
    const border = smooth(0.27, 0.48, u) * (1 - smooth(0.8, 0.98, u))
    const tint = marked && j === 5 ? blend4(aged, russet, 0.91 * border) : aged
    m.point(place(x, y), [x, y], tint)
  }, false, [24, 6])
}

/** Concentric discs on a page: [radius, material] from the outside in, each a little above the last. */
function roundel(m: Mesh, place: (x: number, y: number, h: number) => Vec3, at: Vec2, rings: readonly (readonly [number, Vec4])[]): void {
  rings.forEach(([r, mat], i) => {
    const pts: Vec2[] = []
    for (let k = 0; k < 14; k += 1) pts.push([at[0] + r * cos(tau * k / 14), at[1] + r * sin(tau * k / 14)])
    polyFan(m, ([x, y]) => place(x, y, 0.18 * (i + 1)), pts, mat, 0, at)
  })
}

const foreKeys = [[0, 0.65, -7], [0.2, 12, -12.5], [0.42, 24, -17], [0.55, 31, -18], [0.68, 29.5, -11], [0.82, 25, -2], [0.9, 19, 1.5], [1, 0.65, 0]]
const hindKeys = [[0, 0.65, -1], [0.25, 15, -1.5], [0.45, 22, 5], [0.62, 20, 13], [0.8, 11, 18], [1, 0.65, 7]]

export function bookMoth(c: ItemContext): void {
  const { m } = c
  const { at, theta } = hover(c, 1.4, 5)
  const calf = dye('#5e4130', 'leather')
  const gilt = dye('#b8914a', 'metal')
  const paper = dye(parchment, 'paper')
  const ink = paint('paper', '#60402f', { second: parchment, kind: 'bars' })
  const older = dye('#dccba2', 'paper')
  // It circles a little and beats its page wings eight times per loop. Each leaf bends behind the beat towards
  // its edge, and the lower leaves fold back a little further, by a gap that opens and closes with the beat, so the
  // pages riffle like a book flicked open without passing through each other.
  const o: Vec3 = [10 * cos(theta), 0, 10 * sin(theta)]
  const body: Transform3 = (p) => at(add(o, p))
  const gap = 0.035 + 0.04 * (0.5 + 0.5 * cos(8 * theta - 1.2))
  const open = 0.5 - 0.5 * sin(8 * theta - 0.6)
  const amber = '#e0701c'
  for (const s of [-1, 1]) {
    const page = (depth: number, h0: number) => (x: number, y: number, h = 0): Vec3 => {
      const k = Math.min(1, x / 31)
      const a = 0.5 + 0.45 * sin(8 * theta) + 0.14 * cos(8 * theta) * k * k + depth * gap
      const h1 = h0 + h + 1.3 * sin(PI * k)
      return body([s * (1.5 + x * cos(a) + h1 * sin(a)), y, -0.6 * x * sin(a) + h1 * cos(a)])
    }
    const top = page(0, 0.25)
    const under = page(1, -0.2)
    const hind = page(2, -0.6)
    const turn = (f: (x: number, y: number) => Vec3, t: number) => (x: number, y: number): Vec3 =>
      f(x * cos(t) - y * sin(t), x * sin(t) + y * cos(t))
    leaf(m, hindKeys, [0.8, 2], hind, paper)
    leaf(m, foreKeys, [0.8, -4], turn(under, 0.07), older, false)
    leaf(m, foreKeys, [0.8, -4], top, paper)
    // Print: lines of ragged word blocks [x, y, length] just above the page, with 'bars' gaps between the letters. A fine
    // pattern on the page itself averages out at preview size; word shapes and uneven line ends still read as text.
    const words = (on: typeof top, runs: readonly Vec3[]): void => {
      for (const [x, y, len] of runs) {
        m.grid(3, 1, (u, v, i) => {
          const h = i === 1 ? 1.43 : i === 2 ? 0.9 : 1.14
          m.point(on(x + len * u, y + 0.55 - h * (1 - v), 0.22), [u * len * 7.2, v], ink.mat, ink.flow)
        }, false, [3, 1])
      }
    }
    words(top, [[17, -12.3, 5.1], [14.5, -9.2, 6.7], [4.6, -6, 4.1], [10.6, -6, 8.8],
      [4.6, -3, 7.2], [13.7, -3, 4.4]])
    words(hind, [[4.5, 4.1, 5.4], [11.7, 4.1, 3.9], [4.5, 7.2, 3.7], [5.8, 10.3, 3.1]])
    // The forewing's discal spot is a wine initial with a gilt heart; the hindwing's eyespot is a gilt ring round an
    // amber light that brightens as the wings open.
    roundel(m, top, [11, -9], [[2.1, dye(wine, 'paper')], [0.9, gilt]])
    roundel(m, hind, [13, 8], [[3.4, dye(sepia, 'paper')], [2.7, gilt], [1.7, glowOf(amber, 0.35 + 0.65 * open)]])
  }
  // The eyespots' warm light reaches the cat from the moth's middle (its body: the spread wings), pulsing with them.
  c.light(body, [0, 6, 1], 30, glowOf(amber, 1), 0.3 + 0.7 * open)
  // Brown calf body with gilt bands, as a book's spine has, and bead eyes. Bands and abdomen are grids in the moth frame,
  // so they scale with it (a tube's radius is in frame units).
  const belly = (t: number): number => 3.6 * Math.sqrt(Math.max(0, 1 - t ** 4))
  // A band follows the body's own profile across its width (the thorax oval or the abdomen), just proud of the leather.
  const band = (y: number, chest = false): void => {
    m.grid(16, 2, (u, v) => {
      const yy = y + 1.1 * (v - 0.5)
      const t = (yy + 0.5) / 17
      const r = (chest ? Math.sqrt(1 - ((yy + 4.5) / 6.2) ** 2) : belly(t)) * (1.03 + 0.04 * sin(PI * v))
      const x = (chest ? 4.6 : 1) * r * cos(tau * u)
      const z = (chest ? 1 : 1 - t) + (chest ? 3.8 : 1) * r * sin(tau * u)
      m.point(body([x, yy, z]), [u, v], gilt)
    }, true, [16, 2])
  }
  m.oval([0, -4.5, 1], [4.6, 6.2, 3.8], calf, body, 12)
  band(-2.2, true)
  m.oval([0, -12, 1.6], [3, 2.6, 2.6], calf, body, 10)
  const eye = dye('#141010', 'enamel')
  for (const s of [-1, 1]) m.oval([s * 2.05, -12.35, 3.3], [1.7, 1.75, 1.45], eye, body, 8)
  m.grid(14, 10, (u, t) => {
    m.point(body([belly(t) * cos(tau * u), -0.5 + 17 * t, 1 - t + belly(t) * sin(tau * u)]), [u * 6, t * 8], calf)
  }, true, [14, 10])
  for (const t of [0.3, 0.72]) band(-0.5 + 17 * t)
  // Antennae: two small quill feathers (the feather finish draws the gilt shaft, barbs and tip), nodding with the beat.
  for (const s of [-1, 1]) {
    const nod = 1.2 * sin(8 * theta - 1)
    const spine = (v: number): Vec3 => [s * (1 + 5.5 * v + 2.5 * v * v), -14 - 11 * v + (1.5 + nod) * v * v, 1.8 - 1.2 * v]
    m.grid(2, 8, (u, v) => {
      const d = sub(spine(Math.min(1, v + 0.01)), spine(Math.max(0, v - 0.01)))
      const side = norm([-d[1], d[0], 0])
      const w = 1.38 * sin(PI * mix(0.12, 1, v)) * (1 - 0.35 * v) * (2 * u - 1)
      m.point(body(add(spine(v), scale(side, w))), [0.35 * (2 * u - 1), v], dye('#5a4330', 'feather'))
    }, false, [2, 8])
  }
  // A wine silk ribbon marker trails from the tail, swaying and twisting behind the circle; its end is cut in a V.
  m.grid(2, 12, (u, v) => {
    const along = v * (17 - 2.6 * (1 - Math.abs(2 * u - 1)))
    const sway = 3.2 * sin(4 * theta - 2.6 * v) * v + 0.8 * v
    const tw = 0.3 + 0.6 * sin(4 * theta - 2 * v)
    const w = 1.25 * (2 * u - 1)
    m.point(body([sway + w * cos(tw), 16 + along, 0.4 + w * sin(tw)]), [u, v * 6], dye(wine, 'silk'))
  }, false, [2, 12])
}
