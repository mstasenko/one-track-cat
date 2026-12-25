import { add, cos, PI, rotate, sin } from '../mesh'
import { dye, polyFan } from '../tailoring'
import type { ItemContext, Transform3, Vec2, Vec3 } from '../types'
import { unitOf } from './balloon'
import { hover } from './kit'

// Half of the cutter, from the crown between the ears to the gap between the feet.
const edge: readonly Vec2[] = [
  [0, -24], [9, -23], [18, -31], [21, -30], [22, -16], [25, -9], [24, -3], [20, 2],
  [13, 5], [18, 11], [20, 20], [23, 26], [21, 31], [14, 33], [6, 32], [0, 30]
]

export function gingerbreadCat(c: ItemContext): void {
  const { m } = c
  const { at: base, theta } = hover(c, 1.24, 0)
  const hop = Math.max(0, sin(3 * theta)) ** 2
  const rock = rotate(-0.08, 0, 0.09 * sin(3 * theta + 0.6))
  const at: Transform3 = (p) => base(add([0, 32 - 9 * hop, 0], rock(add(p, [0, -32, 0]))))
  const unit = unitOf(at)
  const crust = dye('#91411e', 'matte')
  const cookie = dye('#ce742e', 'matte')
  const cream = dye('#fff3cd', 'wax')
  const chocolate = dye('#441b19', 'enamel')
  const candy = dye('#d6203a', 'enamel')
  const tail = (t: number, z: number): Vec3 => [13 + 19 * sin(PI * t * 0.83), 23 - 22 * t - 5 * sin(PI * t), z]
  m.tube((t) => at(tail(t, -2)), 5.5 * unit, cookie, 32, 8)
  m.oval(tail(1, -2), [5.5, 5.5, 5.5], cookie, at, 12)
  m.tube((t) => at(tail(t, 3)), 1.5 * unit, cream, 30, 6)
  for (const s of [-1, 1]) {
    const side: Transform3 = ([x, y, z]) => at([s * x, y, z])
    // Separate fans meet across the neck so neither fills the notches under the cheeks.
    const half = edge.map(([x, y]): Vec2 => [s * x, y])
    for (const z of [-5, 5]) {
      polyFan(m, at, [...half.slice(0, 9), [0, 5]], cookie, z, [s * 10, -10])
      polyFan(m, at, [[0, 5], ...half.slice(8)], cookie, z, [s * 9, 20])
    }
    const n = edge.length - 1
    m.grid(n, 4, (_u, v, i) => {
      const [x, y] = edge[i] ?? [0, 0]
      const r = 1 + 0.065 * sin(PI * v)
      m.point(side([x * r, y * r, 10 * v - 5]), [i, v], crust)
    }, s < 0, [n, 4])
    // Fixed columns keep the piping on the cutter's corners even at export detail.
    m.grid(n, 5, (_u, v, i) => {
      const [x, y] = edge[i] ?? [0, 0]
      const [a, b] = edge[i - 1] ?? [-9, -23]
      const [d, e] = edge[i + 1] ?? [-6, 32]
      const r = 1.6 * cos(PI * v) / Math.hypot(d - a, e - b)
      m.point(side([0.88 * x + r * (e - b), 0.9 * y - r * (d - a), 5 + 2 * sin(PI * v)]), [i, v], cream)
    }, s < 0, [n, 5])
    m.oval([9 * s, -11, 6], [3.2, 3.8, 2], chocolate, at, 12)
    m.tube((t) => side([6 * t, -6 + 2.7 * sin(PI * t), 6]), 1.25 * unit, cream, 15, 5)
    m.oval([10 * s, 24, 6], [5, 3.4, 1.6], cream, at, 10)
  }
  m.oval([0, -7, 7], [3, 2, 1.5], chocolate, at, 10)
  for (const y of [11, 21]) m.oval([0, y, 6], [3.5, 3.5, 2.3], candy, at, 10)
}
