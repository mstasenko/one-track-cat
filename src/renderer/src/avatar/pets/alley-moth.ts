import { add, blend4, cos, mix, PI, profile, sin, smooth, tau } from '../mesh'
import { dye, polyFan } from '../tailoring'
import type { ItemContext, Vec2, Vec3, Vec4 } from '../types'
import { hover } from './kit'

/** One wing: a polar fan from its base, u from the costa (leading edge) to the inner margin, v from the base out to the
 * margin at `reach(u)`. */
interface WingShape { base: Vec2; from: number; to: number; reach: (u: number) => number }

const point = (w: WingShape, u: number, v: number): Vec2 => {
  const a = mix(w.from, w.to, u)
  const d = v * w.reach(u)
  // The hindwing's inner web rises under the forewing, so no gap opens between the two wing bases.
  const web = w === hindwing ? 3.6 * (1 - smooth(0, 0.42, v)) : 0
  return [w.base[0] + d * cos(a), w.base[1] - d * sin(a) - web]
}

const fract = (x: number): number => x - Math.floor(x)

// Spread like a specimen, seen from above with the head up: a long triangular forewing over a round hindwing.
const forewing: WingShape = { base: [3, -8], from: 0.14, to: -0.82, reach: (u) => profile([[0, 31], [0.1, 33], [0.5, 27], [0.85, 22], [1, 20]], u)[0] ?? 0 }
const hindwing: WingShape = { base: [3, -4], from: -0.2, to: -1.5, reach: (u) => profile([[0, 19], [0.3, 24], [0.6, 24], [0.85, 20], [1, 14]], u)[0] ?? 0 }

/** A dusty emperor-type moth of the alley: feathery antennae, a furry thorax with a pale collar, a ringed abdomen, and
 * taupe forewings over faded rust hindwings with wavy pale lines, a dark margin, a chequered fringe and an eyespot on
 * every wing. Fore and hind wings are coupled, as a moth's are. theta turns once per 10 s; y points down. */
export function alleyMoth(c: ItemContext): void {
  const { m } = c
  const { at, theta } = hover(c, 1.4, 6)
  const o: Vec3 = [10 * cos(theta), 0, 10 * sin(theta)]
  const body = (p: Vec3): Vec3 => at(add(o, p))
  const velvet = (hex: string): Vec4 => dye(hex, 'velvet')
  const fleece = (hex: string): Vec4 => dye(hex, 'fleece')
  // It flutters eight times a loop while circling; each wing turns back about the hinge line x = 3, its outer part a
  // little further as it bends.
  const flap = 0.4 + 0.4 * sin(8 * theta)
  const bend = 0.12 * sin(8 * theta - 1)
  const place = (s: number, [x, y]: Vec2, h: number): Vec3 => {
    const d = x - 3
    const f = flap + bend * (d / 32) ** 2
    return body([s * (3 + d * cos(f) + h * sin(f)), y, h * cos(f) - d * sin(f)])
  }
  const taupe = velvet('#8d8172')
  const pale = velvet('#ddd4c2')
  const dark = velvet('#4c443b')
  const rust = velvet('#a8704f')
  const hair = velvet('#6f6458')
  // Per-vertex inks: dark hair at the base, a darker margin, a pale chequered fringe and faint darker veins.
  const ink = (main: Vec4, v: number, i: number): Vec4 => {
    if (v === 1) return blend4(main, pale, i % 2 ? 0.95 : 0.45)
    const vein = i % 2 && v > 0.2 ? 0.12 : 0
    return blend4(blend4(blend4(hair, main, smooth(0.08, 0.36, v)), dark, smooth(0.8, 0.95, v)), dark, vein)
  }
  // A wavy line of the wing pattern across the wing at v = at(u), `width` units wide, a little above the wing.
  const line = (s: number, w: WingShape, mid: (u: number) => number, width: number, mat: Vec4, h: number): void => {
    m.grid(14, 1, (u, k) => {
      const v = mid(u) + (k - 0.5) * width / w.reach(u)
      m.point(place(s, point(w, u, v), h), [u, k], mat)
    }, false, [14, 1])
  }
  // An eyespot: a pale rim, a dark ring, an ochre ring, a rust iris and a dark centre with a pale crescent. The discs
  // keep the wing's uv (design units / 4, centre included), so the velvet pile runs on through them.
  const eyespot = (s: number, w: WingShape, u: number, v: number, r: number, h: number): void => {
    const [x, y] = point(w, u, v)
    const xf = ([a, b, z]: Vec3): Vec3 => place(s, [4 * a, 4 * b], z)
    const disc = (cx: number, cy: number, rx: number, ry: number, mat: Vec4, n: number, z: number): void => {
      const rim = Array.from({ length: n }, (_, i): Vec2 => [(cx + rx * cos(tau * i / n)) / 4, (cy + ry * sin(tau * i / n)) / 4])
      polyFan(m, xf, rim, mat, z, [cx / 4, cy / 4], [0, 0, 0, 0])
    }
    const rings: [number, Vec4][] = [[1, pale], [0.9, dark], [0.74, velvet('#d39a44')], [0.55, velvet('#9a4a2c')], [0.4, velvet('#231d1a')]]
    rings.forEach(([k, mat], i) => { disc(x, y, k * r, 0.88 * k * r, mat, 14, h + 0.055 * i) })
    disc(x - 0.12 * r, y - 0.14 * r, 0.19 * r, 0.12 * r, pale, 8, h + 0.28)
  }
  // A wing membrane; its last row is the fringe, the one before it at v 0.95, so the dark margin ends crisply on it.
  const membrane = (s: number, w: WingShape, cols: number, rows: number, h: number, main: Vec4): void => {
    const size = w === forewing ? 7.5 : 6
    m.grid(cols, rows, (u, t, i, j) => {
      const v = j === rows ? 1 : 0.95 * t * rows / (rows - 1)
      m.point(place(s, point(w, u, v), h), [size * u, size * v], ink(main, v, i))
    }, s < 0, [cols, rows])
  }
  for (const s of [-1, 1]) {
    membrane(s, hindwing, 12, 9, 0, rust)
    line(s, hindwing, (u) => 0.785 + 0.02 * sin(9 * u), 1, pale, 0.12)
    eyespot(s, hindwing, 0.61, 0.54, 4.35, 0.2)
    membrane(s, forewing, 14, 10, 0.9, taupe)
    line(s, forewing, (u) => 0.28 + 0.028 * sin(11 * u), 0.95, pale, 1)
    line(s, forewing, (u) => 0.735 + 0.025 * sin(9 * u + 1), 1, dark, 1)
    line(s, forewing, (u) => 0.79 + 0.025 * sin(9 * u + 1), 1.05, pale, 1.04)
    eyespot(s, forewing, 0.47, 0.515, 4.65, 1.15)
  }
  // A ball with fleece uv of about two output pixels per noise cell; `fuzz` roughens its outline into tufts (the hash
  // of the column wraps at the seam, sin(PI v) keeps the poles closed).
  const ball = (p: Vec3, r: Vec3, mat: Vec4, n: number, fuzz = 0): void => {
    m.grid(2 * n, n, (u, v, i, j) => {
      const a = tau * u
      const t = PI * (v - 0.5)
      const k = 1 + fuzz * sin(PI * v) * (fract(sin((i % (2 * n)) * 12.99 + j * 78.23) * 437.58) - 0.5)
      m.point(body(add(p, [k * r[0] * sin(a) * cos(t), k * r[1] * sin(t), k * r[2] * cos(a) * cos(t)])), [10 * u, 5 * v], mat)
    }, false, [2 * n, n])
  }
  // The abdomen tapers in rings from inside the thorax and sways a little at its tip.
  const sway = 1.2 * sin(4 * theta)
  m.grid(10, 12, (u, v, _i, j) => {
    const r = profile([[0, 3.4], [0.25, 4.2], [0.6, 3.6], [1, 1]], v)[0] ?? 1
    const a = tau * u
    m.point(body([r * sin(a) + sway * v * v, mix(-5.4, 16, v), 1 + r * cos(a)]), [5 * u, 6 * v], fleece(j % 2 ? '#a5978a' : '#786b5e'))
  }, false, [10, 12])
  ball([0, -9, 1.2], [4.8, 5.9, 4.3], fleece('#86776a'), 10, 0.22)
  // The tegulae: hairy flaps over the wing bases either side of the thorax.
  for (const s of [-1, 1]) ball([s * 3.4, -8.6, 2.4], [2.6, 4.6, 2.2], fleece('#9a8b7b'), 6, 0.4)
  ball([0, -12.8, 2.2], [4.3, 2.2, 3.2], fleece('#d6ccbb'), 7, 0.3)
  ball([0, -15.5, 1.5], [2.8, 2.4, 2.6], fleece('#6f6357'), 6)
  for (const s of [-1, 1]) {
    m.oval([s * 1.9, -15.9, 2.6], [1.3, 1.3, 1.1], dye('#1c1715', 'enamel'), body, 4)
    // Comb antennae, seated in the head: a narrow shaft with seven pairs of swept teeth; they sway with the flutter.
    const tilt = 0.06 * sin(8 * theta + 1)
    const shaft = (t: number): Vec2 => [s * (1.4 + 11 * t + 2 * sin(PI * t) + 3 * tilt * t), -17.5 - 13 * t + 2 * t * t + 1.05 * (1 - smooth(0, 0.24, t))]
    // w units across the shaft at t, at depth z.
    const across = (t: number, w: number, z: number): Vec3 => {
      const [x, y] = shaft(t)
      const [a, b] = shaft(t + 0.01)
      const len = Math.hypot(a - x, b - y)
      return body([x - w * (b - y) / len, y + w * (a - x) / len, z])
    }
    m.grid(2, 8, (u, v) => { m.point(across(v, (2 * u - 1) * mix(0.68, 0.24, v), 3), [u, v], velvet('#73533a')) }, false, [2, 8])
    for (let i = 0; i < 7; i += 1) {
      const t = 0.08 + 0.125 * i
      const reach = 2.35 * sin(PI * t) ** 0.7
      for (const side of [-1, 1]) {
        m.grid(1, 1, (u, v) => {
          const f = t + 0.074 * v + (u - 0.5) * mix(0.079, 0.018, v)
          m.point(across(f, side * reach * v, 2.94), [u, v], velvet('#a17b52'))
        })
      }
    }
  }
}
