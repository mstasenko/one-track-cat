import { add, cos, mix, PI, profile, rotate, scale, sin, smooth, tau } from './mesh'
import { materials, softGlow } from './finishes'
import { knitDome } from './caps'
import { hatItem } from './fit'
import { palettes } from './palettes'
import { softCone } from './school'
import { crown } from './seasonal'
import { dye, star } from './tailoring'
import type { ItemContext, ItemDrawers, Transform3, Vec3, Vec4 } from './types'

// Soft cones of the school theme that end in something: bells, a cloud, a comet tail. Motion closes in 10 s.

type Rows = readonly (readonly number[])[]

// Rings along the right point [v, x, y, dx, dy, depth, z]. The cross-section turns over as the point droops.
const point: Rows = [
  [0, 0, 250, 76, 0, 110, 18], [0.3, 38, 190, 38, 24, 66, 16], [0.6, 80, 150, 0, 38, 40, 14],
  [0.85, 124, 170, -12, 13, 19, 22], [1, 140, 204, -5, 2, 5, 30]
]

function bellHat({ m, q }: ItemContext, hat: Transform3): void {
  const [, plum, pewter, , brass] = palettes.W1
  for (const s of [-1, 1]) {
    const cloth = dye(s < 0 ? plum : pewter, 'velvet')
    const swing = 4 * sin(tau * (q.time * 0.3 + (s + 1) / 4)) - 0.9 * q.roll
    const at = (u: number, v: number): Vec3 => {
      const [x = 0, y = 0, dx = 0, dy = 0, depth = 0, z = 0] = profile(point, v)
      // Cut both halves at x = 0 until the two rings just touch. Above that seam each tip swings freely.
      const cut = v < 0.3 ? Math.asin(x / dx) : PI / 2
      const a = mix(-cut, PI + cut, u)
      const k = smooth(0.3, 1, v) ** 2
      return hat([s * (x + dx * sin(a)) + k * swing, y + dy * sin(a) + 3 * q.bounce * k, z + depth * cos(a)])
    }
    // Keep row 6 at the fork (v = 0.3) at every detail so the halves meet without a hole.
    m.grid(48, 20, (u, v) => m.point(at(u, v), [u * 40, v * 24], cloth), s > 0, [3, 20])
    m.oval(add(at(0.25, 1), [0, 7, 0]), [12, 12, 12], dye(brass, 'metal'), (p) => p, 10)
  }
  m.tube((u) => hat([76 * sin(tau * u), 250, 18 + 110 * cos(tau * u)]), 6, dye(brass, 'brushed'), 96, 6)
}

const cloudCone: Rows = [[0, 0, 250, 106, 110, 20], [0.4, 0, 176, 70, 72, 14], [0.75, 6, 120, 34, 35, 6], [1, 10, 98, 8, 8, 2]]

function cloudTipHat(c: ItemContext, hat: Transform3): void {
  const { m, q } = c
  const [, midnight, , pale] = palettes.W5
  const at = softCone(c, cloudCone, 2)
  m.grid(72, 30, (u, v) => m.point(at(u * tau, v), [u * 40, v * 20], dye(midnight, 'velvet')), true)
  // A small cloud sits on the tip and breathes (5 breaths per 10 s). A periwinkle heart glows under its front puff,
  // a soft haze of the same light hangs round it, and the light falls on the velvet and the ears.
  const tip = at(0, 1)
  const k = 0.5 + 0.5 * sin(tau * q.time * 0.5)
  for (const [x, y, r] of [[0, -8, 18], [-18, 2, 13], [18, 2, 14], [-8, 8, 12], [10, 9, 12]] as const) {
    m.oval(add(tip, [1.8 * x, 1.8 * y - 10, 4]), scale([r, r * 0.85, r], 1.8 + 0.07 * k), dye('#e2e1f2', 'fleece'), (p) => p, 16)
  }
  const light: Vec4 = [mix(0.3, 0.6, k), mix(0.36, 0.68, k), mix(0.76, 1, k), materials.glow]
  const heart = add(tip, [0, -6, 16])
  m.oval(heart, [18, 14, 16], light, (p) => p, 12)
  // A lighter haze, so its veil tints the puffs instead of greying them. It is no taller than the cloud, which already
  // reaches the top of the frame in a yawn.
  m.oval(add(tip, [0, -12, 6]), [72, 40, 52], [mix(0.62, 0.8, k), mix(0.66, 0.84, k), 1, materials.beam], (p) => p, 16, softGlow)
  // High over the head, so the light reaches the ears and the top of the brow as a soft cool wash.
  c.light((p) => p, heart, 40, light, 5)
  // A silver star on the velvet, low on the viewer's right, turned to the slope.
  const pin = crown(cloudCone, 0.4, 0.16, 2)
  const tilt = rotate(0.4, -0.45, 0)
  star(m, (p) => hat(add(pin, tilt(p))), 12, dye(pale, 'sparkle'))
}

function cometCap(c: ItemContext, hat: Transform3): void {
  const { m, q } = c
  const [, midnight, , , roseGold] = palettes.W5
  knitDome(m, hat, 146, dye(midnight, 'velvet'))
  m.tube((u) => hat([116 * sin(tau * u), 256 + 9 * cos(tau * u), 18 + 122 * cos(tau * u)]), 5, dye(roseGold, 'silk'), 64, 6)
  // A tapered tinsel tail streams back from the crown and trails the head (2 sways per 10 s).
  const sway = 6 * sin(tau * q.time * 0.2) - 1.2 * q.roll
  const tail = (t: number): Vec3 => hat(add([0, 134, 10], rotate(0, -0.2, 0)([sway * t * t + 150 * t, 60 * t * t - 40 * t, -90 * t])))
  m.tube(tail, (t) => 17 * (1 - t) + 1, dye(roseGold, 'sparkle'), 24, 8)
  const k = 0.5 + 0.5 * cos(tau * q.time * 0.4)
  const light: Vec4 = [mix(0.62, 1, k), mix(0.33, 0.76, k), mix(0.23, 0.62, k), materials.glow]
  m.oval(tail(0), [20, 20, 20], light, (p) => p, 10)
  // The comet head warms the velvet round it and, faintly, the ears.
  c.light((p) => p, tail(0), 36, light, 2.5)
}

export const coneItems = {
  'school-bell-hat': hatItem(bellHat),
  'school-cloud-tip-hat': hatItem(cloudTipHat),
  'school-comet-cap': hatItem(cometCap)
} satisfies ItemDrawers
