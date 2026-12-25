import { blend4, cos, PI, sin, smooth, tau } from '../mesh'
import { softGlow } from '../finishes'
import { floatingFrame } from '../fit'
import { dye, effectiveSegs } from '../tailoring'
import type { ItemContext, Vec3 } from '../types'

const gold = dye('#e8ae38', 7)
const seam = dye('#a86b22', 27)
const honey = dye('#c99440', 7)
const silver = dye('#e4e9ec', 7)
const aureate = dye('#ffd36b', 'beam')

function wingPoint(s: number, t: number, v: number, phi: number, theta: number): Vec3 {
  const len = 47 * t
  const b = (2 * v - 1) * 8.5 * Math.pow(sin(PI * t), 0.72)
  return [
    s * (18 + len * cos(phi) + b * sin(phi)),
    -4 - len * sin(phi) + b * cos(phi) - 5 * sin(PI * t),
    -7 * t + 2.5 * sin(PI * v) * sin(PI * t) + 2 * sin(40 * theta - 3 * t) * t * t
  ]
}

/** Chased winged gold orb with articulated sails driven by absolute sample time, in a warm golden aura. */
export function wingedOrb(c: ItemContext): void {
  const { m } = c
  const { xf, theta } = floatingFrame(c.q, c.body)
  const phi = 0.37 + 0.49 * sin(40 * theta)
  // A half turn about y puts the oval's seam, whose two edges shade differently, at the back of the polished metal.
  m.oval([0, 0, 0], [21, 21, 21], gold, ([x, y, z]) => xf([-x, y, -z]), 32)
  // A soft golden aura swells twice a loop behind the metal; the deep shell fades out well before its outline. Its
  // light swells with it.
  const aura = 31 + 4 * sin(2 * theta)
  m.oval([0, 0, -16], [aura, aura, 19], aureate, xf, 28, softGlow)
  c.light(xf, [0, 0, 0], 30, aureate, 1.4 + 0.4 * sin(2 * theta))
  for (const beta of [-0.63, 0.63]) {
    m.tube((u) => {
      const a = u * tau
      return xf([21.3 * cos(a), 21.3 * sin(a) * cos(beta), 21.3 * sin(a) * sin(beta)])
    // Two units of radius keep the engraved bands continuous at worn size.
    }, 2, seam, effectiveSegs(m, 48, 24), 6)
  }
  for (const s of [-1, 1]) {
    m.oval([s * 18, -4, 0], [4, 5, 5], seam, xf, 8)
    // Two silver panels share one gold rib and gold borders, painted into the sail: tubes that thin break into dots
    // at worn size. A fixed count across keeps the peaks and valleys at every detail.
    m.grid(24, 8, (t, v) => {
      const k = smooth(0, 0.42, t) * sin(tau * v) ** 2
      m.point(xf(wingPoint(s, t, v, phi, theta)), [t, v], blend4(honey, silver, k))
    }, s < 0, [3, 8])
  }
}
