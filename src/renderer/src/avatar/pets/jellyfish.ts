import { abs, blend4, cos, mix, PI, sin, smooth, tau, type Mesh } from '../mesh'
import { palettes } from '../palettes'
import { dye } from '../tailoring'
import type { ItemContext, Vec3, Vec4 } from '../types'
import { glowOf, hover } from './kit'

/** A strip of `width` output units that always faces the camera (output z), through `path` in output units: a line
 * that never turns edge-on and never thins below a pixel into dashes. Fixed counts keep its curve at every detail. */
function line(m: Mesh, path: (t: number) => Vec3, width: number, ink: (t: number) => Vec4, rows: number): void {
  m.grid(1, rows, (u, t) => {
    const [x, y, z] = path(t)
    const [x1, y1] = path(Math.min(1, t + 0.01))
    const [x0, y0] = path(Math.max(0, t - 0.01))
    const d = Math.hypot(x1 - x0, y1 - y0) || 1
    const w = width * (u - 0.5)
    m.point([x - w * (y1 - y0) / d, y + w * (x1 - x0) / d, z], [u, t], ink(t))
  }, false, [1, rows])
}

/** A round bead of output radius r facing the camera, its centre raised so the glow finish whitens its core. */
function bead(m: Mesh, [x, y, z]: Vec3, r: number, mat: Vec4): void {
  m.grid(10, 1, (u, v) => {
    m.point([x + r * v * cos(tau * u), y + r * v * sin(tau * u), z + 0.8 * r * (1 - v * v)], [u, v], mat)
  }, false, [10, 1])
}

// A neon jellyfish: a see-through glass bell whose silhouette lights up, four glowing gonads under its crown, eight
// radial canals, a glowing scalloped margin, four frilled oral arms and eight fine tentacles with glow dots.
export function jellyfish(c: ItemContext): void {
  const { m, q } = c
  const { at, theta } = hover(c, 1.3, 7)
  const [, , , cyan, pink] = palettes.N1
  const violet = palettes.N4[4]
  // Output units per local unit, for the lines and beads drawn straight in output space.
  const [o, e] = [at([0, 0, 0]), at([1, 0, 0])]
  const unit = Math.hypot(e[0] - o[0], e[1] - o[1], e[2] - o[2])
  // The bell beats twice a loop (8 %); its light swells with it.
  const k = 0.5 + 0.5 * sin(2 * theta)
  // A dome flaring a little at the margin, which hangs in eight shallow lobes: v 0 at the crown, 1 at the margin.
  const bell = (a: number, v: number): Vec3 => {
    const r = 27 * sin(PI * v / 2) * (1 + 0.08 * k) * (1 + 0.06 * smooth(0.6, 1, v))
    return [r * cos(a), -23 * cos(PI * v / 2) ** 0.8 + 3 * v ** 4 * abs(sin(4 * a)), r * sin(a)]
  }
  // The core under the crown, seen through the glass: the stomach in the four lobes of the gonads, hot pink at the
  // top, fading to violet below.
  m.grid(24, 8, (u, v) => {
    const a = tau * u
    const r = 9 * sin(PI * v) * (0.88 + 0.12 * cos(4 * a))
    const glow = blend4(glowOf(pink, 0.7 + 0.3 * k), glowOf(violet, 0.5), v)
    m.point(at([r * cos(a), -11 - 4.8 * cos(PI * v), r * sin(a)]), [u, v], glow)
  }, true, [24, 8])
  // The glass, blue at the crown and violet at the hem, denser at the crown, the hem and along eight cyan radial
  // canals to the tentacle roots. Its lens coordinate sits outside the clear-centre cap (shaders.ts, custom glass), so
  // the fresnel edge lights the whole silhouette.
  m.grid(32, 10, (u, v) => {
    const canal = abs(cos(4 * tau * u)) ** 12
    const hem = smooth(0.48, 1, v)
    const tint = blend4(dye('#386cff', 'glass'), dye('#cb49ff', 'glass'), hem)
    const alpha = 0.15 + 0.12 * (1 - v) + 0.18 * canal + 0.14 * hem
    m.point(at(bell(tau * u, v)), [0, 0.75], blend4(tint, dye(cyan, 'glass'), 0.8 * canal), [0, 0, 0, alpha])
  }, true, [32, 10])
  // The glowing margin, dimmer violet behind the bell, and a few specks that twinkle with the beat.
  line(m, (t) => at(bell(tau * t, 1)), 2.6,
    (t) => blend4(glowOf(violet, 0.12 + 0.3 * k), glowOf(pink, 0.7 + 0.3 * k), smooth(-0.3, 0.3, sin(tau * t))), 64)
  for (const [a, v] of [[0.5, 0.45], [1.7, 0.3], [2.6, 0.6], [3.9, 0.4], [5.2, 0.55]] as const) {
    bead(m, at(bell(a, v)), 0.8 * unit, glowOf('#f4f8ff', 0.6 + 0.4 * k))
  }
  // Four oral arms: violet ribbons that twist as they hang, wider at the top, their frilled edges rippling down with
  // the beat; a pink glow line runs down each outer edge.
  const arm = (i: number, x: number, t: number): Vec3 => {
    const b = tau * i / 4 + 0.9 * t
    const across = 3 + 6 * (1 - 0.5 * t) * x
    const frill = 3.5 * x * x * sin(tau * 3 * t - 2 * theta + i)
    const sway = 4 * sin(2 * theta + 5 * t)
    // Arms of uneven length, their tips rounded.
    const y = -8 + (47 + 3 * cos(4 * i)) * t - 2 * x * x * t ** 4
    return [across * cos(b) - frill * sin(b) + sway, y, across * sin(b) + frill * cos(b) - 0.4 * q.roll * t]
  }
  for (let i = 0; i < 4; i += 1) {
    m.grid(4, 20, (u, t) => { m.point(at(arm(i, 2 * u - 1, t)), [0, 0], blend4(dye(violet, 'prism'), dye(pink, 'prism'), (2 * u - 1) ** 4)) }, false, [4, 20])
    line(m, (t) => at(arm(i, 1, t)), 2, (t) => glowOf(pink, 0.2 + 0.3 * (1 - t)), 20)
  }
  // Eight fine tentacles from the lobe joins of the margin, cyan and violet in turn, each with four glow dots; a wave
  // of light runs down them from the bell four times a loop, whitening the strand on its way and swelling each dot.
  const pulse = (t: number): number => (0.5 + 0.5 * cos(4 * theta - tau * t)) ** 2
  for (let i = 0; i < 8; i += 1) {
    const a = tau * i / 8
    const hue = i % 2 ? violet : cyan
    const len = 48 + 5 * sin(2.4 * i)
    const [x0, y0, z0] = bell(a, 1)
    const tentacle = (t: number): Vec3 => [
      mix(x0, 17 * cos(a), t) + 4 * t * sin(2 * theta + 5 * t + 2 * cos(a)), y0 + len * t, mix(z0, 17 * sin(a), t) - 0.4 * q.roll * t
    ]
    line(m, (t) => at(tentacle(t)), 2.6, (t) => blend4(dye(hue, 'prism'), dye('#e4ffff', 'prism'), 0.7 * pulse(t)), 16)
    for (let j = 1; j <= 4; j += 1) {
      const t = (j - (i > 4 ? 0.5 : 0)) / 4
      const wave = pulse(t)
      bead(m, at(tentacle(t)), (1.1 + 0.5 * wave) * unit, blend4(glowOf(hue, 0.25 + 0.75 * wave), glowOf('#f4f8ff', 1), 0.6 * wave))
    }
  }
  // Its light: the pink margin with the cyan of the dots, swelling with the bell, centred midway between the crown
  // (-23) and the tentacle tips (53); 46 still holds the whole body, so the jellyfish never lights itself.
  c.light(at, [0, 15, 0], 46, blend4(glowOf(pink, 1), glowOf(cyan, 1), 0.3), 0.5 + 1.2 * k)
}
