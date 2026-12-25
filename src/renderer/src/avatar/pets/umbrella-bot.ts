import { abs, add, cos, max, min, mix, PI, rotate, scale, sin, sub, tau } from '../mesh'
import { softGlow } from '../finishes'
import { palettes } from '../palettes'
import { dye } from '../tailoring'
import type { ItemContext, Transform3, Vec3 } from '../types'
import { glowOf, hover } from './kit'

/** A clear vinyl umbrella held open by a small runner bot: eight ribs seen through the vinyl, a scalloped edge piped
 * in neon with LED tips chasing round it, raindrops beading on top and dripping off, a tie strap and a wooden hook.
 * The canopy turns slowly, once a loop. Local x away from the cat, y down, z to the camera. */
export function umbrellaBot(c: ItemContext): void {
  const { m } = c
  const { at, theta } = hover(c, 1.3, 5)
  const [, rain, teal, mint, lamp] = palettes.N6
  const turn: Transform3 = (p) => at(rotate(theta, 0, 0)(p))
  // The canopy at angle a and v (0 top, 1 edge): each gore bows out a little between the ribs, whose tips pull the
  // edge down, so it scallops.
  const canopy = (a: number, v: number, inset = 0): Vec3 => {
    const gore = abs(sin(4 * a))
    const r = 34 * v * (1 - 0.06 * gore * v * v) + 1.2 * gore * sin(PI * v) - inset
    return [r * cos(a), -20 + 16 * v * v - 2.4 * gore * v * v * v + inset, r * sin(a)]
  }
  m.grid(48, 6, (u, v) => m.point(turn(canopy(tau * u, v)), [0, 0.55 * v ** 3], dye('#69c6d1', 'glass'), [0, 0, 0, 0.3]), true, [48, 6])
  const graphite = dye('#2a2d36', 'brushed')
  const steel = dye('#b8bcc2', 'brushed')
  // One piping tube per gore, so both its ends sit on rib tips at every detail.
  const piping = glowOf(mint, 0.55 + 0.45 * (0.5 + 0.5 * cos(4 * theta)))
  for (let i = 0; i < 8; i += 1) {
    const a = i * tau / 8
    m.tube((t) => turn(canopy(a, t, 0.8)), 0.9, graphite, 6, 3)
    m.tube((t) => turn(canopy(a + t * tau / 8, 1, -0.6)), 1.5, piping, 8, 4)
    // A stretcher from the runner's collar to each rib.
    const rib = canopy(a, 0.45, 0.8)
    m.tube((t) => turn(add([0, -5, 0], scale(sub(rib, [0, -5, 0]), t))), 0.6, graphite, 2, 3)
    const chase = max(0, cos(2 * theta - a)) ** 4
    m.oval(canopy(a, 1, -0.4), [1.8, 1.8, 1.8], glowOf(lamp, 0.3 + 0.7 * chase), turn, 4)
  }
  // Raindrops bead on top; two run off the tips in turn, each falling once a loop.
  for (const [a, v] of [[0.4, 0.5], [1.3, 0.75], [2.2, 0.35], [3.1, 0.8], [3.9, 0.6], [4.8, 0.45], [5.6, 0.85]] as const) {
    m.oval(canopy(a, v, -1), [1.3, 1, 1.3], dye('#e4f6fa', 'prism'), turn, 3)
  }
  for (const [i, a] of [[0, 1 * tau / 8], [0.5, 5 * tau / 8]] as const) {
    // Each drop swells as it leaves the tip and shrinks away before it starts again, so the restart does not jump.
    const age = (theta / tau + i) % 1
    const fall = age ** 2
    const size = min(1, 10 * age, 10 * (1 - age))
    m.oval(add(canopy(a, 1, -0.6), [0, 3 + 30 * fall, 0]), scale([1.4, 2 + 1.2 * fall, 1.4], size), dye('#e4f6fa', 'prism'), turn, 5)
  }
  // The tie strap hangs from one rib and swings as the canopy turns.
  const hang = canopy(2, 0.86, 1)
  const strap = dye(rain, 'canvas')
  m.grid(1, 4, (u, v) => {
    m.point(turn(add(hang, [2.2 * (u - 0.5), 9 * v, 1.2 * sin(PI * v) + 1.5 * v * sin(2 * theta)])), [u, v], strap)
  }, false, [1, 4])
  // Shaft with its top ferrule, and a wooden hook.
  m.tube((t) => at([0, mix(-20, 26, t), 0]), 2, steel, 3, 6)
  m.tube((t) => at([0, mix(-20, -29, t), 0]), (t) => mix(2.4, 0.8, t), graphite, 3, 6)
  m.tube((t) => at([6 - 6 * cos(PI * t), 26 + 7 * sin(PI * t), 0]), 2.7, dye('#8a5a36', 'wood'), 28, 6)
  m.oval([12, 26, 0], [2.7, 2.7, 2.7], dye('#8a5a36', 'wood'), at, 8)
  // The runner is the bot: a teal enamel pod with a round screen face whose lamp-yellow eye blinks once a loop.
  m.oval([0, 2, 0], [7, 8, 7], dye(teal, 'enamel'), at, 10)
  m.oval([0, 2, 5.5], [4.6, 4.6, 2], dye('#0c1418', 'enamel'), at, 8)
  const blink = 1 - 0.85 * max(0, cos(theta - 2)) ** 60
  m.oval([0, 2, 7.4], [2, 2 * blink, 0.8], glowOf(lamp, 1), at, 6)
  // The eye's lamp light reaches the cat, and goes out with each blink; the radius holds the whole umbrella.
  c.light(at, [0, 6, 6.6], 42, glowOf(lamp, 1), 0.8 * blink)
  m.oval([0, 2, 6.8], [6, 6, 6], dye(lamp, 'beam'), at, 8, softGlow)
}
