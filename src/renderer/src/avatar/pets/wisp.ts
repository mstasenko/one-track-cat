import { add, blend4, cos, PI, scale, sin, tau, type Mesh } from '../mesh'
import { softGlow } from '../finishes'
import { floatingFrame } from '../fit'
import { dye } from '../tailoring'
import type { ItemContext, Transform3, Vec2, Vec3, Vec4 } from '../types'
import { plumage } from './kit'

/** A soft bloom of light: a soft-glow shell, its counts fixed so the fade stays round at every detail. Flatten it and
 * set it behind the lit part so it rims that outline instead of veiling it. */
export function bloom(m: Mesh, xf: Transform3, at: Vec3, r: Vec3, mat: Vec4, div = 10): void {
  m.grid(div * 2, div, (u, v) => {
    const a = u * tau
    const t = PI * (v - 0.5)
    m.point(xf(add(at, [r[0] * sin(a) * cos(t), r[1] * sin(t), r[2] * cos(a) * cos(t)])), [u, v], mat, softGlow)
  }, false, [div * 2, div])
}

/** Point and tangent of the cubic Bezier p at t. */
function bezier(p: readonly Vec2[], t: number): [Vec2, Vec2] {
  const [a = [0, 0], b = a, c = b, d = c] = p
  const s = 1 - t
  const at = (i: 0 | 1): number => s * s * s * a[i] + 3 * s * s * t * b[i] + 3 * s * t * t * c[i] + t * t * t * d[i]
  const dt = (i: 0 | 1): number => 3 * s * s * (b[i] - a[i]) + 6 * s * t * (c[i] - b[i]) + 3 * t * t * (d[i] - c[i])
  return [[at(0), at(1)], [dt(0), dt(1)]]
}

/** A flame tongue round the Bezier axis (in the xy plane): `radius(t)` from base to tip; `color(t, facing)` along it,
 * facing being how far the surface turns towards the camera (-1 to 1). Fixed counts: a flat-lit glow shows its form
 * only by its outline, which a coarse grid turns polygonal at preview detail. */
export function tongue(m: Mesh, xf: Transform3, axis: readonly Vec2[], radius: (t: number) => number, color: (t: number, facing: number) => Vec4): void {
  m.grid(18, 18, (u, t) => {
    const [[x, y], [dx, dy]] = bezier(axis, t)
    const l = Math.hypot(dx, dy) || 1
    const r = radius(t)
    // The in-plane normal of the axis and the camera axis span the cross-section.
    m.point(xf([x - dy / l * r * cos(tau * u), y + dx / l * r * cos(tau * u), r * sin(tau * u)]), [u, t], color(t, sin(tau * u)))
  }, false, [16, 14])
}

/** A will-o'-the-wisp: a flame of cold light without a candle, a round bulb that thins into a curling tongue round a
 * warm heart that swells; three motes circle it, brighten in turn and trail soft sparks along their orbit. */
export function wisp(c: ItemContext): void {
  const { m, q, body } = c
  const { xf, theta } = floatingFrame(q, body)
  const swell = 0.5 + 0.5 * sin(2 * theta)
  const at: Transform3 = (p) => xf(add([0, 6 * sin(theta), 0], scale(p, 1.35)))
  const haze = '#7fe0c8'
  // Its haze: a mint bloom behind the flame that breathes with the heart.
  // A deep shell starts its soft fade well inside its outline, so the haze has no edge on a dark ground.
  bloom(m, at, [-1, -7, -15], [22 + 2 * swell, 28 + 2 * swell, 12], dye(haze, 'beam'), 12)
  // The tongue sways four times a loop and its curl breathes with the swell. Light seen through it: warm where the
  // surface faces the camera over the bulb (the heart inside), pale aqua round that, cooling to sea blue at the tip.
  const R = 14 + 1.5 * swell
  const sway = sin(4 * theta)
  const heart = blend4(dye('#ffbf5a', 'glow'), dye('#ffe2a0', 'glow'), swell)
  const [pale, aqua, deep] = [dye('#a6eedc', 'glow'), dye('#45bfb4', 'glow'), dye('#2b7fa6', 'glow')]
  const hue = (t: number, facing: number): Vec4 => {
    const cool = blend4(blend4(pale, aqua, Math.min(1, t / 0.45)), deep, Math.max(0, (t - 0.45) / 0.55))
    return blend4(cool, heart, Math.max(0, facing) ** 3 * Math.max(0, 1 - t / 0.4))
  }
  // Its soft mint light, warmed a little by the heart, reaches the cat from the bulb and breathes with the swell.
  c.light(at, [0, 2, 0], 44, blend4(pale, heart, 0.3), 0.8 + 0.4 * swell)
  plumage(m, at, [0, 2, 0], [R, R, R], (d) => hue(Math.max(0, -d[1]) * 0.3, d[2]), 24, 12)
  const curl = 1 + 0.25 * swell
  tongue(m, at, [[0, 2], [0, -18], [2 + 3 * sway, -42], [14 * curl + 3 * sway, -37 + 3 * curl]],
    // The taper keeps some width into the last of the hook, so its turn still reads at worn size.
    (t) => R * (1 - t) ** 1.55 * (1 + 1.55 * t - 3 * t * t * (1 - t)), hue)
  for (let i = 0; i < 3; i += 1) {
    const a = 2 * theta + i * tau / 3
    const k = 0.5 + 0.5 * cos(3 * theta - i * tau / 3)
    const orbit = (b: number): Vec3 => [36 * cos(b), 10 * sin(b + 1), 30 * sin(b)]
    // Small beads, deep teal when dim, so they never crowd the heart.
    const size = 2.8 + 1.5 * k
    const bead = blend4(dye('#248d91', 'glow'), dye('#a5f5e2', 'glow'), k)
    plumage(m, at, orbit(a), [size, size, size], () => bead, 12, 6)
    // Each mote glows, and a soft comet tail follows it along the orbit, thinning to nothing.
    const spark = blend4(dye(haze, 'beam'), dye('#ffffff', 'beam'), k)
    bloom(m, at, add(orbit(a), [0, 0, -2]), [2.2 * size, 2.2 * size, 1.8 * size], blend4(dye(haze, 'beam'), spark, 0.5), 7)
    m.tube((t) => at(orbit(a - 0.6 * t)), (t) => 1.1 * size * (1 - t), spark, 10, 6, () => softGlow)
  }
}
