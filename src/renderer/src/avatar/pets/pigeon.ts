import { add, blend4, cos, cross, mix, norm, PI, profile, rotate, scale, sin, smooth, sub, tau } from '../mesh'
import { dye } from '../tailoring'
import type { ItemContext, Vec3, Vec4 } from '../types'
import { hover, tract } from './kit'

// Body sections from the tail base (t 0) to the forehead (t 1): x, centre y, radius up, radius down, half width.
const sections = [
  [0, 19, -3, 3.4, 3.4, 4.4], [0.15, 13, -2.6, 7, 7.6, 8.4], [0.4, 2, 0, 11, 12.6, 12], [0.58, -7, 0.2, 10.3, 13.2, 11.5],
  [0.68, -12, -1.25, 9.3, 12.5, 10], [0.76, -15, -5.2, 8, 9.2, 8.5], [0.87, -18.5, -11, 6.8, 6, 6.4], [0.95, -23, -13.4, 6, 5.2, 5.7],
  [0.985, -26, -13.6, 4, 3.4, 3.6], [1, -27, -13.6, 1.6, 1.6, 1.6]
] as const

/** A feral city pigeon carrying a message: slate head, a neck flashing green and purple, pale blue-grey wings with two
 * black bars raised in a V, a fanned tail with a black end band, an orange eye, a dark bill with its white cere, and a
 * brass capsule on one leg. It is turned three-quarters towards the camera; theta turns once per 10 s, y down. */
export function pigeon(c: ItemContext): void {
  const { m } = c
  const { at, theta } = hover(c, 1.3, 5, rotate(0.58, 0.3, 0))
  const plume = (hex: string): Vec4 => dye(hex, 'velvet')
  const quill = (hex: string): Vec4 => dye(hex, 'feather')
  // The neck's sheen shifts with the bob, as iridescence turns with the light.
  const shimmer = 1.2 * sin(2 * theta)
  const coat = (t: number, up: number, near: number): Vec4 => {
    const neck = blend4(plume('#4a9070'), plume('#8e4f8e'), 0.5 + 0.5 * sin(3 * up + 6 * t + near + shimmer + PI))
    let k = blend4(plume('#8a929d'), plume('#a5adb7'), smooth(-0.2, 0.5, up))
    k = blend4(k, plume('#c3c8ce'), smooth(0.25, 0.1, t) * smooth(0.2, 0.6, up))
    k = blend4(k, plume('#8f8693'), smooth(0.45, 0.62, t) * smooth(0.2, -0.5, up))
    k = blend4(k, neck, smooth(0.62, 0.72, t))
    return blend4(k, plume('#5d6571'), smooth(0.84, 0.9, t))
  }
  // One smooth loft from the tail base to the forehead, its seam on the far side; rows gather towards the head.
  m.grid(24, 22, (u, v) => {
    const t = v * (1.42 - 0.42 * v)
    const [x = 0, y = 0, up = 1, down = 1, half = 1] = profile(sections, t)
    const a = tau * u - PI / 2
    const r = cos(a) > 0 ? up : down
    m.point(at([x, y - r * cos(a), half * sin(a)]), [9 * u, 7 * t], coat(t, cos(a), sin(a)))
  }, false, [24, 22])
  // Face: each eye one ring mesh laid on the head (its outer edge sunk into the skull): the pale eye-ring, the orange
  // iris, the domed pupil; fixed counts keep it round at every detail. A catch-light on the near eye; the slim dark
  // bill and the white cere at its base.
  const rim = dye('#d2cbc0', 'enamel')
  const iris = dye('#ed892f', 'enamel')
  const pupil = dye('#17131a', 'enamel')
  // [radius, height over the head, ink] from the outer edge in to the centre.
  const rings = [
    [1.06, -0.55, rim], [0.96, 0.18, rim], [0.81, 0.28, rim], [0.76, 0.31, iris],
    [0.49, 0.52, iris], [0.44, 0.56, pupil], [0.23, 0.69, pupil], [0, 0.74, pupil]
  ] as const
  for (const s of [-1, 1]) {
    // A point dx, dy (eye units) off the eye centre, h over the head's surface there.
    const eye = (dx: number, dy: number, h: number): Vec3 => {
      const [x = 0, cy = 0, up = 1, down = 1, half = 1] = profile(sections, 0.938 - 0.037 * dx)
      const y = -14.65 + 2.55 * dy
      const f = (y - cy) / (y < cy ? up : down)
      return [x, y, s * (half * Math.sqrt(Math.max(0, 1 - f * f)) + h)]
    }
    m.grid(12, 7, (u, v, _i, j) => {
      const [r, h, mat] = rings[j] ?? rings[7]
      m.point(at(eye(r * cos(tau * u), r * sin(tau * u), h)), [u, v], mat)
    }, false, [12, 7])
    if (s > 0) m.oval(eye(-0.16, -0.18, 0.72), [0.48, 0.48, 0.25], dye('#fff9ea', 'enamel'), at, 3)
  }
  m.grid(10, 3, (u, v) => {
    const r = mix(1.5, 0.25, v)
    m.point(at([mix(-26.5, -33.5, v), -13.6 + 0.8 * v * v + 0.7 * r * cos(tau * u), r * sin(tau * u)]), [u, v], dye('#34302f', 'rubber'))
  }, false, [10, 3])
  m.oval([-27.6, -14.9, 0], [1.9, 1.1, 1.4], dye('#e6e2d8', 'matte'), at, 5)
  // The wings beat four times a loop between a raised V and nearly upright. Each runs from its shoulder along the span
  // (swept back a little) with the chord along +x, its inner part sunk into the back; h lifts off its upper side.
  const beat = 0.5 + 0.5 * sin(4 * theta)
  const lift = 0.6 + beat
  for (const s of [-1, 1]) {
    const wingAt = (span: number, chord: number, h: number): Vec3 => at([
      -5 + chord + 0.22 * span,
      -9 - 2 * beat + 4.8 * (1 - smooth(0, 8, span)) - span * sin(lift) - h * cos(lift),
      s * (6 + span * cos(lift) - h * sin(lift))
    ])
    // Secondaries along the arm with grey tips; primaries fanning from the hand, their fingers spreading as it rises.
    const tracts = (x: number, y: number, h: number): Vec3 => wingAt(x, y, h)
    tract(m, tracts, 8, (k) => [mix(2, 15, k), 5, 11, -PI / 2 + 0.1 * k, 1.5, 0], [quill('#7f8792'), quill('#565b63'), quill('#8a929c')], 3)
    const spread = 0.9 + 0.35 * beat
    tract(m, tracts, 9, (k) => [mix(16, 19, k), mix(5, 2, k), mix(15, 21, k), -spread * (1 - k), 1.6, 0.2 - 0.02 * k],
      [quill('#5d636d'), quill('#24262b'), quill('#6e7580')], 3)
    // Lesser coverts: a smooth pale panel over the leading edge, rounded over its front; greater coverts in a row
    // behind it; the two black bars, over the covert tips and across the secondaries; the pale underwing below.
    m.grid(10, 3, (u, k) => {
      const span = 21 * u
      const h = 0.84 + 0.5 * sin(PI * mix(0.15, 1, k)) * (1 - u)
      m.point(wingAt(span, mix(-1 + 0.12 * span, 5.5 - 0.09 * span, k), h), [4 * u, 2 * k], plume('#abb3bd'))
    }, false, [10, 3])
    tract(m, tracts, 9, (k) => [mix(1, 16, k), 3.4, 6.2, -PI / 2 + 0.08 * k, 1.5, 0.45], [quill('#a3abb5'), quill('#7d848e'), quill('#a8b0ba')], 3)
    // Each bar rises along the span with the feather layers under it (tract lifts each quill 0.03 over the last).
    for (const [start, height, rise] of [[6.2, 0.61, 0.24], [10.5, 0.16, 0.21]] as const) {
      m.grid(8, 1, (u, k) => {
        const chord = start - 0.68 * u + 0.38 * sin(PI * u) + k * mix(1.65, 2.15, u)
        m.point(wingAt(2 + 13 * u, chord, height + rise * u), [3 * u, k], plume('#26272b'))
      }, false, [8, 1])
    }
    tract(m, (x, y, h) => wingAt(x, y, -0.4 - h), 10, (k) => [mix(0, 19, k), -1 + 0.12 * mix(0, 19, k), 10 - 5 * k, -PI / 2 + 0.1 * k, 1.6, 0],
      [quill('#d9dde1'), quill('#b9bfc6'), quill('#d3d7dc')], 2)
  }
  // A fanned tail tilted towards the camera, grey, its end band black: feathers fanned over +-0.5 rad from roots at
  // y = -6 a, the band an arc over their outer part.
  const tilt = 0.6
  const tail = (x: number, y: number, h: number): Vec3 =>
    at([18 + x * cos(0.25), -2.5 + x * sin(0.25) + y * sin(tilt) - h * cos(tilt), y * cos(tilt) + h * sin(tilt)])
  tract(m, tail, 10, (k) => [0, mix(-3, 3, k), 18 + 2 * sin(PI * k), mix(0.5, -0.5, k), 2.2, 0], [quill('#8d95a0'), quill('#2c2d31'), quill('#98a0aa')], 4)
  m.grid(12, 1, (u, k) => {
    const a = mix(0.56, -0.56, u)
    const r = mix(15, 18 + 1.6 * sin(PI * u), k)
    m.point(tail(r * cos(a), -6 * a - r * sin(a), 0.6), [2 + u, 0.6 * k], quill('#303136'))
  }, false, [12, 1])
  // A rod from a to b in design units (so it keeps its size in the roaming sprite), radius r(t), drawn through `at`.
  const rod = (a: Vec3, b: Vec3, r: (t: number) => number, mat: Vec4, sides = 8, rows = 3): void => {
    const d = sub(b, a)
    const n1 = norm(cross(d, [0, 0, 1]))
    const n2 = norm(cross(d, n1))
    m.grid(sides, rows, (u, t) => {
      const k = r(t)
      m.point(at(add(add(a, scale(d, t)), add(scale(n1, k * cos(tau * u)), scale(n2, k * sin(tau * u))))), [u, t], mat)
    }, false, [sides, rows])
  }
  // Tucked coral feet, and along the near shin a brass capsule, closed at its far end, strapped to the leg by two
  // leather bands, with the rolled note standing out of its mouth.
  const coral = dye('#c65a4c', 'rubber')
  for (const s of [-1, 1]) {
    rod([3, 11, s * 3], [9, 14.5, s * 3], () => 0.9, coral, 5, 1)
    m.oval([9.6, 14.8, s * 3], [1.6, 1, 1.3], coral, at, 4)
  }
  const a: Vec3 = [3, 12.1, 5.45]
  const b: Vec3 = [11.4, 17, 5.45]
  const onCase = (t: number): Vec3 => add(a, scale(sub(b, a), t))
  const leather = dye('#593823', 'leather')
  rod(a, b, (t) => t === 1 ? 0 : t === 0 ? 1.18 : 1.8, dye('#c8963e', 'metal'), 10, 6)
  for (const t of [0.29, 0.65]) {
    rod(onCase(t - 0.075), onCase(t + 0.075), (v) => v === 0 || v === 1 ? 1.68 : 2, leather, 10, 3)
    // The band's tongue runs in to the shin axis.
    const p = onCase(t)
    rod(p, add(p, [0, -1.1, -2.45]), () => 0.78, leather, 6, 1)
  }
  rod(onCase(-0.33), onCase(0.08), (t) => t === 0 ? 0 : 1.2, dye('#f4e8cb', 'paper'), 6, 3)
}
