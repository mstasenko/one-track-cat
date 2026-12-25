import { add, cos, exp, max, PI, rotate, scale, sin, tau } from '../mesh'
import { softGlow } from '../finishes'
import { dye, polyFan } from '../tailoring'
import type { ItemContext, Transform3, Vec3 } from '../types'
import { glowOf, hover, wing } from './kit'

/** Brightness of short flashes starting at `starts` (seconds) and repeating every `period` (a divisor of the 10 s
 * loop): each rises within `rise` seconds and fades in about four times that. */
export function flash(t: number, period: number, starts: readonly number[], rise = 0.1): number {
  let k = 0
  for (const s of starts) {
    const d = ((t - s) % period + period) % period / rise
    k = max(k, d * exp(1 - d))
  }
  return k
}

// Each firefly signals in its own rhythm: one flash every 2 s, a double flash every 2.5 s, a triple every 10/3 s.
const signals: readonly (readonly [number, readonly number[]])[] = [[2, [0.3]], [2.5, [1.1, 1.45]], [10 / 3, [2, 2.3, 2.6]]]

/** Three real fireflies on one slow orbit: a dark beetle with a rosy, spotted shield over the head, open wing cases
 * with pale rims, fluttering hind wings, and a lantern under the tip of the abdomen that flashes in its own rhythm. */
export function fireflyTrio(c: ItemContext): void {
  const { m } = c
  const { at, theta } = hover(c, 1.2, 3, rotate(PI / 3, 0, 0))
  const shell = dye('#221c18', 'enamel')
  const lantern = '#d6f56a'
  // Heads along the orbit (x forward, y down in each fly's frame).
  let blinks = 0
  for (const [i, [period, starts]] of signals.entries()) {
    const a = theta + i * tau / 3
    const heading = rotate(-a - PI / 2, 0, 0)
    const fly: Transform3 = (p) => at(add([30 * cos(a), 10 * sin(2 * a + i), 30 * sin(a)], heading(scale(p, 1.5))))
    // Between flashes the lantern keeps a faint glow, as a real one does.
    const blink = flash(10 * theta / tau, period, starts, 0.12)
    const k = 0.25 + 0.75 * blink
    blinks += blink
    // The abdomen hangs a little in flight; its last segments, underneath at the tip, are the lantern. The soft-glow
    // halo grows with the flash and shrinks into the lantern between flashes, so the vertex count stays the same.
    m.oval([-2, 0.3, 0], [4.4, 1.7, 2], shell, fly, 10)
    const tip: Vec3 = [-5, 1.35, 0]
    m.oval(tip, [2.6, 1.7, 1.9], glowOf(lantern, k), fly, 14)
    m.oval(tip, [2 + 9 * k, 2 + 9 * k, 2 + 9 * k], dye(lantern, 'beam'), fly, 15, softGlow)
    // The shield of the thorax hides the head from above; eyes and antennae show in front.
    m.oval([3.6, -0.6, 0], [2.4, 0.8, 2.5], dye('#e8a07e', 'enamel'), fly, 10)
    m.oval([3.5, -1.3, 0], [1.1, 0.3, 0.8], shell, fly, 6)
    m.oval([5.3, 0.4, 0], [1.1, 0.9, 1.3], shell, fly, 6)
    const beat = 0.5 + 0.6 * sin(40 * theta + 2 * i)
    for (const s of [-1, 1]) {
      // In flight the wing cases stand open in a V; the thin hind wings flutter out from under them in the soft glow,
      // which fades out edge-on.
      const open = rotate(0.25 * s, -0.7 * s, 0)
      const lifted: Transform3 = (p) => fly(add([2.2, -0.55, s * 0.35], open(add(p, [-9, 0, 0]))))
      m.oval([5, 0, s * 1.5], [5, 0.5, 1.6], shell, lifted, 8)
      m.oval([4.6, 0.15, s * 1.75], [5, 0.3, 1.6], dye('#d9c27a', 'enamel'), lifted, 8)
      m.tube((u) => fly([5.3 + 5.5 * u, 0.05 - 3.45 * u, s * (0.6 + 2 * u)]), (u) => 1.35 - 0.65 * u, shell, 2, 3)
      const hind: Transform3 = ([x, y]) => fly([2.2 - 0.4 * x + y, -0.8 - x * sin(beat), s * (0.85 + x * cos(beat))])
      polyFan(m, hind, wing(11, 3), dye('#dde6ee', 'beam'), 0, [5.5, 0], softGlow)
    }
  }
  // The swarm casts one warm-green light from its centre, brightening with every blink.
  c.light(at, [0, 0, 0], 40, glowOf(lantern, 1), 0.3 + 1.2 * blinks)
}
