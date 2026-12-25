import { add, bell, blend4, cos, max, PI, profile, sin, smooth, tau, type Mesh } from '../mesh'
import { softGlow } from '../finishes'
import { palettes } from '../palettes'
import { dye } from '../tailoring'
import type { ItemContext, Transform3, Vec2, Vec3, Vec4 } from '../types'
import { glowOf, hover } from './kit'

// Light Koi rows from the snout (s 0) to the tail stem (s 1): [s, half-width]. The body is 36 units long and turns about
// its middle, so with the tail it reaches about 26 units either way.
const koiWidth = [[0, 0], [0.03, 2.2], [0.1, 3.9], [0.28, 4.9], [0.5, 4.3], [0.76, 2.3], [1, 1]] as const
const width = (s: number): number => profile(koiWidth, s)[0] ?? 0

/** The koi at loop angle th on its swim circle (14 x 10 units in the camera plane, once a loop), heading along its path
 * with its back to the camera, so it never shows its belly; the spine bends into the turn and (unless `calm`) an S-wave
 * runs down it eight times a loop (the old tail flick's beat). Local x runs forward, y to the inside of the turn, z up out of the back. */
function koiPose(th: number, at: Transform3, calm = false) {
  const o: Vec2 = [14 * cos(th), 10 * sin(th)]
  const heading = Math.atan2(10 * cos(th), -14 * sin(th))
  const [ch, sh] = [cos(heading), sin(heading)]
  const swim: Transform3 = ([x, y, z]) => at([o[0] + x * ch - y * sh, o[1] + x * sh + y * ch, z])
  const wave = calm ? 0 : 1
  const spine = (s: number): Vec2 => [25 - 36 * s, 0.017 * (36 * (s - 0.45)) ** 2 + wave * (0.3 + 2 * s * s) * sin(5.7 * s - 8 * th)]
  /** Row s of the spine: its point, the way back along it and the way out to one side. */
  const row = (s: number): { p: Vec2; back: Vec2; out: Vec2 } => {
    const [a, b] = [spine(s - 0.01), spine(s + 0.01)]
    const len = Math.hypot(b[0] - a[0], b[1] - a[1])
    const back: Vec2 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len]
    return { p: spine(s), back, out: [-back[1], back[0]] }
  }
  /** A point on the body at row s and angle phi round it (pi / 2 on the back), `off` units out from its surface. */
  const surface = (s: number, phi: number, off = 0): Vec3 => {
    const { p, out } = row(s)
    const w = width(s) + off
    return [p[0] + out[0] * w * cos(phi), p[1] + out[1] * w * cos(phi), 1.1 * w * sin(phi)]
  }
  const end = row(1)
  return { swim, row, surface, tail: { p: end.p, angle: Math.atan2(end.back[1], end.back[0]) } }
}

/** A fin of light over `shape` (r from the root, q across): a soft-glow veil, a few glowing rays and a bright edge. */
function veil(m: Mesh, xf: Transform3, shape: (r: number, q: number) => Vec3, rays: number, membrane: Vec4, ray: Vec4, edge: Vec4): void {
  m.grid(4, 6, (u, v) => { m.point(xf(shape(v, u)), [u, v], membrane, softGlow) }, false, [4, 6])
  // Strokes at least a pixel wide at every detail, the edge on the veil's own 6 + 4 + 6 boundary stations so it never
  // cuts across a tip or the fork (as ruledRibbon in tailoring.ts).
  const detail = m.detail
  m.detail = 1
  try {
    for (let k = 0; k < rays; k += 1) m.tube((t) => xf(shape(t, (k + 0.5) / rays)), 0.9, ray, 6, 4)
    m.tube((t) => {
      const k = 16 * t
      return xf(k < 6 ? shape(k / 6, 0) : k < 10 ? shape(1, (k - 6) / 4) : shape((16 - k) / 6, 1))
    }, 1.25, edge, 16, 4)
  } finally {
    m.detail = detail
  }
}

/** Glow colour of the body at row s and angle phi: pearl with vermilion kohaku patches and a round cap on the head
 * between the eyes, a net of scales (every other vertex a brighter scale centre) and a shimmer that runs down it eight
 * times a loop. */
function koiSkin(s: number, phi: number, centre: boolean, th: number): Vec4 {
  const e = 0.035 * sin(3 * phi + 11 * s)
  const cap = 1 - smooth(0.55, 1.15, Math.hypot((s - 0.14) / 0.085, cos(phi) / 0.7))
  const patch = max(cap, smooth(0.3, 0.35, s + e) * (1 - smooth(0.56, 0.62, s - e)), bell((s - 0.79 + e) / 0.05))
  const k = patch * smooth(0, 0.4, sin(phi) + 0.12 * sin(7 * s))
  const shimmer = (0.5 + 0.5 * cos(tau * 1.6 * s - 8 * th)) ** 6
  const c = blend4(dye('#fff1e2', 'glow'), dye('#ff4708', 'glow'), k)
  const lift = centre ? 1 + 0.28 * shimmer : 0.87
  return [c[0] * lift, c[1] * lift, c[2] * lift, c[3]]
}

export function lightKoi(c: ItemContext): void {
  const { m } = c
  const { at, theta } = hover(c, 1.8, 4)
  const [, , , amber, lilac] = palettes.N4
  const { swim, row, surface, tail } = koiPose(theta, at)
  // Its light: the warm pearl of the body with the lilac of its fins, from its middle (radius 32 holds the body and
  // fins), swelling a little as the fin edges pulse.
  c.light(swim, [6, 0, 0], 32, blend4(dye('#fff1e2', 'glow'), glowOf(lilac, 1), 0.3), 1.6 + 0.4 * sin(8 * theta))
  // Body: fixed rows at every detail so the outline never shows facets.
  m.grid(16, 22, (u, v, i, j) => { m.point(swim(surface(v, tau * u)), [u, v], koiSkin(v, tau * u, (i + j) % 2 === 0, theta)) }, false, [16, 22])
  // A soft violet glow: the front half of a wider, flattened shell just behind the body, fading out towards its rim and
  // narrowing into the snout and the tail stem.
  m.grid(12, 12, (u, v) => {
    const { p, out } = row(v)
    const r = width(v) + 4.5 * smooth(0, 0.15, v) * (1 - smooth(0.72, 1, v))
    const across = r * cos(PI * u)
    m.point(swim([p[0] + out[0] * across, p[1] + out[1] * across, -1.1 * width(v) - 0.45 * r * (1 - sin(PI * u))]), [u, v], dye(lilac, 'beam'), softGlow)
  }, false, [12, 12])
  // Eyes on the sides of the head with a glint; two pairs of fine barbels, the longer pair at the corners of the mouth.
  for (const s of [-1, 1]) {
    const eye = surface(0.1, PI / 2 - s * 0.95, -0.12)
    m.oval(eye, [1.25, 1.25, 1], dye('#1b1030', 'enamel'), swim, 5)
    m.oval(add(eye, [0, 0, 0.9]), [0.45, 0.45, 0.3], glowOf('#ffffff', 1), swim, 3)
    for (const [at0, len] of [[0.015, 2.6], [0.045, 4.6]] as const) {
      const { p, back, out } = row(at0)
      const w = s * width(at0)
      m.tube((t) => {
        const f = 1.4 * t - 2.2 * t * t
        const o = w + s * len * t
        return swim([p[0] - back[0] * f + out[0] * o, p[1] - back[1] * f + out[1] * o, -0.4 - 0.8 * t])
      }, 0.45, glowOf(amber, 0.9), 5, 3)
    }
  }
  // Fins are fans of rays from their root that row with a lag running out along them: long butterfly pectorals and
  // small pelvics swept back from the body, and the broad forked tail trailing the S-wave.
  // Their neon edges brighten as each stroke passes through them.
  const membrane = dye(lilac, 'beam')
  const ray = glowOf('#e7c8ff', 0.85)
  const edge = (phase: number): Vec4 => glowOf(lilac, 0.6 + 0.4 * sin(8 * theta + phase))
  for (const s of [-1, 1]) {
    for (const [at0, len, spread, sweep] of [[0.2, 13, 0.95, 1.0], [0.56, 6, 0.6, 1.05]] as const) {
      const root = surface(at0, s > 0 ? 0 : PI, -0.6)
      const { back, out } = row(at0)
      veil(m, swim, (r, q) => {
        // Angle from straight out towards the tail; the trailing rays are the longest, the tip is round.
        const a = sweep + spread * (q - 0.5) + 0.2 * r * sin(8 * theta - 2.2 * r + 0.6 * s)
        const reach = len * r * (0.78 + 0.22 * q) * (0.82 + 0.18 * sin(PI * q))
        const [f, g] = [reach * cos(a), reach * sin(a)]
        return [root[0] + s * out[0] * f + back[0] * g, root[1] + s * out[1] * f + back[1] * g, root[2] - 0.6 * r + 1.4 * r * sin(8 * theta - 3 * r)]
      }, at0 < 0.4 ? 3 : 1, membrane, ray, edge(0.6 * s - 6 * at0))
    }
  }
  // A carp's tail stands upright: seen from above its lobes would be one line. As a compromise the fan stands steep at
  // the stem and opens towards the tips, so the fork still shows.
  veil(m, swim, (r, q) => {
    const a = tail.angle + 0.35 * r * sin(8 * theta - 1.2 - 1.4 * r)
    const reach = 16 * r * (0.6 + 0.4 * (2 * q - 1) ** 2)
    const [fan, cant] = [1.1 * (q - 0.5), 1.3 - 0.65 * r]
    const [along, side] = [reach * cos(fan), reach * sin(fan) * cos(cant)]
    const z = reach * sin(fan) * sin(cant) + 0.8 * r * sin(8 * theta - 2.4 * r + 3 * q)
    return [tail.p[0] + along * cos(a) - side * sin(a), tail.p[1] + along * sin(a) + side * cos(a), z]
  }, 5, membrane, ray, edge(-5.7))
  // A trail of light: a short soft wake straight back from the tail, and motes shed three times a second that drift back
  // from where the tail left them, shrinking as they fade.
  const tip = (th: number, back: number): Vec3 => {
    const pose = koiPose(th, at, true)
    const { p, angle } = pose.tail
    return pose.swim([p[0] + back * cos(angle), p[1] + back * sin(angle), 0])
  }
  m.tube((t) => tip(theta - 0.25 * t, 8 + 10 * t), (t) => 4 * (1 - t) + 0.5, dye('#dcb8ff', 'beam'), 8, 6, () => softGlow)
  const shed = tau / 30
  for (let k = 0; k < 5; k += 1) {
    const born = (Math.floor(theta / shed) - k) * shed
    const age = (theta - born) / (5 * shed)
    // Each grows in over its first 0.13 s and turns from pearl to lilac as it fades.
    const r = 1.7 * smooth(0, 0.08, age) * (1 - age)
    const light = 1 - 0.7 * age
    m.oval(tip(born, 9 + 6 * age), [r, r, r], blend4(glowOf('#fff4ea', light), glowOf('#e6c4ff', light), smooth(0.3, 0.5, age)), (p) => p, 3)
  }
}
