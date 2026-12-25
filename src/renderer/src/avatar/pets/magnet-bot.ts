import { add, blend4, cos, max, mix, PI, rotate, scale, sin, smooth, sub, tau, type Mesh } from '../mesh'
import { palettes } from '../palettes'
import { cushion, dye, polyFan, rounded } from '../tailoring'
import type { ItemContext, Vec2, Vec3, Vec4 } from '../types'
import { glowOf, hover } from './kit'

/** A count that Mesh.grid's detail scaling turns back into `n` at every detail: a small hard-surface prop facets below
 * its modelled count, and the product details (0.50, 0.42, 0.35) would otherwise halve it. */
const steady = (m: Mesh, n: number): number => Math.floor(n / Math.min(1, Math.max(0.01, m.detail)))

// The horseshoe's centre line: legs at x -R and R from the pole faces (y 18) up to y 4, joined by a half circle.
const R = 19
const LEG = 14
const ARCH = PI * R
const LENGTH = 2 * LEG + ARCH

/** Centre line point and its outward normal in the magnet's plane at arc length s from the left pole face. */
function spine(s: number): [Vec3, Vec3] {
  if (s < LEG) return [[-R, 18 - s, 0], [-1, 0, 0]]
  if (s > LEG + ARCH) return [[R, 4 + s - LEG - ARCH, 0], [1, 0, 0]]
  const a = PI * (1 - (s - LEG) / ARCH)
  return [[R * cos(a), 4 - R * sin(a), 0], [cos(a), -sin(a), 0]]
}

/** A horseshoe magnet bot: a bent bar of square stock in red enamel with ground steel poles, a sensor pod with one
 * optic on its crown, an arc crackling between the poles, and a loose hex nut hanging from one of them. */
export function magnetBot(c: ItemContext): void {
  const { m } = c
  const { at, theta } = hover(c, 1.3, 4, rotate(0.3, 0.08, 0))
  const k = (n: number): number => steady(m, n)
  const [, night, , lime, teal] = palettes.N3
  const steel = dye('#c9ccd2', 'brushed')
  const band = dye(palettes.N5[2], 'enamel')
  // The bar from arc length s0 to s1, a rounded-square section 11 wide and 9 deep.
  const section = (s: number, u: number, scale = 1): Vec3 => {
    const [p, n] = spine(s)
    const [a, b] = rounded(u * tau, 0.45)
    return add(p, [n[0] * 5.5 * a * scale, n[1] * 5.5 * a * scale, 4.5 * b * scale])
  }
  const bar = (s0: number, s1: number, rows: number, mat: (s: number) => Vec4): void => {
    m.grid(16, rows, (u, v) => {
      const s = mix(s0, s1, v)
      m.point(at(section(s, u)), [u * 4, v * rows], mat(s))
    }, false, [16, rows])
  }
  // Red enamel, grimy where hands gripped the legs, with flakes chipped off to bare steel on the front face.
  const red = dye('#c3342a', 'enamel')
  const grime = dye('#5a2a1e', 'enamel')
  bar(6.7, LENGTH - 6.7, 24, (s) => blend4(red, grime, 0.5 * (smooth(17, 7, s) + smooth(LENGTH - 17, LENGTH - 7, s))))
  // Each flake is longer along the bar (x) than across it (y), worn along the outer edge: a chipped shoulder with a
  // small satellite, and a nick low on the other leg.
  const flake: Vec2[] = [[2.7, 0.1], [0.7, 1], [-0.4, 0.45], [-2.5, 0.3], [-1.8, -0.85], [1.4, -0.55]]
  for (const [s, out, size] of [[31, 3.4, 1], [36, 3.8, 0.48], [LENGTH - 10, 2.9, 0.7]] as const) {
    const [p, n] = spine(s)
    const along = (x: number, y: number): Vec3 => [p[0] + n[0] * (out + y) - n[1] * x, p[1] + n[1] * (out + y) + n[0] * x, 4.55]
    polyFan(m, ([x, y]) => at(along(size * x, size * y)), flake, dye('#b4b8bd', 'metal'))
  }
  for (const [s0, s1, face] of [[0, 6, 0], [LENGTH - 6, LENGTH, LENGTH]] as const) {
    bar(s0, s1, 2, () => steel)
    bar(s0 === 0 ? 6 : s0 - 0.7, s0 === 0 ? 6.7 : s0, 1, () => band)
    // The ground pole face.
    m.grid(16, 1, (u, v) => { m.point(at(section(face, u, v)), [u, v], steel) }, false, [16, 1])
  }
  // The sensor pod straddles the crown; its optic looks slowly about.
  const lit = Math.floor((theta / tau) * 4) % 2
  const hue = lit ? lime : teal
  cushion(m, at, [0, -22, 0], [7.5, 4.6, 5.6], dye(palettes.N2[2], 'enamel'), 0.5, k(8))
  const eye: Vec3 = [0, -22, 5.7]
  m.tube((t) => at(add(eye, [3.3 * cos(tau * t), 3.3 * sin(tau * t), 0.3])), 1, dye('#9aa0a8', 'metal'), k(16), k(4))
  m.grid(16, 1, (u, v) => { m.point(at(add(eye, [2.9 * v * cos(tau * u), 2.9 * v * sin(tau * u), 0])), [u, v], dye(hue, 'led')) }, false, [16, 1])
  const look: Vec3 = [0.8 * sin(theta), 0.4 * sin(2 * theta), 0.15]
  m.grid(12, 1, (u, v) => {
    m.point(at(add(add(eye, look), [1.55 * v * cos(tau * u), 1.55 * v * sin(tau * u), 0])), [u, v], dye(night, 'enamel'))
  }, false, [12, 1])
  m.oval(add(eye, [-1.35, -1.45, 0.6]), [0.6, 0.6, 0.3], dye('#f4fff8', 'glow'), at, k(4))
  m.oval(add(eye, [0, 0, 0.2]), [3.3, 3.3, 1.3], dye('#cfe8f6', 'glass'), at, k(6))
  // An arc crackles across the gap between the pole faces, in the old spark's colour; it jumps to a new path sixteen
  // times a loop, with a fainter second branch. Both leave from inside the steel and clear its corners.
  const step = Math.floor((theta / tau) * 16)
  const jitter = (i: number, salt: number): number => {
    const h = sin(i * 12.9898 + step * 78.233 + salt) * 43758.5453
    return 2 * (h - Math.floor(h)) - 1
  }
  for (const [salt, sag, r, k4] of [[0, 2, 1.6, 1], [7, 5, 1.2, 0.4]] as const) {
    const knot = (i: number): Vec3 => {
      const x = mix(-R + 3, R - 3, i / 10)
      if (i === 0 || i === 10) return [x, 17.5, 0]
      const y = 19.5 + sag * sin(PI * i / 10) + 3.5 * jitter(i, salt)
      return [x, i === 1 || i === 9 ? max(19.5, y) : y, 1.5 * jitter(i, salt + 3)]
    }
    m.tube((t) => {
      const i = Math.min(9, Math.floor(t * 10))
      const a = knot(i)
      const b = knot(i + 1)
      return at(add(a, scale(sub(b, a), t * 10 - i)))
    }, r, glowOf(hue, k4), k(20), 3)
  }
  // Its light: the arc's colour from the gap between the poles, flickering as it jumps.
  c.light(at, [0, 12, 0], 26, glowOf(hue, 1), 1 + 0.3 * jitter(0, 11))
  // A hex nut hangs from the right pole face by one flat: a six-sided prism with its bore facing the viewer, a bright
  // chamfer round the front face and a dark bore (rows repeat at each ink edge).
  const outer = 3.5
  const mount: Vec3 = [R + 1, 18 + outer * Math.sqrt(3) / 2 - 0.06, 1]
  const rows: Vec2[] = [[1.6, 1.3], [3, 1.3], [3, 1.3], [outer, 0.8], [outer, 0.8], [outer, -1.2], [outer, -1.2], [1.6, -1.2], [1.6, -1.2], [1.6, 1.3]]
  const [cut, iron, bore] = [dye('#c3c7ca', 'metal'), dye('#838891', 'metal'), dye('#373941', 'metal')]
  m.grid(6, 9, (u, _v, _i, j) => {
    const [r, z] = rows[j] ?? [1.6, 0]
    m.point(at(add(mount, [r * cos(tau * u), r * sin(tau * u), z])), [u, j], j >= 8 ? bore : j === 2 || j === 3 ? cut : iron)
  }, false, [6, 9])
}
