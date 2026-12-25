import { add, cos, mix, norm, PI, rotate, sin, smooth, sub, tau, type Mesh } from '../mesh'
import { materials } from '../finishes'
import { dye } from '../tailoring'
import type { ItemContext, Transform3, Vec3, Vec4 } from '../types'
import { unitOf } from './balloon'
import { hover } from './kit'

/** Thin-film colour of a soap film `h` band periods thick, `dark` where it has drained to a clear black film: a cosine
 * rainbow, paled as soap colours are. */
function film(h: number, dark: number): Vec4 {
  const ink = (phase: number): number => dark * mix(0.5 + 0.5 * cos(tau * (h - phase)), 1, 0.12)
  return [ink(0), ink(0.33), ink(0.67), materials.glass]
}

// Soap film is glass with a custom alpha in D.w and the projected normal as its lens coordinate (shaders.ts id 5):
// the centre stays clear, the rim and the studio window streak show.
const filmAlpha: Vec4 = [0, 0, 0, 0.03]

/** A bubble of radii `r` at `o` on `sides` x sides / 2: its film drains downwards, so the bands run round it, drift
 * down with `swirl` (single-valued at the poles) and leave the top clear. The lens coordinate runs to 1.1 at the rim,
 * which widens the coloured rim enough to stay whole on a small bubble at product size. */
function bubble(m: Mesh, at: Transform3, o: Vec3, r: Vec3, swirl: number, sides: number): void {
  m.grid(sides, sides / 2, (u, v) => {
    const a = tau * u
    const d: Vec3 = [sin(PI * v) * cos(a), -cos(PI * v), sin(PI * v) * sin(a)]
    const n = norm(sub(at(add(o, d)), at(o)))
    const h = 1.2 * v + 0.18 * sin(PI * v) * sin(3 * a + 5 * v + swirl)
    m.point(at(add(o, [r[0] * d[0], r[1] * d[1], r[2] * d[2]])), [1.1 * n[0], 1.1 * n[1]], film(h, smooth(0.04, 0.3, v)), filmAlpha)
  }, false, [sides, sides / 2])
}

/** A faded toy bubble wand at `o`: a plastic ring holding a film, on a handle mended with a wrap of cloth tape. */
function wand(m: Mesh, at: Transform3, o: Vec3, theta: number): void {
  const unit = unitOf(at)
  // It wavers a little about its ring, twice a loop, as if held up to the air.
  const tilt = rotate(0.35 + 0.12 * sin(2 * theta), 0.6 + 0.06 * cos(2 * theta), 0.2)
  const xf: Transform3 = (p) => at(add(o, tilt(p)))
  const plastic = dye('#e7b431', 'enamel')
  m.tube((t) => xf([7 * cos(tau * t), 0, 7 * sin(tau * t)]), unit * 1.3, plastic, 48, 6)
  m.tube((t) => xf([7.6 + 6 * t, 16 * t, 0]), (t) => unit * mix(1.7, 1.5, t), plastic, 6, 6)
  m.oval([13.6, 16, 0], [1.5, 1.5, 1.5], plastic, xf, 6)
  m.tube((t) => xf([mix(9.8, 12.2, t), mix(5.5, 11, t), 0]), unit * 1.95, dye('#9aa0a8', 'canvas'), 3, 6)
  m.grid(20, 3, (u, v) => {
    const a = tau * u
    const h = 0.6 + 0.8 * v + 0.15 * v * sin(2 * a + 2 * theta)
    m.point(xf([6.8 * v * cos(a), 0, 6.8 * v * sin(a)]), [0.9 * v * cos(a), 0.9 * v * sin(a)], film(h, 1.25), [0, 0, 0, 0.14])
  }, false, [20, 3])
}

/** Soap bubbles blown from a toy wand, rising and popping. */
export function soapBubbles(c: ItemContext): void {
  const { m } = c
  const { at, theta } = hover(c, 1.3, 0)
  wand(m, at, [0, 42, 0], theta)
  // Five bubbles rise and wrap round, each a fifth of the loop apart: each swells out of the wand's film, drifts out,
  // wobbles and pops at the top, so the wrap is never seen.
  for (let i = 0; i < 5; i += 1) {
    const k = (theta / tau + i / 5) % 1
    const r = 7 + 4 * sin(i * 1.7)
    const size = r * smooth(0, 0.12, k) * (1 - smooth(0.975, 1, k))
    const out = smooth(0, 0.3, k)
    const wobble = 1 + 0.05 * sin(tau * 3 * k + i)
    const o: Vec3 = [16 * sin(tau * k * 2 + i) * out, 40 - 80 * k, 8 * cos(i) * out]
    bubble(m, at, o, [size * wobble, size / wobble, size * wobble], 2 * theta + i, r > 8 ? 24 : 16)
  }
}
