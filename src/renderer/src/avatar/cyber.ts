import { cos, sin, tau, abs, blend4, mix, profile, elem, smooth, type Mesh } from './mesh'
import { dye, cushion, lightOf, type ItemLight } from './tailoring'
import type { AvatarPose, ItemDrawers, Transform3, Vec3 } from './types'

const graphite = dye('#2e3943', 7)
const carbon = dye('#101c29', 23)
const shell = dye('#ecdfc9', 23)
const cyan = dye('#0bdaef', 'glow')
const lens = dye('#123247', 23)
const gunmetal = dye('#495865', 27)
const alloy = dye('#9aacb4', 27)
const amber = dye('#ff9a24', 22)
const prism = dye('#10cbe1', 25)
const facet = dye('#68ddea', 26)

const rail: readonly (readonly number[])[] = [
  [0, 185, 336, 1], [0.13, 174, 330, 63], [0.27, 134, 321, 121],
  [0.48, 91, 314, 170], [0.68, 45, 323, 196], [0.87, 21, 340, 216], [1, 0, 343, 220]
]

function smartGlassPrism(m: Mesh, screen: Transform3): void {
  const corners: readonly [number, number][] = [
    [-44, -19], [-38, -25], [39, -25], [45, -19], [45, 16], [37, 24], [-36, 24], [-44, 16]
  ]
  const bevels: readonly [number, number, number, number][] = [[0.97, -10, 1, -7], [1, -7, 1, 2], [1, 2, 0.94, 5]]
  const origin: [number, number] = [0, 0]
  const rimPt = (i: number, u: number, k: number, z: number): Vec3 => {
    const [x, y] = elem(corners, i, origin)
    const [X, Y] = elem(corners, (i + 1) % 8, origin)
    return [mix(x, X, u) * k, mix(y, Y, u) * k, z]
  }
  for (let i = 0; i < 8; i += 1) {
    for (const [k, z, K, Z] of bevels) {
      m.grid(1, 1, (u, v) => {
        const p = rimPt(i, u, mix(k, K, v), mix(z, Z, v))
        m.point(screen(p), [u, v], facet)
      })
    }
    m.grid(1, 1, (u, v) => {
      const p = rimPt(i, u, 0.94 * v, 5)
      m.point(screen(p), [p[0], p[1]], prism)
    }, true)
  }
}

export function smartGlasses(m: Mesh, q: AvatarPose, head: Transform3, glass: boolean, light?: ItemLight): void {
  const fit: Transform3 = ([x, y, z]) => head([x, y + q.bounce * 2, z])
  // The combiner has a small cant toward the temple and real edge thickness.
  const screen: Transform3 = ([x, y, z]) => fit([-97 + x, 352 + y - 0.045 * x, 219 + 0.24 * x - 0.10 * y + z])
  if (glass) {
    smartGlassPrism(m, screen)
    return
  }
  const brow = (t: number, h = 0): Vec3 => {
    const [x = 0, y = 0, z = 0] = profile(rail, 1 - abs(t))
    return fit([Math.sign(t) * x, y + h, z + (t < 0 ? 35 * smooth(-0.87, -0.53, t) * smooth(-0.2, -0.52, t) : 0)])
  }
  const thickness = (t: number): number => 3.6 + 2.6 * smooth(-0.12, -0.55, t)
  m.tube((u) => brow(2 * u - 1), (u) => thickness(2 * u - 1), gunmetal, 96, 8)
  m.tube((u) => brow(2 * u - 1, -0.69 * thickness(2 * u - 1)), (u) => 0.44 * thickness(2 * u - 1), alloy, 96, 6)
  for (const s of [-1, 1]) {
    m.tube((t) => fit([s * (19 - 4 * t), 339 + 25 * t, 217 - 20 * t]), 2.1, alloy, 10, 6)
    cushion(m, fit, [s * 16, 362, 199], [4, 10, 5], graphite, 0.65, 6)
  }
  // The camera and its rails pulse first, followed by the three status bars on the combiner.
  const pulse = (step: number): number => (0.5 + 0.5 * cos(tau * (q.time * 0.6 - step / 4))) ** 2
  const blue = blend4(dye('#033c58', 'glow'), cyan, pulse(0))
  // Camera face, chamfered side shell and a recessed heat spreader.
  const pod: Transform3 = ([x, y, z]) => fit([-166 + x + 0.207 * z, 332 + y - 0.054 * z, 117 + z - 0.235 * x])
  cushion(m, pod, [0, 0, -10], [17, 16, 77], gunmetal, 0.37, 12)
  cushion(m, pod, [-16, 0, -8], [3, 12.5, 57], carbon, 0.32, 9)
  cushion(m, pod, [-18.5, -6, 1], [2.5, 3, 44], blue, 0.34, 6)
  for (let i = 0; i < 6; i += 1) m.tube((t) => pod([-19, 1 + 7 * t, 33 - 10 * i - 4 * t]), 1.7, graphite, 3, 5)
  cushion(m, pod, [0, 0, 63], [16, 15, 7], alloy, 0.38, 10)
  cushion(m, pod, [0, 0, 70], [13, 12, 3], carbon, 0.48, 8)
  m.tube((u) => pod([8 * cos(tau * u), 8 * sin(tau * u), 74]), 2.6, blue, 16, 6)
  light?.(pod, [0, 0, 74], 34, blue, 1.1)
  m.oval([0, 0, 74], [6.8, 6.8, 3], lens, pod, 8)
  m.oval([2, -3, 77], [2.2, 2.2, 1], shell, pod, 4)
  m.oval([-8, 8, 74], [2.2, 2.2, 1.7], amber, pod, 5)
  m.tube((t) => fit([-150 + 21 * t, 325 - 2 * t, 174 + 29 * t]), 6.3, gunmetal, 10, 8)
  cushion(m, screen, [-17, -26, -3], [35, 6, 8], gunmetal, 0.35, 8)
  cushion(m, screen, [-24, -25, 6], [21, 2.7, 2], blue, 0.4, 6)
  cushion(m, screen, [-43, -13, -4], [4, 14, 8], alloy, 0.42, 7)
  const idle = dye('#351000', 'glow')
  for (let j = 0; j < 3; j += 1) {
    const bar = blend4(idle, amber, pulse(j + 1))
    cushion(m, screen, [-43, -16 + 7 * j, 5.5], [3.5, 2.4, 1.5], bar, 0.4, 4)
  }
}

export const cyberItems = {
  'cyber-hud': { glass: true, draw: (c) => { smartGlasses(c.m, c.q, c.head, c.glass, lightOf(c)) } }
} satisfies ItemDrawers
