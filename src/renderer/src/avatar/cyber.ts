import { cos, sin, tau, PI, abs, mix, profile, add, rotate, smooth, elem, type Mesh } from './mesh'
import { dye, brass, cushion, buckle, seam } from './tailoring'
import type { AvatarPose, Transform3, Vec3, Vec4 } from './types'

const graphite = dye('#2e3943', 7)
const titanium = dye('#899aa2', 7)
const carbon = dye('#101c29', 23)
const shell = dye('#ecdfc9', 23)
const blue = dye('#0bdaef', 22)
const lens = dye('#123247', 23)
const canvas = dye('#57553e', 19)
const tan = dye('#ab7950', 16)
const rim = dye('#292a24', 16)
const thread = dye('#d6b88b', 19)
const gunmetal = dye('#495865', 27)
const alloy = dye('#9aacb4', 27)
const amber = dye('#ff9a24', 22)
const prism = dye('#10cbe1', 25)
const facet = dye('#68ddea', 26)

type BodyTransform = (p: Vec3, mount?: number, hover?: boolean) => Vec3

// Octagonal nacelle with twin swept stabilizers. Keep the camera on a
// separate body-space transform so the drone can lag behind a head turn.
export function drone(m: Mesh, q: AvatarPose, body: BodyTransform): void {
  const turn = rotate(-0.26, 0.075, -0.12 + 0.0015 * (q.droneX || 0))
  // Float clear of the right brow when the cat turns toward the drone.
  const center: Vec3 = [301 + (q.droneX || 0), 230 + (q.droneY || 0), 54 + (q.droneZ || 0) + 145 * smooth(15, 58, q.yaw)]
  const xf: Transform3 = (p) => body(add(center, turn(p)), 230, true)
  const ring = (r: number, z: number, w: number, color: Vec4): void => {
    m.tube((u) => xf([r * cos(tau * u), r * sin(tau * u), z]), w, color, 44, 7)
  }
  const outer = (a: number, z: number, r: number): Vec3 => {
    const oct = r / cos(((a + PI / 8) % (PI / 4)) - PI / 8)
    return xf([cos(a) * oct, sin(a) * oct, z])
  }
  const rings: readonly [number, number, number, Vec4][] = [
    [45, -14, 8, graphite], [48, 0, 4, blue], [48, 9, 5, titanium], [43, 23, 6, shell]
  ]
  for (const [r, z, w, color] of rings) m.tube((u) => outer(u * tau, z, r), w, color, 48, 7)
  cushion(m, xf, [0, 0, 0], [46, 46, 26], graphite, 0.68, 12)
  for (const s of [-1, 1]) {
    for (const side of [-1, 1]) {
      const fin: Transform3 = ([x, y, z]) => xf([s * (46 + x), side * (27 + y + 0.48 * x), z - 6 - x * 0.38])
      cushion(m, fin, [16, 0, 0], [23, 10, 15], shell, 0.35, 7)
      cushion(m, fin, [27, 0, 12], [12, 3, 4], graphite, 0.4, 6)
      cushion(m, fin, [31, 0, 16], [8, 1.8, 2], blue, 0.4, 5)
    }
    cushion(m, xf, [s * 46, 0, 8], [11, 18, 15], shell, 0.34, 8)
    for (const y of [-8, 0, 8]) cushion(m, xf, [s * 47, y, 23], [6, 2.2, 1.6], carbon, 0.26, 5)
    m.oval([s * 24, 31, 30], [3, 3, 3], titanium, xf, 5)
  }
  m.tube((t) => xf([15 + 18 * t, -41 - 36 * t, -9]), (t) => 3.5 - 2 * t, titanium, 8, 6)
  m.oval([33, -77, -9], [5, 5, 5], blue, xf, 7)
  cushion(m, xf, [0, -42, 24], [17, 5, 6], carbon, 0.5, 6)
  for (const x of [-9, 0, 9]) m.oval([x, -42, 30], [2.6, 2.6, 2.6], blue, xf, 5)
  ring(35, 28, 5, graphite)
  ring(31, 31, 3.7, blue)
  ring(26, 35, 3, titanium)
  m.oval([0, 0, 32], [26, 26, 12], lens, xf, 14)
  ring(16, 43, 4, blue)
  m.oval([0, 0, 43], [11, 11, 4], carbon, xf, 9)
  m.oval([5, -6, 47], [4, 4, 2], shell, xf, 6)
  cushion(m, xf, [0, 45, 20], [17, 6, 7], graphite, 0.4)
  cushion(m, xf, [0, 45, 27], [12, 2, 2], blue, 0.4, 5)
}

export function visor(m: Mesh, q: AvatarPose, head: Transform3, glass: boolean): void {
  const pane = dye('#057187', 5)
  const face = (t: number, v: number, lift = 0): Vec3 => {
    const x = t * (174 - 12 * v ** 3)
    const top = 308 + 17 * t ** 4
    const bottom = 419 - 27 * t ** 4 - 30 * smooth(0.26, 0, abs(t))
    return head([x, mix(top, bottom, v) + q.bounce * 3, 224 - 69 * t * t + 8 * sin(PI * v) + 16 * v ** 4 * smooth(0.55, 0.2, abs(t)) + lift])
  }
  if (glass) {
    m.grid(72, 20, (u, v) => {
      const x = 2 * u - 1
      m.point(face(x, v), [x, 2 * v - 1], pane)
    })
    return
  }
  for (const v of [0, 1]) {
    m.tube((u) => face(u * 2 - 1, v), v ? 5 : 8, titanium, 74, 8)
    m.tube((u) => face(u * 2 - 1, v, v ? 5 : 8), v ? 1.7 : 2.1, blue, 74, 6)
  }
  for (const s of [-1, 1]) {
    m.tube((v) => face(s, v), 5, graphite, 26, 7)
    m.tube((t) => head([s * (170 + 17 * sin(PI * t)), 349 - 13 * t + q.bounce * 3, 162 - 159 * t]), 8, graphite, 28)
    cushion(m, head, [s * 171, 349 + q.bounce * 3, 157], [12, 23, 11], titanium, 0.5)
    cushion(m, head, [s * 171, 349 + q.bounce * 3, 168], [7, 17, 3], carbon, 0.4)
    for (const y of [340, 349, 358]) cushion(m, head, [s * 171, y + q.bounce * 3, 172], [4, 2, 1], blue, 0.35, 4)
    for (let i = 0; i < 4; i += 1) m.tube((u) => face(s * (0.78 - 0.032 * i), 0.73 + u * 0.11, 1), 1.25, blue, 4, 4)
  }
}

// Run from the rear mounting rail over the shoulder to the sternum.
// The last two columns roll the ribbon around the flank and across the chest.
const strap: readonly (readonly number[])[] = [
  [0, 99, 462, -207, 0, 0], [0.13, 133, 461, -116, 0.09, 0.1], [0.26, 158, 488, -24, 0.08, -0.18],
  [0.37, 154, 530, 32, 0.36, -0.59], [0.49, 126, 575, 100, 0.57, -0.53], [0.62, 102, 633, 139, 0.28, -0.39],
  [0.76, 89, 701, 163, 0.29, -0.29], [0.90, 57, 752, 182, 0.88, -0.14], [1, 0, 768, 191, 1.57, 0]
]

export function harness(m: Mesh, body: BodyTransform): void {
  for (const s of [-1, 1]) {
    const path = (t: number, u: number, d = 0): Vec3 => {
      const [x = 0, y = 0, z = 0, a = 0, b = 0] = profile(strap, t)
      const roll = smooth(0.18, 0.44, t)
      return body([s * (x + u * cos(a) + d * sin(a) * 0.4), y + u * sin(a) - d * (1 - roll), z + b * u + d * roll])
    }
    m.grid(12, 56, (u, t) => {
      const f = 2 * u - 1
      m.point(path(t, 20 * f, 4 * (1 - f * f)), [u * 11, t * 81], canvas)
    }, s < 0)
    for (const edge of [-1, 1]) {
      m.tube((t) => path(t, edge * 19), 4.5, rim, 54, 6)
      m.tube((t) => path(t, edge * 18, 3.3), 1.6, tan, 54, 6)
      seam(m, (t) => path(t, edge * 13, 4.1), 52, thread, 0.85)
    }
    const clasp: Transform3 = ([x, y, z]) => path(0.556 + y / 540, x, z + 6)
    cushion(m, clasp, [0, 0, 0], [18, 28, 3], rim, 0.35, 7)
    cushion(m, clasp, [0, 0, 3], [14, 26, 2], tan, 0.4, 7)
    buckle(m, clasp, [0, -3, 6], 21, 15, 3.7, brass)
    for (const y of [4, 19]) m.oval([0, y, 6], [2.7, 2.7, 1.5], y === 4 ? carbon : brass, clasp, 5)
  }
  cushion(m, body, [0, 768, 192], [23, 21, 6], rim, 0.48)
  buckle(m, body, [0, 768, 199], 18, 14, 3, brass)
  backpack(m, body)
}

// The case, bumpers and recessed grilles turn as a single rigid assembly.
// Nothing on the forward straps carries electronics.
function backpack(m: Mesh, body: BodyTransform): void {
  const pack: Transform3 = ([x, y, z]) => body([x, 521 + 0.89 * y - 0.19 * z, -216 + 1.18 * z + 0.17 * y], 521)
  cushion(m, pack, [0, 0, 0], [133, 86, 49], graphite, 0.35, 12)
  cushion(m, pack, [0, -3, -17], [137, 78, 43], gunmetal, 0.31, 12)
  cushion(m, pack, [0, 0, -54], [118, 65, 14], carbon, 0.39, 10)
  cushion(m, pack, [0, 1, -66], [93, 49, 6], graphite, 0.37, 8)
  for (const s of [-1, 1]) {
    const flank: Transform3 = ([x, y, z]) => pack([s * (133 + z), y, x - 8])
    cushion(m, flank, [0, 0, 0], [46, 77, 10], gunmetal, 0.33, 10)
    cushion(m, flank, [0, 0, 9], [36, 64, 5], rim, 0.36, 9)
    cushion(m, flank, [0, -1, 13], [31, 58, 3], graphite, 0.37, 8)
    cushion(m, flank, [0, -4, 16], [25, 28, 2], carbon, 0.34, 7)
    for (let i = 0; i < 5; i += 1) cushion(m, flank, [0, i * 10 - 24, 18], [21, 2.3, 2.5], gunmetal, 0.38, 5)
    cushion(m, flank, [0, -43, 16], [27, 6, 3], carbon, 0.39, 6)
    cushion(m, flank, [0, -43, 19], [23, 2.3, 1.6], blue, 0.38, 6)
    for (const x of [-23, 23]) m.oval([x, 43, 16], [3, 3, 2], brass, flank, 5)
    cushion(m, flank, [0, 42, 17], [13, 7, 2], rim, 0.45, 6)
    for (const x of [-5, 0, 5]) m.oval([x, 42, 19], [1.5, 2.5, 1], amber, flank, 4)
    // Wrap a leather keeper over each top corner into the canvas yoke.
    cushion(m, pack, [s * 116, -74, 18], [15, 17, 37], tan, 0.41, 7)
    buckle(m, pack, [s * 116, -72, 53], 13, 9, 2.4, brass)
    for (const y of [-73, 74]) cushion(m, pack, [s * 117, y, -8], [26, 13, 48], carbon, 0.46, 8)
    cushion(m, pack, [s * 96, -85, 8], [27, 7, 25], rim, 0.39, 7)
    cushion(m, pack, [s * 96, -91, 8], [20, 3, 20], canvas, 0.33, 6)
  }
  cushion(m, pack, [0, -82, -18], [72, 7, 16], carbon, 0.35, 6)
  cushion(m, pack, [0, -88, -25], [57, 2, 4], blue, 0.4, 6)
}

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

export function smartGlasses(m: Mesh, q: AvatarPose, head: Transform3, glass: boolean): void {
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
  // Camera face, chamfered side shell and a recessed heat spreader.
  const pod: Transform3 = ([x, y, z]) => fit([-166 + x + 0.207 * z, 332 + y - 0.054 * z, 117 + z - 0.235 * x])
  cushion(m, pod, [0, 0, -10], [17, 16, 77], gunmetal, 0.37, 12)
  cushion(m, pod, [-16, 0, -8], [3, 12.5, 57], carbon, 0.32, 9)
  cushion(m, pod, [-18, -6, 1], [2, 2, 44], blue, 0.34, 6)
  for (let i = 0; i < 6; i += 1) m.tube((t) => pod([-19, 1 + 7 * t, 33 - 10 * i - 4 * t]), 1.7, graphite, 3, 5)
  cushion(m, pod, [0, 0, 63], [16, 15, 7], alloy, 0.38, 10)
  cushion(m, pod, [0, 0, 70], [13, 12, 3], carbon, 0.48, 8)
  m.tube((u) => pod([8 * cos(tau * u), 8 * sin(tau * u), 74]), 1.55, blue, 32, 6)
  m.oval([0, 0, 74], [6.8, 6.8, 3], lens, pod, 8)
  m.oval([2, -3, 77], [2.2, 2.2, 1], shell, pod, 4)
  m.oval([-8, 8, 74], [2.2, 2.2, 1.7], amber, pod, 5)
  m.tube((t) => fit([-150 + 21 * t, 325 - 2 * t, 174 + 29 * t]), 6.3, gunmetal, 10, 8)
  cushion(m, screen, [-17, -26, -3], [35, 6, 8], gunmetal, 0.35, 8)
  cushion(m, screen, [-24, -25, 5], [21, 1.3, 1.5], blue, 0.4, 6)
  cushion(m, screen, [-43, -13, -4], [4, 14, 8], alloy, 0.42, 7)
  for (let j = 0; j < 3; j += 1) cushion(m, screen, [-43, -17 + 5 * j, 4], [2, 0.95, 1], j ? carbon : amber, 0.4, 4)
}
