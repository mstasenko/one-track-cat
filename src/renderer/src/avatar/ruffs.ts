import { abs, cos, mix, PI, sin, tau, type Mesh } from './mesh'
import { materials, paint } from './finishes'
import { clothSway, knotFrame, neckFit, type NeckFit } from './fit'
import { neckBand, neckCord } from './charms'
import { palettes } from './palettes'
import { cushion, dye, lightOf } from './tailoring'
import { puff } from './wigs'
import type { ItemContext, ItemDrawers, Vec3, Vec4 } from './types'

// Circus neckwear: pleated ruffs, an oversized bow tie and a pom-pom collar. Neck coordinates come from neckFit
// (a = 0 at the throat; W(a, y, d) is d units out of the neck at height y).

const [, red, white, yellow, blue] = palettes.C1
const [, pink, green] = palettes.C2

/** Warm marquee bulbs, one bright crest every five lamps and six passes per 10 s loop. */
export function marquee(time: number, step: number): Vec4 {
  const k = (0.5 + 0.5 * cos(tau * (time * 0.6 - step / 5))) ** 2
  return [mix(0.48, 1, k), mix(0.11, 0.9, k), mix(0.02, 0.52, k), materials.glow]
}

interface Ink { mat: Vec4; flow: Vec4 }

/** One pleated ring of cloth round the neck: a cone that leaves the neck and slopes `droop` units down over `out`
 * units, with `pleats` folds that zig-zag up and down and in and out (8 units each way at the rim), so the ring has
 * depth instead of reading as a flat plate; a fixed grid keeps every fold. The ring flutters a little on the 10 s
 * clock, and clothSway sends a wave round the rim instead of turning it: the crest's phase follows the sway, so as a
 * sway row swells and settles the crest travels round and back. */
function pleatedRing(
  m: Mesh, c: ItemContext, fit: NeckFit, y: number, out: number, droop: number, pleats: number, ink: Ink, phase = 0
): (u: number, v: number) => Vec3 {
  const flutter = 2 * sin(tau * c.q.time * 0.3)
  const sway = clothSway(c.q)
  const cols = pleats * 6
  const at = (u: number, v: number): Vec3 => {
    const a = tau * u
    const fold = sin(pleats * a + phase)
    const base = y + 19 * cos(a)
    const wave = 1.1 * abs(sway) * sin(3 * a - 0.35 * sway)
    return fit.W(a, base + v * (droop + (14 + flutter) * fold + wave), 6 + v * (out + 8 * fold))
  }
  m.grid(cols, 4, (u, v) => m.point(at(u, v), [u * pleats * 8, v * 6], ink.mat, ink.flow), false, [cols, 4])
  return at
}

function dotRuff(c: ItemContext): void {
  const { m, q } = c
  const fit = neckFit(q, c.head, c.body)
  // Two rows deep: the outer row slopes about 30 degrees down, the inner one stands higher with its folds between.
  const dots = paint('silk', white, { second: red, kind: 'dots' })
  const pleats = 22
  const outer = pleatedRing(m, c, fit, 562, 50, 30, pleats, dots)
  pleatedRing(m, c, fit, 548, 34, 16, pleats, dots, PI / 2)
  neckCord(c, 3, dye(red, 'silk'), 13)
  // The first vertex after each fold boundary sits on the white tip, clear of the red dot.
  const bulb = (i: number): Vec3 => outer((i + 1 / 6) / pleats, 1)
  for (let i = -2; i <= 2; i++) m.oval(bulb(i), [7, 7, 7], marquee(q.time, i), undefined, 6)
  lightOf(c)?.((p) => p, bulb(0), 37, marquee(q.time, 0), 0.8)
}

function tieredRuff(c: ItemContext): void {
  const { m, q } = c
  const fit = neckFit(q, c.head, c.body)
  // A wide yellow tier under a narrower striped one, their folds out of step; a pom-pom at the throat.
  pleatedRing(m, c, fit, 566, 66, 34, 18, paint('silk', yellow, { second: yellow, kind: 'bars' }))
  pleatedRing(m, c, fit, 548, 44, 16, 18, paint('silk', blue, { second: white, kind: 'bars' }), 1.6)
  // The blue pleat reaches 58 units out at the throat. Keep it set into the back of the pom-pom.
  puff(m, (p) => p, fit.W(0, 590, 64), [18, 18, 18], 1, () => dye(red, 'fleece'), 16, 10)
}

/**
 * The giant bow sits 20 units below the throat knot, so an open mouth clears its knot. It is a clip-on with no neck
 * band: a cord hoop or the 25-unit scarf band stood out past the fur on both sides, and a ribbon just under the fur
 * broke through it as red dashes. Each wing droops 6 degrees and bends along its length to flap: both wing tips rise
 * and fall together, in mirror, while the knot stays still.
 * Do not turn the bow as one piece: a rigid turn about the knot reads as a propeller.
 */
function giantBowtie(c: ItemContext): void {
  const { m, q } = c
  const knot = knotFrame(c)
  // The bow drops with the chin (neckFit D), so a wide-open mouth does not cover the knot.
  const drop = 20 + neckFit(q, c.head, c.body).D
  const dots = paint('silk', yellow, { second: red, kind: 'dots' })
  const ribbon = dye(red, 'silk')
  // The flap closes twice in 10 s; its angle grows towards the wing end, so the wing bends rather than pivots.
  const flap = 4 * sin(tau * q.time * 0.2)
  for (const s of [-1, 1]) {
    const wing = (u: number, v: number): Vec3 => {
      const across = 2 * u - 1
      const half = mix(18, 84, v) * (1 - 0.35 * v ** 8)
      const x = s * 156 * v
      const y = across * half - 6 * v * v
      const a = s * (6 + flap * v) * PI / 180
      const puffed = 28 * Math.sqrt(1 - across * across) * sin(PI * (0.15 + 0.85 * v))
      return knot([x * cos(a) - y * sin(a), drop + x * sin(a) + y * cos(a), 22 + puffed])
    }
    m.grid(10, 8, (u, v) => m.point(wing(u, v), [v * 20, u * 12], dots.mat, dots.flow), s < 0, [10, 8])
    // The lights chase outwards from the knot, between the rows of red dots.
    for (let i = 0; i < 5; i++) m.oval(wing(0.7, 0.25 + 0.15 * i), [7, 7, 7], marquee(q.time, i), undefined, 6)
  }
  lightOf(c)?.(knot, [0, drop, 40], 52, marquee(q.time, 0), 0.43)
  cushion(m, knot, [0, drop, 40], [24, 27, 15], ribbon, 0.4, 6)
}

function pompomCollar(c: ItemContext): void {
  const { m, q } = c
  const { W, P } = neckFit(q, c.head, c.body)
  neckBand(c, 12, paint('silk', green, { second: white, kind: 'bars' }), 21, 24)
  // Seat the bulbs on the green between the white stripes.
  for (let i = -5; i <= 5; i++) {
    const a = tau * i / 24
    m.oval(W(a, 562 + 21 * cos(a), 31), [7, 7, 7], marquee(q.time, i), undefined, 6)
  }
  lightOf(c)?.((p) => p, W(0, 583, 31), 23, marquee(q.time, 0), 0.75)
  // A narrow silk ribbon runs from the band behind all three pom-poms.
  const ribbon = dye(green, 'silk')
  m.grid(2, 10, (u, v) => m.point(P(16 * u - 8, mix(583, 706, v), 20), [u * 4, v * 20], ribbon))
  const inks = [red, yellow, pink]
  for (let i = 0; i < 3; i += 1) {
    const y = mix(622, 706, i / 2)
    puff(m, (p) => p, P(0, y, 20), [21, 21, 21], 1, () => dye(inks[i] ?? red, 'fleece'), 16, 10)
  }
}

export const ruffItems = {
  'circus-dot-ruff': { draw: dotRuff },
  'circus-tiered-ruff': { draw: tieredRuff },
  'circus-giant-bowtie': { draw: giantBowtie },
  'circus-pompom-collar': { draw: pompomCollar }
} satisfies ItemDrawers
