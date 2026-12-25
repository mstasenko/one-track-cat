import { add, blend4, cos, mix, PI, rotate, sat, sin, smooth, sub, tau, type Mesh } from '../mesh'
import { palettes } from '../palettes'
import { dye, rounded } from '../tailoring'
import type { ItemContext, Transform3, Vec3 } from '../types'
import { hover } from './kit'

// revolve and unitOf are shared with the Soap Bubbles and the Goldfish Bag (candidates for kit.ts).

/** Output units per local unit of the companion frame, attached or roaming: tube radii are in output units. */
export const unitOf = (at: Transform3): number => Math.hypot(...sub(at([1, 0, 0]), at([0, 0, 0])))

/** A surface of revolution about local y on a fixed `sides` x `rows` grid, since a companion is a quarter of the head
 * wide and a grid reduced to export detail shows facets on rubber, film or plastic; `ring(v)` gives [radius, y]. */
export function revolve(
  m: Mesh, ring: (v: number) => readonly [number, number], emit: (p: Vec3, u: number, v: number) => void, sides: number, rows: number
): void {
  m.grid(sides, rows, (u, v) => {
    const [r, y] = ring(v)
    emit([r * cos(tau * u), y, r * sin(tau * u)], u, v)
  }, false, [sides, rows])
}

// The studio key (shaders.ts K): latex lets it through, so the skin facing away from it glows warmer.
const awayFromKey = ([x, y, z]: Vec3): number => sat(-(0.5 * x - 0.64 * y + 0.58 * z))

/** A red latex balloon on a twine string, weighted by a rusty nut. */
export function balloon(c: ItemContext): void {
  const { m, q } = c
  const { at } = hover(c, 1.3, 6)
  const unit = unitOf(at)
  // The string dangles and trails the head roll; its pull at the neck tips the balloon about its centre.
  const sway = 6 * sin(tau * q.time * 0.2) - 1.2 * q.roll
  const tip = rotate(0, 0, -0.012 * sway)
  const body: Transform3 = (p) => at(add([0, -20, 0], tip(p)))
  // An inverted egg: widest just above its centre, pinched in its last fifth to a 2.6-unit neck 32 units below it.
  const skin = (v: number): readonly [number, number] => {
    const lat = PI * mix(0.004, 1, v)
    const y = -cos(lat)
    return [mix(26 * sin(lat) * (1 - 0.22 * smooth(0, 1, y)), 2.6, smooth(0.8, 1, v)), y * (29 + 3 * y)]
  }
  const latex = dye(palettes.A6[3], 'enamel')
  const lit = dye('#ff7a4c', 'enamel')
  const thick = dye('#7a1c15', 'enamel')
  revolve(m, skin, (p, u, v) => {
    const lat = PI * v
    const n: Vec3 = [cos(tau * u) * sin(lat), -cos(lat), sin(tau * u) * sin(lat)]
    // The warm glow carries round the lower belly; the latex thickens and darkens only in the last quarter.
    const warm = sat(awayFromKey(n) + 0.3 * smooth(0.48, 0.75, v))
    m.point(body(p), [u * 8, v * 8], blend4(blend4(latex, lit, warm), thick, smooth(0.76, 1, v)))
  }, 32, 20)
  // Window reflections of the key and fill lights, curved patches just off the skin where it faces their half vectors;
  // their outer ring blends back into the latex, so a crisp centre keeps a soft edge.
  for (const [a0, v0, w, h, hex] of [[1.27, 0.36, 0.17, 0.07, '#fff6f0'], [2.4, 0.42, 0.05, 0.12, '#f0d2d6']] as const) {
    const reflection = dye(hex, 'enamel')
    m.grid(16, 3, (s, r) => {
      const [x, y] = rounded(tau * s, 0.5)
      const a = a0 + w * r * x
      const [radius, height] = skin(v0 + h * r * y)
      m.point(body([(radius + 0.3) * cos(a), height, (radius + 0.3) * sin(a)]), [s, r], blend4(reflection, latex, 0.62 * r ** 3))
    }, false, [16, 3])
  }
  // Neck, rolled lip and knot: thicker latex, dull rubber.
  const rubber = dye('#86231a', 'rubber')
  m.tube((t) => body([0, mix(31.6, 35.4, t), 0]), (t) => unit * mix(2.6, 2.1, t), rubber, 4, 8)
  m.tube((t) => body([2.3 * cos(tau * t), 36, 2.3 * sin(tau * t)]), unit * 1.3, rubber, 12, 6)
  m.oval([0.9, 35.6, 1.1], [3, 2.3, 2.7], rubber, body, 8)
  // Twine tied with two wraps round the neck, hanging taut under a rusty hex nut: the alley's balloon weight.
  const twine = dye('#a8916c', 'straw')
  for (const y of [33.1, 34.3]) m.tube((t) => body([2.8 * cos(tau * t), y + 0.4 * sin(tau * t), 2.8 * sin(tau * t)]), unit * 0.7, twine, 12, 3)
  const knot = add([0, -20, 0], tip([0, 37, 0]))
  const string = (t: number): Vec3 => [knot[0] + sway * t * t + 6 * sin(PI * t), knot[1] + 54 * t, knot[2]]
  m.tube((t) => at(string(t)), unit * 0.9, twine, 28, 10)
  const nut = rotate(0, PI / 2, 0.1 * sway)
  const hangs = add(string(1), [0, 2.8, 0])
  // The nut's section is a rounded rectangle about its bore, turned on six sides, its hole facing the camera.
  revolve(m, (v) => {
    const [x, y] = rounded(tau * v, 0.25)
    return [2.25 + 0.95 * x, 1.1 * y]
  }, (p, u, v) => { m.point(at(add(hangs, nut(p))), [u, v], dye('#866048', 'metal')) }, 6, 12)
}
