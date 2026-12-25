import { add, blend4, cos, PI, rotate, sin, tau } from '../mesh'
import { palettes } from '../palettes'
import { dye, polyFan } from '../tailoring'
import type { ItemContext, Vec2, Vec3, Vec4 } from '../types'
import { hover, plumage } from './kit'
import { bloom } from './wisp'

/** A twinkling star's outline: four long rays of `long`, four short diagonal ones, a pinched waist between them. */
function twinkle(long: number): Vec2[] {
  const pts: Vec2[] = []
  for (let k = 0; k < 16; k += 1) {
    const r = k % 2 ? 0.24 * long : k % 4 ? 0.4 * long : long
    pts.push([r * cos(k * PI / 8), r * sin(k * PI / 8)])
  }
  return pts
}

/** Seven stars on a ring, as on an enchanted night ceiling: each a white-hot point with long thin rays and a soft
 * rose bloom; one at a time swells, stepping round once per loop. */
export function starMotes(c: ItemContext): void {
  const { m } = c
  const { at, theta } = hover(c, 1.4, 3)
  const [, , rose, pale] = palettes.W5
  // The swell steps round the ring as before (star i is brightest in the i-th seventh of the loop), but rises and
  // falls smoothly, overlapping its neighbours by half a step; the others twinkle faintly, each in its own phase.
  const step = theta / tau * 7
  // The ring casts a faint pale starlight from its centre; one star always leads, so it stays even.
  c.light(at, [0, 0, 0], 46, dye(pale, 'glow'), 0.6)
  for (let i = 0; i < 7; i += 1) {
    const a = theta + i * tau / 7
    const o: Vec3 = [32 * cos(a), 6 * sin(2 * a), 32 * sin(a)]
    const d = ((step - i - 0.5) % 7 + 10.5) % 7 - 3.5
    // One step either side of the peak only: the cosine's next lobe would light the star across the ring as well.
    const k = Math.abs(d) < 1 ? cos(PI * d / 2) ** 2 : 0
    const shimmer = 0.5 + 0.5 * sin(9 * theta + 2.3 * i)
    const long = 9 + 5 * k + 0.8 * shimmer
    // The rays turn a little as they twinkle.
    const spin = rotate(0, 0, 0.12 * sin(2 * theta + 1.7 * i))
    const face = (p: Vec3): Vec3 => at(add(o, spin(p)))
    // The bloom sits behind the rays, so it haloes them without tinting them. Resting rays are dimmed (glow adds its
    // own lift where it faces the camera), more on the far side of the ring, which gives the ring its depth; the
    // leading star turns gold wherever it is.
    const near = 0.54 + 0.1 * sin(a)
    const dim = (v: Vec4): Vec4 => [v[0] * near, v[1] * near, v[2] * near, v[3]]
    const halo = 9 + 4 * k
    bloom(m, face, [0, 0, -0.5 - halo], [halo, halo, halo], blend4(dye(rose, 'beam'), dye('#ffd9a0', 'beam'), k), 8)
    const rays = blend4(dim(dye(pale, 'glow')), dye('#ffc16a', 'glow'), k)
    polyFan(m, ([x, y]) => face([x, y, 0]), twinkle(long), rays, 0, [0, 0])
    const core = 1.6 + 1.2 * k + 0.3 * shimmer
    plumage(m, face, [0, 0, 0.6], [core, core, 1], () => dye('#ffffff', 'glow'), 10, 5)
  }
}
