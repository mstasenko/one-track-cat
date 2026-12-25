import { abs, add, cos, max, mix, norm, PI, rad, rgb, scale, sin, smooth, sub, tau, type Mesh } from './mesh'
import { hatFrame, neckFit, packFrame, patchFrame, wingFlap } from './fit'
import { dye, effectiveSegs, gold, lightOf, type ItemLight } from './tailoring'
import type { AvatarPose, BodyTransform, ItemDrawers, Transform3, Vec2, Vec3, Vec4 } from './types'

const ivory = rgb('#fffaf1')
const honey = rgb('#e6b867')
const onyx = rgb('#1e1526')
const scarlet = rgb('#ff2334')
const garnet = rgb('#a50932')
const talon = dye('#39313e', 27)
const spar = dye('#291d2c', 23)
const leather = dye('#201724', 16)
const steel = dye('#bbc2d3', 7)
const fire = dye('#ff0b26', 22)

function tint(a: Vec3, b: Vec3, k: number, id: number): Vec4 {
  return [mix(a[0], b[0], k), mix(a[1], b[1], k), mix(a[2], b[2], k), id]
}

export function angelHalo(m: Mesh, q: AvatarPose, head: Transform3, transparent: boolean, light?: ItemLight): void {
  // Follow the ear plane in head coordinates, allowing for the tallest exposed
  // pinna and the extra lift at profile. The core and its glow bob together.
  const y = 81 - 19 * smooth(0, 45, abs(q.yaw)) - 22 * q.hype + 5 * sin(q.time * tau * 0.4)
  const tilt = 0.115 * sin(q.yaw * rad)
  const point = (a: number, r: number, h: number): Vec3 =>
    head([r * sin(a), y + h + r * (0.183 * cos(a) - tilt * sin(a)), 0.92 * r * cos(a)])
  const n = effectiveSegs(m, 112, 40)
  if (transparent) {
    m.grid(n, effectiveSegs(m, 28, 12), (u, v) => {
      const b = tau * v
      m.point(point(tau * u, 126 + 30 * cos(b), 30 * sin(b)), [u, v], [1, 0.65, 0.09, 29], [1, 0, 0, 0])
    })
    return
  }
  // Reserve headroom only when a large gesture would crop the ring.
  const cy = point(0, 0, 0)[1]
  const extent = Math.hypot(point(0, 126, 0)[1] - cy, point(PI / 2, 126, 0)[1] - cy)
  m.frame[18] = 512 / (512 + max(0, extent + 30 - cy))
  const amber = dye('#ffa512', 22)
  light?.(head, [0, y, 0], 134, amber, 0.38 + 0.08 * sin(q.time * tau * 0.4))
  m.tube((u) => point(tau * u, 126, 0), 7.6, amber, n, 12)
  m.tube((u) => point(tau * u, 126, -0.5), 7.5, dye('#ffd23a', 22), n, 10)
  m.tube((u) => point(tau * u, 114, 1.8), 2.5, gold, n, 7)
  m.tube((u) => point(tau * u, 132, -4), 2.5, dye('#fff3c2', 22), n, 6)
}

export function demonHorns(m: Mesh, hat: Transform3, time: number, light?: ItemLight): void {
  for (const s of [-1, 1]) {
    // Sweep up in front of the fitted pinna, turning back only well above its root.
    const center = (v: number): Vec3 => [
      s * (62 + 41 * sin(v * 2.9) + 14 * v ** 5),
      286 - 174 * v,
      106 + 15 * sin(PI * v) - 60 * v ** 3
    ]
    let p: Vec3, across: Vec3, deep: Vec3
    const around = effectiveSegs(m, 28, 10)
    const point = (u: number, v: number, i: number, lift = 0, ember?: Vec4): void => {
      if (!i) {
        p = center(v)
        const [dx, dy, dz] = norm(sub(center(v + 0.001), center(v - 0.001)))
        across = norm([-dy, dx, 0])
        deep = norm([-dx * dz, -dy * dz, 1 - dz * dz])
      }
      const a = tau * u
      const band = (0.5 + 0.5 * cos(PI * 23 * v + 0.65 * sin(a))) ** 3
      const radius = smooth(0, 0.065, v) * (1 - v ** 1.32) * (35 - 7 * v + 3.6 * band + 0.64 * cos(13 * a))
      const rim = add(scale(across, (radius + lift) * cos(a)), scale(deep, (radius + lift) * sin(a)))
      const red = smooth(0.1, 1, v) * (0.69 + 0.22 * band) + 0.09 * band
      m.point(hat(add(p, rim)), [u, v], ember ?? tint(onyx, scarlet, red, 23))
    }
    m.grid(around, effectiveSegs(m, 96, 42), (u, v, i) => point(u, v, i))
    // Three glowing inlays follow alternate grooves (odd multiples of 1/23), flaring in turn up the horn.
    for (let j = 0; j < 3; j += 1) {
      const heat = (0.5 + 0.5 * cos(tau * (time * 0.5 - j / 3))) ** 2
      const ember = tint(garnet, honey, heat, 22)
      // Both horns pulse together. Cast between them in time with the groove nearest the brow.
      if (s < 0 && j === 0) light?.(hat, [0, 218, 115], 96, ember, 1.1)
      m.grid(around, 2, (u, v, i) => point(u, (5 + 4 * j + 0.8 * (v - 0.5)) / 23, i, 1 + sin(PI * v), ember))
    }
  }
}

// The roots stay fixed on the shoulder blades. Outer joints move in depth
// as well as height, lagging the shoulder beat progressively toward the tips.
// wingFlap (motion rows) raises and spreads the tips on top of the idle beat, or droops them when negative.
function wingFrame(q: AvatarPose, body: BodyTransform, side: number): Transform3 {
  const dorsal = packFrame(body)
  const phase = q.time * tau * 0.4
  const flap = wingFlap(q)
  return ([x, y, z]) => {
    const t = smooth(132, 463, x)
    const lift = sin(phase - 1.1 * t) + 0.32 * q.breath
    const beat = t * t * flap
    return dorsal([side * (x + 8 * t * lift + 24 * beat), y - 535 - 21 * t * lift - 60 * beat, 116 + z - 90 * t + 42 * t * cos(phase - t)])
  }
}

const primaries: readonly Vec2[] = [
  [432, 141], [458, 225], [460, 302], [450, 380], [428, 458],
  [400, 528], [362, 593], [313, 649], [257, 686]
]
const secondaries: readonly Vec2[] = [
  [346, 241], [368, 305], [365, 370], [352, 429],
  [331, 485], [303, 538], [266, 578], [228, 614]
]
const coverts: readonly Vec2[] = [
  [281, 309], [293, 365], [290, 413], [272, 459], [254, 506], [217, 550]
]

function plume(m: Mesh, xf: Transform3, layer: number, t: number, tip: Vec2): void {
  const x = 177 - 23 * layer - 38 * t
  const y = 370 + 36 * layer + (197 - 33 * layer) * t
  const dx = tip[0] - x
  const dy = tip[1] - y
  const length = Math.hypot(dx, dy)
  const bow = (55 - 15 * layer) * (1 - t * 0.8)
  const z = 26 * layer - 38 * t
  const w = 47 - 7 * layer
  // Closed lenticular sections with a bent shaft and unequal vane widths.
  m.grid(effectiveSegs(m, 16, 8), effectiveSegs(m, 21, 9), (u, v) => {
    const b = tau * u
    const lobe = sin(PI * v)
    const vane = cos(b)
    const width = w * lobe ** 0.68 * (1.1 - 0.27 * v)
    const offset = width * vane + bow * lobe
    const crown = (11 + 3 * (1 - abs(vane))) * sin(b) * lobe ** 0.56
    const p: Vec3 = [
      x + dx * v - offset * dy / length,
      y + dy * v + offset * dx / length,
      z + crown + 15 * lobe + 13 * v ** 4
    ]
    const edge = 0.5 * vane ** 2 + 0.24 * (1 - v) + 0.42 * smooth(0.84, 1, v)
    m.point(xf(p), [vane, v], tint(ivory, honey, edge, 37))
  })
}

export function angelWings(m: Mesh, q: AvatarPose, _head: Transform3, body: BodyTransform): void {
  for (const s of [-1, 1]) {
    const xf = wingFrame(q, body, s)
    for (const [layer, row] of [primaries, secondaries, coverts].entries()) {
      row.forEach((tip, i) => plume(m, xf, layer, i / (row.length - 1), tip))
    }
    const arc = (t: number): Vec3 => xf([
      119 + 158 * t - 12 * sin(PI * t), 548 - 191 * t, 53 + 18 * sin(PI * t)
    ])
    m.tube(arc, (t) => 31 * (1 - t ** 2), dye('#fff1d9', 23), 32, 12)
    m.tube((t) => add(arc(t), [0, 0, 30 * (1 - t ** 2)]), (t) => 5 * (1 - t ** 2), gold, 26, 8)
  }
}

// Cubic controls, tip, nominal half-width and lift at profile. Spread the far
// plumes above and below the muzzle as the head turns across the fan.
// Multi-thickness ray fan: 4 bold thick hero rays interwoven with
// medium plumes and finer glowing accent wisps sweeping wide outside the square box.
const lightCurves = [
  [336, 286, 405, 86, 610, -68, 136, 0],   // Hero thick upper arch ray
  [348, 294, 520, 148, 690, 26, 48, 12],   // Fine accent wisp
  [318, 342, 540, 224, 738, 138, 126, 26], // Hero thick upper-mid main ray
  [322, 366, 535, 318, 705, 258, 48, 44],  // Delicate inner filament ray
  [334, 404, 550, 420, 742, 388, 118, 56], // Hero thick mid sweeping ray
  [350, 456, 520, 502, 688, 540, 46, -54], // Fine trailing wisp
  [364, 506, 506, 646, 622, 764, 108, -28],// Bold thick lower cascading ray
  [346, 574, 388, 722, 476, 876, 52, 0]    // Soft lower tail wisp
] as const

const filament = dye('#fff9e6', 22)
const veil = dye('#fffbed', 29)

// Tuck each ray root behind the back silhouette so thick beams emerge
// organically from staggered points behind the shoulders without any visible arc.
function lightRoot(t: number, near: number): Vec3 {
  const tuck = near * (34 + 92 * (1 - t) ** 2)
  return [118 + 34 * t + 14 * sin(PI * t) - tuck, 406 + 262 * t, -4 - 44 * t]
}

function lightStream(
  m: Mesh, xf: Transform3, root: Vec3, curve: typeof lightCurves[number],
  far: number, phase: number, seed: number, glass: boolean
): void {
  const [ax, ay, bx, by, x, y, span, lift] = curve
  const rise = lift * far
  // Hold the cross-section fixed through the bend. The cascading pair first
  // sweeps up, so limit its tilt to avoid folding the veil across the root.
  const [dx, dy] = sub(xf([x, y - rise, root[2] - 56]), xf(root))
  const across = norm([max(-dy, -0.51 * abs(dx)), dx, 0])
  const flow: Vec4 = [phase, seed, 0, 1]
  // End the opaque filament before the veil dissolves into individual wisps.
  const length = glass ? 1 : 2 / 3
  let p: Vec3, width: number
  m.grid(2, effectiveSegs(m, 72 * length, 36 * length), (u, v, i) => {
    const t = v * length
    if (!i) {
      const r = 1 - t
      const a = 3 * r * r * t
      const b = 3 * r * t * t
      const wind = 16 * sin(3 * phase - 7 * t + seed) + 8 * cos(5 * phase - 13 * t + seed * 1.7)
      const center = xf([
        root[0] * r ** 3 + a * ax + b * bx + x * t ** 3,
        root[1] * r ** 3 + a * ay + b * (by - rise) + (y - rise) * t ** 3,
        root[2] - t * (56 + 28 * sin(phase * 2 - 5 * t + seed))
      ])
      p = add(center, scale(across, t * wind))
      if (!glass) p[2] -= 48 // Keep the cores behind overlapping veils at the bends.
      width = glass
        ? 1.7 * span * (0.22 + 0.89 * sin(PI * t) - 0.12 * t)
        : span * (span > 95 ? 0.068 : 0.044) * (1 - smooth(0.19, length, t))
      flow[2] = width
    }
    const offset = (2 * u - 1) * width
    m.point(add(p, scale(across, offset)), [offset, t], glass ? veil : filament, flow)
  })
}

export function angelLightWings(m: Mesh, q: AvatarPose, body: BodyTransform, glass: boolean): void {
  const dorsal = packFrame(body)
  const phase = Number.isFinite(q.time) ? tau * (q.time % 10) / 10 : 0
  for (const side of [-1, 1]) {
    // Open the far fan at profile without pulling the ridge away from the back.
    const near = smooth(0, 80, -side * q.yaw)
    const far = smooth(12, 75, side * q.yaw)
    const spread = 133 * far - 31 * near - 38 * smooth(5, 22, abs(q.follow))
    const flap = wingFlap(q)
    const xf: Transform3 = ([x, y, z]) => {
      const tip = smooth(225, 465, x)
      return dorsal([side * (x + (spread + 24 * flap) * tip), y - 535 - 60 * flap * tip * tip, z])
    }
    lightCurves.forEach((curve, i) => {
      const root = lightRoot((i + 0.5) / lightCurves.length, near)
      lightStream(m, xf, root, curve, far, phase, i * 1.27 + side * 1.11, glass)
    })
  }
}

const fingers: readonly Vec2[] = [[460, 431], [428, 536], [363, 612], [264, 669], [119, 574]]

function batFan(m: Mesh, xf: Transform3, phase: number): void {
  const wrist: Vec2 = [305, 223]
  const finger = (tip: Vec2, t: number, i: number): Vec3 => {
    const arch = sin(PI * t)
    return [
      mix(wrist[0], tip[0], t) + (i === 0 ? 47 : 24 - i * 11) * arch,
      mix(wrist[1], tip[1], t) - (i === 0 ? 36 : 11) * arch,
      15 + t * (i * 6 - 28) + 17 * arch
    ]
  }
  for (const [i, tip] of fingers.entries()) {
    const rib = (v: number): Vec3 => finger(tip, v, i)
    const next = fingers[i + 1]
    if (next) {
      m.grid(18, 26, (u, v) => {
        const channel = sin(PI * u)
        const t = v - (i === 0 ? 0.31 : 0.19) * channel * v ** 3
        const p = add(scale(rib(t), 1 - u), scale(finger(next, t, i + 1), u))
        p[2] -= channel * t * (24 + 9 * sin(phase - 3 * v + i)) + 1.6 * sin(5 * PI * u) * t
        const red = channel ** 0.55 * (0.43 + 0.57 * sin(t * 2.7)) + 0.14 * v
        m.point(xf(p), [u * 13, v * 41], tint(onyx, garnet, red, 16))
      })
    }
    const arm = i === fingers.length - 1
    const width = arm ? 19 : i === 0 ? 13 : 8
    m.tube((t) => xf(rib(t)), (t) => width * (1 - (arm ? 0.25 : 1) * t ** 1.45), spar, 29, 12)
    m.oval(rib(0.45), [width * 0.91, width * 1.15, width * 0.91], spar, xf, 7)
  }
  m.oval([305, 223, 15], [21, 22, 19], leather, xf, 12)
  m.tube((t) => xf([303 + 24 * t ** 2, 217 - 62 * t, 15 + 22 * t]), (t) => 14 * (1 - t), talon, 18, 10)
}

export function demonWings(m: Mesh, q: AvatarPose, _head: Transform3, body: BodyTransform): void {
  for (const s of [-1, 1]) batFan(m, wingFrame(q, body, s), q.time * tau * 0.4)
}

export function demonCollar(m: Mesh, q: AvatarPose, head: Transform3, body: BodyTransform, light?: ItemLight): void {
  const { W, D } = neckFit(q, head, body)
  const band = (a: number, h: number, z: number): Vec3 =>
    W(a, 590 + 26 * cos(a) + D * smooth(0.42, 1, cos(a)) + h, 7 + 6 * cos(a) ** 2 + z)
  m.grid(96, 12, (u, v) => {
    m.point(band(tau * u, 46 * v - 23, 4 * sin(v * PI)), [u * 154, v * 9], leather)
  })
  for (const h of [-22, 22]) {
    m.tube((u) => band(tau * u, h, 0), 4, leather, 88, 7)
    m.tube((u) => band(tau * u, h * 0.76, 3), 1.7, dye('#a8203a', 16), 88, 5)
  }
  for (let i = -5; i <= 5; i++) {
    const a = 0.269 * i
    const xf = patchFrame(band(a, 0, 5), sub(band(a + 0.01, 0, 5), band(a - 0.01, 0, 5)),
      sub(band(a, 2, 5), band(a, -2, 5)), band(a, 0, -18))
    if (!i) {
      for (const [r, z, mat] of [[33, 3, talon], [27, 8, steel], [21, 12, fire]] as const) {
        m.oval([0, 4, z], [r, r * 1.24, 9], mat, xf, 14)
      }
      light?.(xf, [0, 4, 19], 41, fire, 0.92 + 0.26 * sin(q.time * tau * 0.4))
      m.oval([0, 4, 19], [14, 18, 9], dye('#c40628', 20), xf, 6)
      m.oval([-5, -2, 27], [4, 5, 1], dye('#ffb596', 22), xf, 5)
    } else {
      m.oval([0, 0, 0], [15, 15, 5], talon, xf, 8)
      m.tube((t) => xf([Math.sign(i) * 10 * t, 12 * t, 2 + 35 * t]), (t) => 12 * (1 - t), steel, 6, 12)
    }
  }
}

export const celestialItems = {
  'angel-halo': { glass: true, draw: (c) => { angelHalo(c.m, c.q, c.head, c.glass, lightOf(c)) } },
  'demon-horns': { draw: (c) => { demonHorns(c.m, hatFrame(c), c.q.time, lightOf(c)) } },
  'angel-wings': { draw: (c) => { angelWings(c.m, c.q, c.head, c.body) } },
  'angel-light-wings': { glass: true, draw: (c) => { angelLightWings(c.m, c.q, c.body, c.glass) } },
  'demon-wings': { draw: (c) => { demonWings(c.m, c.q, c.head, c.body) } },
  'demon-collar': { draw: (c) => { demonCollar(c.m, c.q, c.head, c.body, lightOf(c)) } },
  'demon-wings-collar': {
    draw: (c) => {
      demonWings(c.m, c.q, c.head, c.body)
      demonCollar(c.m, c.q, c.head, c.body, lightOf(c))
    }
  }
} satisfies ItemDrawers
