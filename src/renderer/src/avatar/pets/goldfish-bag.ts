import { abs, add, blend4, cos, mix, norm, PI, profile, rotate, sin, smooth, sub, tau, type Mesh } from '../mesh'
import { dye } from '../tailoring'
import type { ItemContext, Transform3, Vec3, Vec4 } from '../types'
import { revolve, unitOf } from './balloon'
import { hover } from './kit'

// A fairground goldfish bag. The opaque pass draws the fish and the rubber band; the glass pass draws, back to front
// as far as one pass allows, the fins, air bubbles, the water-filled bag with its meniscus and the ruffle above the band.

// The bag from the gathered neck (v 0) to the bottom (v 1): [v, radius, y]. Water fills it below waterTop.
const bagKeys = [[0, 2.4, -33], [0.05, 2.7, -29.5], [0.16, 9.5, -21], [0.3, 18, -11], [0.45, 25.1, -1], [0.6, 26, 9],
  [0.75, 23.5, 20], [0.88, 15, 28], [1, 0.01, 31.5]] as const
const bagAt = (v: number): readonly [number, number] => {
  const [r = 0, y = 0] = profile(bagKeys, v)
  return [r, y]
}
const waterTop = 0.43

/** A see-through glass vertex (shaders.ts id 5): its lens coordinate is the outward normal `n` as seen, so a skin
 * stays clear where it faces the camera and shows at its rim; `alpha` is its custom alpha. */
function pane(m: Mesh, at: Transform3, p: Vec3, n: Vec3, ink: Vec4, alpha: number): void {
  const d = norm(sub(at(add(p, norm(n))), at(p)))
  m.point(at(p), [d[0], d[1]], ink, [0, 0, 0, alpha])
}

// Half height and half width of the body from the snout (s 0) to the root of the tail (s 1, x 7).
const fishKeys = [[0, 0.3, 0.25], [0.05, 2.2, 1.6], [0.14, 4, 2.8], [0.32, 5.6, 3.4], [0.56, 5, 2.9], [0.8, 2.6, 1.6],
  [1, 1.5, 0.9]] as const
const fishAt = (s: number): readonly [number, number] => {
  const [h = 1, w = 1] = profile(fishKeys, s)
  return [h, w]
}

/** The fish's frame, snout at x -10: it circles the bag once a loop head first, banked into the turn so its tail and
 * dorsal fin still show when it swims away, and its body flexes from the middle back as the tail beats, four times a
 * loop. */
function swimmer(at: Transform3, theta: number): Transform3 {
  const o: Vec3 = [12 * cos(theta), 8, 12 * sin(theta)]
  const heading = rotate(PI / 2 - theta, 0, 0)
  const bank = rotate(0, 0.35, 0)
  return (p) => at(add(o, heading(bank([p[0], p[1], p[2] + 4 * smooth(-4, 18, p[0]) ** 2 * sin(8 * theta - 0.3 * p[0])]))))
}

function fishBody(m: Mesh, fish: Transform3): void {
  const back = dye('#c63f1a', 'enamel')
  const flank = dye('#f07a22', 'enamel')
  const belly = dye('#f9c66e', 'enamel')
  m.grid(14, 14, (u, s) => {
    const [h, w] = fishAt(s)
    // a 0 is the belly (y down), a pi the back.
    const a = tau * u
    const t = (1 - cos(a)) / 2
    m.point(fish([mix(-10, 7, s), h * cos(a), w * sin(a)]), [u, s], blend4(blend4(belly, flank, smooth(0, 0.5, t)), back, smooth(0.5, 1, t)))
  }, false, [14, 14])
  const [h, w] = fishAt(0.13)
  for (const side of [-1, 1]) {
    m.oval([-7.8, -0.6 * h, side * 0.8 * w], [1.6, 1.6, 0.9], dye('#120d10', 'enamel'), fish, 10)
    m.oval([-8.2, -0.6 * h - 0.5, side * (0.8 * w + 0.76)], [0.48, 0.48, 0.32], dye('#fff1cf', 'enamel'), fish, 6)
  }
}

function fins(m: Mesh, fish: Transform3, theta: number): void {
  const fin = dye('#ff8c32', 'prism')
  const fringe = dye('#ffe092', 'prism')
  // A forked comet tail, longest at its two lobes, rippling as it beats; its pale outer third parts the lobes.
  m.grid(6, 8, (t, k) => {
    const w = 2 * k - 1
    const x = 7 + 11 * t * (0.55 + 0.45 * abs(w) ** 1.5)
    m.point(fish([x, w * (1.4 + 6.4 * t), 0.6 * t * sin(tau * t - 8 * theta)]), [t, k], blend4(fin, fringe, smooth(0.65, 1, t)))
  }, false, [6, 8])
  // Dorsal fin along the back, swept back; pectoral fins that row, and a small anal fin.
  m.grid(6, 2, (s, k) => {
    const [h] = fishAt(mix(0.26, 0.64, s))
    m.point(fish([mix(-5.6, 0.9, s) + 2.5 * k, -0.95 * h - 4.4 * k * sin(PI * s) ** 0.6, 0]), [s, k], fin)
  }, false, [6, 2])
  const row = 0.5 * sin(8 * theta)
  for (const side of [-1, 1]) {
    m.grid(2, 2, (s, k) => {
      m.point(fish([-4.5 + 3.5 * k + 1.5 * s, 2.3 + 2.7 * k + 1.2 * s, side * (2.8 - 0.7 * (1 - k) + 2.4 * k * cos(row))]), [s, k], fin)
    }, false, [2, 2])
  }
  m.grid(3, 1, (s, k) => {
    const x = mix(2.5, 5.5, s) + 1.5 * k
    m.point(fish([x, 0.9 * fishAt((x + 10) / 17)[0] + 3.2 * k * sin(PI * s), 0]), [s, k], fin)
  }, false, [3, 1])
}

/** Three air bubbles from the fish's mouth rise to the surface, four times a loop. */
function airBubbles(m: Mesh, at: Transform3, theta: number, surface: number): void {
  const clear = dye('#eef8fb', 'glass')
  for (let i = 0; i < 3; i += 1) {
    const k = (4 * theta / tau + i / 3) % 1
    const mouth = swimmer((p) => p, theta - PI / 2 * k)([-10.5, -0.4, 0])
    const o = add(mouth, [0.8 * sin(tau * 2 * k + i), (surface - mouth[1]) * k, 0])
    const r = (0.7 + 0.4 * k) * (1 - smooth(0.9, 1, k))
    m.grid(8, 4, (u, v) => {
      const d: Vec3 = [sin(PI * v) * cos(tau * u), -cos(PI * v), sin(PI * v) * sin(tau * u)]
      pane(m, at, add(o, [r * d[0], r * d[1], r * d[2]]), d, clear, 0.2)
    }, false, [8, 4])
  }
}

function bag(m: Mesh, at: Transform3, slope: number): void {
  const plastic = dye('#e6f0f4', 'glass')
  const water = dye('#5cb6c2', 'glass')
  const [rw, yw] = bagAt(waterTop)
  // Water fills the bag's bulb, so the bag's own skin takes its tint below the waterline, which sways against the bob.
  // Above it the plastic gathers in twisted pleats, more layers and so less clear towards the neck.
  revolve(m, bagAt, (p, u, v) => {
    const a = tau * u
    const gather = 1 - smooth(0, waterTop, v)
    const k = 1 + 0.09 * gather * sin(9 * a + 2.2 * gather)
    const [r0, y0] = bagAt(v - 0.01)
    const [r1, y1] = bagAt(v + 0.01)
    const wet = smooth(-1, 1, p[1] - yw - slope * p[0])
    pane(m, at, [p[0] * k, p[1], p[2] * k], [cos(a) * (y1 - y0), r0 - r1, sin(a) * (y1 - y0)], blend4(plastic, water, wet),
      mix(0.03, 0.3, gather * gather) + 0.02 * wet)
  }, 28, 24)
  // The meniscus, a line where the tilted water meets the wall: near the waterline the profile drops about 66 units of y
  // per unit of v, so one lookup finds the wall's radius at the tilted height.
  const meniscus = (t: number): Vec3 => {
    const c = cos(tau * t)
    const [r] = bagAt(waterTop + slope * rw * c / 66)
    return [(r - 0.25) * c, yw + slope * (r - 0.25) * c, (r - 0.25) * sin(tau * t)]
  }
  m.tube((t) => at(meniscus(t)), unitOf(at) * 0.6, dye('#93d5dc', 'prism'), 56, 3)
  // The spare plastic above the band, gathered and then flaring into a crumpled ruffle.
  revolve(m, (v) => [mix(2.3, 9.5, v ** 1.6), mix(-33, -45, v)], (p, u, v) => {
    const a = tau * u
    const k = 1 + 0.3 * v * sin(7 * a + 1.3) + 0.12 * v * sin(13 * a)
    pane(m, at, [p[0] * k, p[1] + 1.6 * v * sin(5 * a + 0.4), p[2] * k], [cos(a), -0.6 * v, sin(a)], plastic, 0.22)
  }, 32, 5)
}

/** A goldfish circling in a tied water bag. */
export function goldfishBag(c: ItemContext): void {
  const { m, glass } = c
  const { at, theta } = hover(c, 1.3, 5)
  const fish = swimmer(at, theta)
  if (!glass) {
    fishBody(m, fish)
    const band = dye('#cf3b2a', 'rubber')
    for (const y of [-31.2, -32.4]) m.tube((t) => at([2.75 * cos(tau * t), y + 0.3 * sin(tau * t), 2.75 * sin(tau * t)]), unitOf(at) * 0.85, band, 14, 5)
    return
  }
  fins(m, fish, theta)
  // The water sways against the bob, a little behind it.
  const slope = 0.06 * sin(2 * theta - 1)
  airBubbles(m, at, theta, bagAt(waterTop)[1] + 1)
  bag(m, at, slope)
}
