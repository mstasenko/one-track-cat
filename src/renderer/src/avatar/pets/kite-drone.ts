import { add, cos, max, mix, PI, rotate, sin, sqrt, tau } from '../mesh'
import { softGlow } from '../finishes'
import { floatingFrame } from '../fit'
import { palettes } from '../palettes'
import { dye, polyFan } from '../tailoring'
import type { ItemContext, Vec2, Vec3, Vec4 } from '../types'
import { glowOf, hover } from './kit'

/** A patched tarp delta kite turned drone, hanging nose up and facing the camera as a kite faces its flyer: neon tubes
 * in the leading edges, a keel, a pusher propeller under the tail, wingtip nav lights and a tail of bows. It rocks and
 * banks with the anchor's turn (theta, one turn per 10 s) as it loops. Local x away from the cat, y down, z to the
 * camera. */
export function kiteDrone(c: ItemContext): void {
  const { m } = c
  const bank = floatingFrame(c.q, c.body).theta
  const { at, theta } = hover(c, 1.4, 6, rotate(0.2 * sin(bank), 0.3, 0.2 * sin(2 * bank)))
  const [, rain, teal, mint, lamp] = palettes.N6
  const k = 0.5 + 0.5 * cos(2 * theta)
  // Each half of the sail runs from the spine (u 0) to the leading edge (u 1) and from the nose (v 0) to the trailing
  // edge, which curves in between the tail and the tip; the wind bows the cloth back between the spars.
  const sail = (s: number, u: number, v: number, lift = 0): Vec3 => {
    const w = v * (1 - 0.08 * sin(PI * u))
    return [s * 36 * u * w, -30 + w * mix(48, 36, u), -6 * sin(PI * u) * sqrt(w) + lift]
  }
  const panel = (s: number, u0: number, u1: number, v0: number, v1: number, mat: Vec4, lift = 0): void => {
    m.grid(6, 10, (u, v) => m.point(at(sail(s, mix(u0, u1, u), mix(v0, v1, v), lift)), [u * 6, v * 10], mat), s > 0, [6, 10])
  }
  for (const s of [-1, 1]) {
    // Two tarp panels a side, the inner one paler, joined on a stitched seam; the trailing edge is hemmed.
    panel(s, 0, 0.55, 0, 1, dye('#2f8a90', 'canvas'))
    panel(s, 0.55, 1, 0, 1, dye(teal, 'canvas'))
    m.tube((t) => at(sail(s, 0.55, t, 0.4)), 0.7, dye(rain, 'canvas'), 8, 3)
    m.tube((t) => at(sail(s, t, 1, 0.3)), 1, dye(rain, 'canvas'), 10, 3)
    // The neon leading edges pulse twice a loop. They cast no light on the cat (ItemContext.light): thin tubes this far
    // from the head moved its near side by 2 levels at most, too little for a lit item's cost.
    m.tube((t) => at(sail(s, 1, t, 1.5)), 2, glowOf(mint, 0.45 + 0.55 * k), 10, 6)
    // Nav lights at the tips flash once a second, the two sides half a second apart, each with a soft halo.
    const flash = max(0, cos(10 * theta + (s > 0 ? PI : 0))) ** 6
    const tip = add(sail(s, 1, 1, 2), [s * 1.5, 0, 0])
    const nav = s > 0 ? '#ff4a3d' : '#3df27a'
    m.oval(tip, [2.4, 2.4, 2.4], glowOf(nav, 0.25 + 0.75 * flash), at, 4)
    m.oval(tip, [2 + 7 * flash, 2 + 7 * flash, 2 + 7 * flash], dye(nav, 'beam'), at, 8, softGlow)
  }
  // A faded orange patch stitched over a tear in the near inner panel.
  panel(-1, 0.13, 0.47, 0.39, 0.68, dye('#ffa358', 'canvas'), 0.5)
  // Spine, nose cap and keel with its brass towing ring.
  const graphite = dye('#2a2d36', 'brushed')
  m.tube((t) => at([0, mix(-30, 24, t), 1]), 1.5, graphite, 3, 4)
  m.oval([0, -30, 1], [3, 4, 2.2], dye(rain, 'enamel'), at, 5)
  polyFan(m, ([y, z]) => at([0, y, z]), [[-8, 1], [12, 1], [6, 13]], dye(rain, 'canvas'), 0, [4, 5])
  m.tube((t) => at([0, 6 + 1.8 * cos(tau * t), 13 + 1.8 * sin(tau * t)]), 0.7, dye('#dc9939', 'metal'), 8, 3)
  // The pusher motor under the tail: a graphite pod, a lit hub and two blades spinning five turns a second over
  // their pale blur.
  m.tube((t) => at([0, 24, mix(-4, 6, t)]), 3.6, graphite, 2, 8)
  m.oval([0, 24, 6], [3.6, 3.6, 1.6], graphite, at, 5)
  m.oval([0, 24, 7.6], [1.4, 1.4, 0.8], glowOf(lamp, 0.5 + 0.5 * k), at, 4)
  m.oval([0, 24, 0], [10, 10, 7], dye('#7f9aa2', 'beam'), at, 12, softGlow)
  const spin = 50 * theta
  for (const b of [0, PI]) {
    const blade: Vec2[] = [[1.5, -1.2], [9, -2.2], [10, 0], [9, 1.2], [1.5, 1.2]]
    polyFan(m, ([x, y]) => at([x * cos(spin + b) - y * sin(spin + b), 24 + x * sin(spin + b) + y * cos(spin + b), 7.4]), blade,
      dye('#1c1f26', 'enamel'), 0, [6, 0])
  }
  // A tail of three yellow bows on a cord, rippling down as the kite rocks.
  const cord = (t: number): Vec3 => [5 * t * sin(4 * theta - 5 * t) + 3 * t * sin(theta), 24 + 50 * t, -4 * t]
  m.tube((t) => at(cord(t)), 1.6, dye('#ffe6a4', 'canvas'), 24, 4)
  for (const t of [0.32, 0.62, 0.92]) {
    const [x, y, z] = cord(t)
    for (const s of [-1, 1]) polyFan(m, ([a, b]) => at([x + s * a, y + b, z + 0.5]), [[0, 0], [7, -3.5], [7, 3.5]], dye('#ffd23a', 'canvas'), 0, [4, 0])
  }
}
