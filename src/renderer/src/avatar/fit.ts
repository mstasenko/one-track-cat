import { abs, add, cos, cross, max, min, norm, PI, profile, rotate, scale, sin, smooth, sqrt, sub, tau } from './mesh'
import { chest } from './profiles'
import { avatarItemEarsFree, avatarItemFit, avatarItemOnFace } from '@shared/avatar-items'
import type { AvatarGlasses, AvatarHat, AvatarNeckwear } from '@shared/avatar-types'
import type { AvatarPose, BodyTransform, ItemContext, ItemDraw, Transform3, Vec2, Vec3 } from './types'

export const clamp = (value: number, lo: number, hi: number): number => max(lo, min(hi, value))

/**
 * A soft bound: value unchanged while it stays at least |knee| inside bound, on the side the sign of knee points to,
 * and past that tanh eases it ever closer to bound without passing it. Speed and acceleration stay continuous, so a
 * path that would cross the bound rounds off short of it instead of gliding flat along it.
 */
export function softLimit(value: number, bound: number, knee: number): number {
  const inner = bound + knee
  return (value - inner) * knee >= 0 ? value : inner + knee * Math.tanh((value - inner) / knee)
}

const finite = (value: number): number => (Number.isFinite(value) ? value : 0)

export const isFloating = (hat: AvatarHat): boolean => avatarItemFit(hat) === 'floating'
export const isPack = (neckwear: AvatarNeckwear): boolean => avatarItemFit(neckwear) === 'pack'
export const isFittedHat = (hat: AvatarHat): boolean => avatarItemFit(hat) === 'fitted'

const HAT_BAND: Vec2 = [110, 268]

/**
 * Rotation by deg degrees in the x-y plane about (px, py), written as offsets so that at rest (c = 1, s = 0)
 * every vertex stays bit-identical: shipped items keep their exact geometry when no motion runs.
 */
export function swing(deg: number, px: number, py: number): (x: number, y: number) => Vec2 {
  const a = finite(deg) * PI / 180
  const c = cos(a) - 1
  const s = sin(a)
  return (x, y) => [x + (x - px) * c - (y - py) * s, y + (x - px) * s + (y - py) * c]
}

// Wigs are worn hats in the catalogue, but hair does not tip or hop off the head like a hat.
const wigs = new Set<AvatarHat>(['circus-rainbow-wig', 'circus-puff-wig', 'circus-bald-cap'])

/**
 * How far a hat follows the hat channels, [tilt, lift]: a small perched hat tips and hops in full; a brim tilts less
 * (its edge meets the ear tips) and bobs more; a floating hat bobs most; knit and cloth caps and wigs hug the head,
 * so they only lean a little and never lift (a lifted beanie or wig shows the scalp under it as a rigid lid).
 */
export function hatMotionScale(hat: AvatarHat): readonly [number, number] {
  if (wigs.has(hat)) return [0.2, 0]
  const fit = avatarItemFit(hat)
  if (fit === 'fitted') return [0.25, 0]
  if (fit === 'brim') return [0.6, 1.2]
  if (fit === 'floating') return [0.5, 1.5]
  return [1, 1]
}

/**
 * Worn-hat frame of every hat: rides the head, lags a roll, squashes towards the crown on a bounce, and takes the
 * motion channels hatTilt (degrees) and hatBob (lift), scaled by hatMotionScale. The tilt pivots on the band edge on
 * the low side, so the other side lifts off instead of both sinking into the fur. A yawn throws the head back to the
 * top of the canvas, so the hat holds still through it and tall hats (antlers) stay in the frame.
 */
export function hatFrame({ q, head }: Pick<ItemContext, 'q' | 'head'>): Transform3 {
  const bounce = q.bounce * 3
  const [tiltScale, liftScale] = hatMotionScale(q.hat)
  const still = 1 - (q.yawn ?? 0)
  const tilt = still * tiltScale * clamp(finite(q.hatTilt ?? 0), -12, 12)
  const lift = still * 9 * liftScale * clamp(finite(q.hatBob ?? 0), -0.5, 1)
  const turn = swing(tilt, Math.sign(tilt) * HAT_BAND[0], HAT_BAND[1])
  return ([x, y, z]) => {
    const [tx, ty] = turn(x, y)
    return head([tx + q.roll * 0.25, ty - lift - bounce * (290 - y) * 0.004, z])
  }
}

/** An opaque hat item drawn in the worn-hat frame. */
export const hatItem = (draw: (c: ItemContext, hat: Transform3) => void): ItemDraw => ({ draw: (c) => { draw(c, hatFrame(c)) } })

/** The neckwear motion channel clothSway in degrees, clamped to what hanging cloth can swing. */
export const clothSway = (q: AvatarPose): number => clamp(finite(q.clothSway ?? 0), -15, 15)

/** The wing motion channel wingFlap: 1 raises the tips about 60 units, -1 droops them as far. */
export const wingFlap = (q: AvatarPose): number => clamp(finite(q.wingFlap ?? 0), -1, 1.5)

/** Knot frame at the throat for bows, ties and scarf ends; clothSway swings them about the knot. */
export function knotFrame({ q, body }: ItemContext): Transform3 {
  const bounce = q.bounce * 3
  const sway = swing(clothSway(q), 0, 0)
  return ([x0, y0, z]) => {
    const [x, y] = sway(x0, y0)
    return body([x + q.follow * 0.66, y + 586 - bounce + x * q.roll * 0.004, z + 174 + abs(q.bounce) * 3])
  }
}

/** Whether a worn hat folds the ears down (today's behaviour for caps that really cover the ears). */
export const tucksEars = (hat: AvatarHat): boolean => hat !== 'none' && !isFloating(hat) && !avatarItemEarsFree(hat)

/** Whether nothing rests on the brow and temples: no glasses, or a face piece worn below the eyes. */
export const browBare = (glasses: AvatarGlasses): boolean => glasses === 'none' || avatarItemOnFace(glasses)

/** Whether the glasses are an eye patch (goggles.ts patch): it covers the right eye, which stays closed under it. */
export const patchesEye = (glasses: AvatarGlasses): boolean => glasses.endsWith('-patch')

/** Rest point of an attached pet in avatar space; drone-event.ts roams leave from and return to it. */
export const COMPANION_REST: Vec3 = [865, 220, 64]
/** Companions are modelled about 0.16 of the head wide; drawn 1.6 times that, they read as props, not specks. */
export const COMPANION_SCALE = 1.6
/** A roaming companion (SoloDroneOverlay, drone-roam-export) is a sprite of its own 1024-unit canvas, this fraction of
 * the overlay high. */
export const SOLO_DRONE_FRACTION = 0.34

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
    return { center, theta, xf: (p) => add(center, spin(scale(p, COMPANION_SCALE / SOLO_DRONE_FRACTION))) }
  }
  // The rest point sits 40 units in from the top-right corner towards the head, and motion rows may travel 40 x 30
  // units from it: a companion at COMPANION_SCALE is a quarter of the head wide, and an offset under 10 units moved
  // it by less than a pixel row of its own outline.
  const xd = clamp(finite(q.droneX), -40, 40)
  const yd = clamp(finite(q.droneY), -30, 30)
  const zd = clamp(finite(q.droneZ), -30, 30)
  const raw = body([COMPANION_REST[0] - 512 + xd, COMPANION_REST[1] + yd, COMPANION_REST[2] + zd], 230, true)
  const minX = 825 + 24 * smooth(-10, 35, q.yaw)
  const offset = q.droneOffset
  // x 898 keeps the widest companion at COMPANION_SCALE, through its whole animation, inside the 1024-unit frame, and
  // y 136 the tallest (about 114 units above its centre). Both bounds apply after the flyby offset: a turned head raises
  // the rest point before the lift is added. The top bound is soft over its last 16 units: most flybys lift past the
  // room above the rest, and a hard bound held them flat along it for up to 1.6 s. Near x 898 the loop's lobe is
  // already eased into FLYBY_RIGHT_ROOM (drone-event.ts), so that bound stays hard.
  const center: Vec3 = [
    min(clamp(raw[0], minX, 898) + (offset ? finite(offset[0]) : 0), 898),
    softLimit(clamp(raw[1] - 58 * smooth(20, 74, q.yaw), 125, 250) + (offset ? finite(offset[1]) : 0), 136, 16),
    raw[2] + (offset ? finite(offset[2]) : 0)
  ]
  const spin = rotate(
    -0.12 + (bank ? finite(bank[0]) : 0),
    0.045 + (bank ? finite(bank[1]) : 0),
    -0.035 + 0.001 * xd + (bank ? finite(bank[2]) : 0)
  )
  return { center, theta, xf: (p) => add(center, spin(scale(p, COMPANION_SCALE))) }
}

/** Optical mount correcting 3/4 parallax, side eye clearance, and paw-cover whisker lift. */
export function opticalTransform(q: AvatarPose, head: Transform3, slides = false): Transform3 {
  const side = smooth(45, 78, abs(q.yaw))
  const shift = -Math.sign(q.yaw) * 14 * smooth(10, 35, abs(q.yaw)) * (1 - side)
  const cover = q.coverMouth ?? 0
  // Loose frames (lenses.ts) slip 12 units down and out along the nose on a deep nod and ride back up as the head
  // lifts; strapped goggles and visors stay put.
  const slip = slides ? 12 * smooth(3.5, 7, finite(q.pitch)) : 0
  return ([x, y, z]) => head([
    x + shift * smooth(105, 45, abs(x)),
    y + 2 * q.bounce - 15 * cover + slip,
    z + 16 * side * smooth(123, 150, abs(x)) * smooth(94, 164, z) + 0.35 * slip
  ])
}

/** Dorsal pack transform where local -z faces outward behind the cat. A worn pack passes the bounce channel: it
 * rises 10 units per unit less than the body and swings out from the back, so a hop shows the load. */
export function packFrame(body: BodyTransform, bounce = 0): Transform3 {
  const lag = clamp(finite(bounce), -2, 2)
  return ([x, y, z]) => body([
    x,
    554 + 0.98 * y - 0.2 * z + 10 * lag,
    -257 + 0.2 * y + 0.98 * z - 6 * abs(lag)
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

/**
 * Chest sampler P of a cloth end that hangs `length` units down from (px, py), a tie blade, scarf tail or bib:
 * clothSway swings its x-y coordinates about that point, by a share that grows from 0 at the top to the full angle
 * at the end, so the cloth bends while its top stays sewn to the band. At rest it is P itself.
 */
export function hangingP(q: AvatarPose, P: NeckFit['P'], px: number, py: number, length: number): NeckFit['P'] {
  const deg = clothSway(q)
  if (deg === 0) return P
  return (x, y, d) => {
    const [sx, sy] = swing(deg * clamp((y - py) / length, 0, 1), px, py)(x, y)
    return P(sx, sy, d)
  }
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
