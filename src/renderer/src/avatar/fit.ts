import { abs, add, cos, cross, max, min, norm, PI, profile, rotate, scale, sin, smooth, sqrt, sub, tau } from './mesh'
import { chest } from './profiles'
import type { AvatarGlasses, AvatarHat, AvatarNeckwear } from '@shared/avatar-types'
import type { AvatarPose, BodyTransform, Transform3, Vec3 } from './types'

export const clamp = (value: number, lo: number, hi: number): number => max(lo, min(hi, value))

const finite = (value: number): number => (Number.isFinite(value) ? value : 0)

const floatingHats: ReadonlySet<AvatarHat> = new Set([
  'stray-b12',
  'stray-sentinel',
  'angel-halo',
  'wizard-snitch'
])

const packNeckwear: ReadonlySet<AvatarNeckwear> = new Set([
  'stray-harness',
  'stray-defluxor',
  'angel-wings',
  'angel-light-wings',
  'demon-wings',
  'demon-wings-collar'
])

const fittedHats: ReadonlySet<AvatarHat> = new Set([
  'demon-horns',
  'beanie',
  'cap',
  'stray-paperbag',
  'stray-momo-hat',
  'wizard-beanie-gryffindor',
  'wizard-beanie-slytherin',
  'wizard-beanie-ravenclaw',
  'wizard-beanie-hufflepuff',
  'wizard-diadem'
])

const eyewearIds: ReadonlySet<AvatarGlasses> = new Set([
  'stray-visor',
  'stray-doc-goggles',
  'wizard-spectrespecs',
  'wizard-goggles'
])

export const isFloating = (hat: AvatarHat): boolean => floatingHats.has(hat)
export const isPack = (neckwear: AvatarNeckwear): boolean => packNeckwear.has(neckwear)
export const isFittedHat = (hat: AvatarHat): boolean => fittedHats.has(hat)
export const isNewEyewear = (glasses: AvatarGlasses): boolean => eyewearIds.has(glasses)

export interface FloatingFrame {
  center: Vec3
  theta: number
  xf: Transform3
}

/** Shared bounded right-side companion anchor and local cant frame. */
export function floatingFrame(q: AvatarPose, body: BodyTransform): FloatingFrame {
  const bank = q.droneBank
  const t = finite(q.time)
  const theta = tau * (((t % 10) + 10) % 10) / 10
  if (q.soloDrone) {
    const center: Vec3 = [512, 512, 40]
    const spin = rotate(
      -0.12 + (bank ? finite(bank[0]) : 0),
      0.045 + (bank ? finite(bank[1]) : 0),
      -0.035 + (bank ? finite(bank[2]) : 0)
    )
    return { center, theta, xf: (p) => add(center, spin(scale(p, 3))) }
  }
  const xd = clamp(finite(q.droneX), -13, 13)
  const yd = clamp(finite(q.droneY), -12, 12)
  const zd = clamp(finite(q.droneZ), -18, 18)
  const raw = body([389 + xd, 202 + yd, 64 + zd], 230, true)
  const minX = 892 + 24 * smooth(-10, 35, q.yaw)
  const offset = q.droneOffset
  const center: Vec3 = [
    clamp(raw[0], minX, 937) + (offset ? finite(offset[0]) : 0),
    clamp(raw[1] - 58 * smooth(20, 74, q.yaw), 125, 212) + (offset ? finite(offset[1]) : 0),
    raw[2] + (offset ? finite(offset[2]) : 0)
  ]
  const spin = rotate(
    -0.12 + (bank ? finite(bank[0]) : 0),
    0.045 + (bank ? finite(bank[1]) : 0),
    -0.035 + 0.001 * xd + (bank ? finite(bank[2]) : 0)
  )
  return { center, theta, xf: (p) => add(center, spin(p)) }
}

/** Optical mount correcting 3/4 parallax, side eye clearance, and paw-cover whisker lift. */
export function opticalTransform(q: AvatarPose, head: Transform3): Transform3 {
  const side = smooth(45, 78, abs(q.yaw))
  const shift = -Math.sign(q.yaw) * 14 * smooth(10, 35, abs(q.yaw)) * (1 - side)
  const cover = q.coverMouth ?? 0
  return ([x, y, z]) => head([
    x + shift * smooth(105, 45, abs(x)),
    y + 2 * q.bounce - 15 * cover,
    z + 16 * side * smooth(123, 150, abs(x)) * smooth(94, 164, z)
  ])
}

/** Dorsal pack transform where local -z faces outward behind the cat. */
export function packFrame(body: BodyTransform): Transform3 {
  return ([x, y, z]) => body([
    x,
    554 + 0.98 * y - 0.2 * z,
    -257 + 0.2 * y + 0.98 * z
  ], 554)
}

export interface NeckFit {
  D: number
  L: number
  J: number
  W: (a: number, y: number, d: number) => Vec3
  P: (x: number, y: number, d: number) => Vec3
  Y: (a: number, f: number, tie: boolean) => number
  band: (a: number, f: number, tie: boolean) => Vec3
}

/** External chest cloth sampler (uses y directly without nape smoothing). */
export function neckFit(q: AvatarPose, head: Transform3, body: BodyTransform): NeckFit {
  const chin = head([0, 548 + 54 * q.open, 216 - 40 * q.open])[1]
  const chestFront = body([0, 585, 160])[1]
  const D = clamp(chin + 10 - chestFront, 0, 86)
  const L = 604 + D
  const J = min(681, L + 16)
  let lastY = Number.NaN
  let section: number[] = []
  const sample = (y: number): number[] => {
    if (y !== lastY) {
      section = profile(chest, y)
      lastY = y
    }
    return section
  }
  const W = (a: number, y: number, d: number): Vec3 => {
    const [w = 0, r = 0, c = 0] = sample(y)
    return body([(w + d) * sin(a), y, c + (r + d) * cos(a)])
  }
  const P = (x: number, y: number, d: number): Vec3 => {
    const [w = 0, r = 0, c = 0] = sample(y)
    const ratio = x / (w + d)
    return body([x, y, c + (r + d) * sqrt(max(0, 1 - ratio * ratio))])
  }
  const Y = (a: number, f: number, tie: boolean): number => {
    const sa = sin(a)
    const height = tie ? 16 : 48 - 30 * smooth(0.22, 0.58, sa * sa)
    return 583 + 12 * cos(a) + D * smooth(0.36, 0.93, cos(a)) + height * f
  }
  const band = (a: number, f: number, tie: boolean): Vec3 => {
    const lift = tie ? 0 : 9 * sin(PI * f) + 3 * sin(3 * a + 5 * f)
    return W(a, Y(a, f, tie), 25 + lift)
  }
  return { D, L, J, W, P, Y, band }
}

/** Outward orthonormal patch frame mounted once in world coordinates. */
export function patchFrame(center: Vec3, tx: Vec3, ty: Vec3, insideRef: Vec3): Transform3 {
  const u = norm(tx)
  const dot = ty[0] * u[0] + ty[1] * u[1] + ty[2] * u[2]
  const v = norm([ty[0] - dot * u[0], ty[1] - dot * u[1], ty[2] - dot * u[2]])
  let n = norm(cross(u, v))
  const out = sub(center, insideRef)
  if (n[0] * out[0] + n[1] * out[1] + n[2] * out[2] < 0) n = [-n[0], -n[1], -n[2]]
  const right = norm(cross(v, n))
  return ([x, y, z]) => [
    center[0] + right[0] * x + v[0] * y + n[0] * z,
    center[1] + right[1] * x + v[1] * y + n[1] * z,
    center[2] + right[2] * x + v[2] * y + n[2] * z
  ]
}
