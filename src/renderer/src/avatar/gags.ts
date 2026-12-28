import { avatarCanvasExpansion } from '@shared/avatar-types'
import { emitExtendedGag, isExtendedGag } from './emotion-gags'
import { emitMemeGag, isMemeGag } from './meme-gags'
import { cos, max, min, mix, num, PI, rad, sin, smooth, sqrt, tau, type Mesh } from './mesh'
import { motionEnvelope } from './motions'
import { dye, emitTri, twinkle } from './tailoring'
import type { AvatarPose, Transform3, Vec2, Vec3, Vec4 } from './types'

export const MAX_GAG_TRIANGLES = 1200
const MAX_GAG_VERTS = 2400
const CLEARANCE_MARGIN = 14

export interface GagObstacleInput {
  headRanges: readonly (readonly [number, number])[]
  guardRange?: readonly [number, number]
}

const dropGem = dye('#32bdf4', 'gem')
const pureGlow = dye('#ffffff', 'glow')
const bangGlow = dye('#ffdf32', 'glow')
const plumBack = dye('#23142e', 'matte')
const cyanGlow = dye('#59eaff', 'glow')
const deepBack = dye('#162436', 'matte')
const veinEnamel = dye('#ff253c', 'enamel')
const veinGlow = dye('#ff9a76', 'glow')
const veinBack = dye('#2b0914', 'matte')
const starGold = dye('#ffd43b', 'glow')
const starCream = dye('#fff5b0', 'sparkle')
const starCoral = dye('#ff8272', 'glow')
const starBack = dye('#261831', 'matte')

export interface ObstacleCloud {
  xs: Float32Array
  ys: Float32Array
  count: number
  eyes: readonly [Vec3, Vec3]
  left: number
  right: number
  top: number
  bottom: number
}

function appendHeadRangeObstacles(
  V: Float32Array, ranges: readonly (readonly [number, number])[], loft: number,
  xs: Float32Array, ys: Float32Array
): number {
  let count = 0
  for (const [a, b] of ranges) {
    for (let i = a; i < b; i += 1) {
      const k = i * 16
      const py = num(V, k + 1)
      if (py > 560) continue
      const px = num(V, k)
      xs[count] = px
      ys[count] = py
      count += 1
      const id = num(V, k + 11)
      if (id !== 0 && id !== 28) continue
      const dx = num(V, k + 12), dy = num(V, k + 13), dz = num(V, k + 14)
      const lift = Math.hypot(dx, dy, dz) * loft
      if (lift <= 0.2) continue
      xs[count] = px + num(V, k + 3) * lift + dx * 0.67
      ys[count] = py + num(V, k + 4) * lift + dy * 0.67
      count += 1
    }
  }
  return count
}

function appendGuardObstacles(
  V: Float32Array, guardRange: readonly [number, number] | undefined,
  xs: Float32Array, ys: Float32Array, startCount: number
): number {
  if (!guardRange) return startCount
  let count = startCount
  for (let i = guardRange[0]; i < guardRange[1]; i += 1) {
    const k = i * 16
    if (V[k + 11] === 8 && num(V, k + 7) < 510 && num(V, k + 1) < 560) {
      xs[count] = num(V, k)
      ys[count] = num(V, k + 1)
      count += 1
    }
  }
  return count
}

function collectObstacles(m: Mesh, q: AvatarPose, head: Transform3, input: GagObstacleInput): ObstacleCloud {
  let cap = 0
  for (const [a, b] of input.headRanges) cap += max(0, b - a) * 2
  if (input.guardRange) cap += max(0, input.guardRange[1] - input.guardRange[0])
  const xs = new Float32Array(cap)
  const ys = new Float32Array(cap)
  const loft = 0.57 + 0.24 * max(0, num(m.frame, 3))
  const headCount = appendHeadRangeObstacles(m.vertices, input.headRanges, loft, xs, ys)
  const count = appendGuardObstacles(m.vertices, input.guardRange, xs, ys, headCount)
  const eyes: [Vec3, Vec3] = [head([-82, 365, 200]), head([82, 365, 200])]
  if (q.thumbnailFrame) {
    return { xs, ys, count, eyes, left: -240, right: 1264, top: -200, bottom: 980 }
  }
  const { xPad, topPad } = avatarCanvasExpansion(q.neckwear)
  const cx = num(m.frame, 16) || 512, cy = num(m.frame, 17) || 512, fz = max(0.25, num(m.frame, 18) || 1)
  return {
    xs, ys, count, eyes,
    left: cx + (-1024 * xPad + 14 - 512) / fz - 22,
    right: cx + (1024 * (1 + xPad) - 14 - 512) / fz + 22,
    top: cy + (-1024 * topPad + 14 - 512) / fz - 22,
    bottom: cy + (1010 - 512) / fz
  }
}

function overlapsEyes(eyes: readonly [Vec3, Vec3], x0: number, x1: number, y0: number, y1: number): boolean {
  for (const e of eyes) {
    if (x1 > e[0] - 44 && x0 < e[0] + 44 && y1 > e[1] - 38 && y0 < e[1] + 38) return true
  }
  return false
}

export interface AnchorFit {
  ax: number
  ay: number
  scale: number
  secondary: boolean
}

export function fitSideAnchor(
  cloud: ObstacleCloud, center: Vec3, side: number,
  offX: number, offY: number, halfW: number, topExt: number, botExt: number, peakScale: number
): AnchorFit | null {
  for (const [factor, secondary] of [[1, true], [0.75, false]] as const) {
    const s = factor * peakScale
    const hw = halfW * s, te = topExt * s, be = botExt * s
    const ay = max(cloud.top + te, min(cloud.bottom - be, center[1] + offY))
    if (ay - te < cloud.top - 1 || ay + be > cloud.bottom + 1) continue
    const yLo = ay - te - CLEARANCE_MARGIN
    const yHi = ay + be + CLEARANCE_MARGIN
    let ax = center[0] + side * offX
    for (let i = 0; i < cloud.count; i += 1) {
      const oy = cloud.ys[i] ?? 0
      if (oy < yLo || oy > yHi) continue
      const ox = cloud.xs[i] ?? 0
      if (side < 0 && ox <= center[0] + 80) ax = min(ax, ox - CLEARANCE_MARGIN - hw)
      else if (side > 0 && ox >= center[0] - 80) ax = max(ax, ox + CLEARANCE_MARGIN + hw)
    }
    if (ax - hw < cloud.left || ax + hw > cloud.right) continue
    if (overlapsEyes(cloud.eyes, ax - hw, ax + hw, ay - te, ay + be)) continue
    return { ax, ay, scale: factor, secondary }
  }
  return null
}

export function makeGagFrame(anchor: Vec3, rollDeg: number, scale: number): Transform3 {
  const r = max(-8, min(8, rollDeg)) * rad
  const cr = cos(r), sr = sin(r)
  return ([x, y, z]) => [
    anchor[0] + scale * (x * cr - y * sr),
    anchor[1] + scale * (x * sr + y * cr),
    anchor[2] + scale * z
  ]
}

export function cubic2(a: Vec2, b: Vec2, c: Vec2, d: Vec2, t: number): Vec2 {
  const r = 1 - t
  const k0 = r * r * r, k1 = 3 * r * r * t, k2 = 3 * r * t * t, k3 = t * t * t
  return [
    k0 * a[0] + k1 * b[0] + k2 * c[0] + k3 * d[0],
    k0 * a[1] + k1 * b[1] + k2 * c[1] + k3 * d[1]
  ]
}

function drawDrop(m: Mesh, xf: Transform3): void {
  m.grid(24, 18, (u, v) => {
    const r = 52 * v * sqrt(max(0, 1 - v))
    m.point(xf([r * sin(tau * u), 82 * v - 41, 0.72 * r * cos(tau * u)]), [u, v], dropGem)
  }, false, [12, 9])
  m.oval([-7, -7, 13], [4, 9, 3], pureGlow, xf, 8)
}

function drawBang(m: Mesh, xf: Transform3, side: number, secondary: boolean): void {
  m.tube((t) => xf([0, mix(-43, 13, t), -5]), (t) => 16.5 - 6 * t, plumBack, 10, 10)
  m.oval([0, 35, -5], [14.5, 14.5, 5], plumBack, xf, 7)
  m.tube((t) => xf([0, mix(-40, 10, t), 2]), (t) => 13 - 6 * t, bangGlow, 12, 10)
  m.oval([0, 35, 2], [11, 11, 9], bangGlow, xf, 8)
  if (!secondary) return
  for (const ang of [-0.46, 0.22]) {
    const dx = side * cos(ang), dy = sin(ang)
    m.tube(
      (t) => xf([dx * mix(23, 39, t), -14 + dy * mix(23, 39, t), 1]),
      (t) => 4.2 * (1 - 0.65 * t), bangGlow, 4, 6
    )
  }
}

function questionPoint(t: number): Vec2 {
  return t < 0.62
    ? cubic2([-24, -19], [-23, -57], [34, -52], [23, -19], t / 0.62)
    : cubic2([23, -19], [17, -4], [0, -7], [0, 10], (t - 0.62) / 0.38)
}

function drawQuestion(m: Mesh, xf: Transform3): void {
  m.tube((t) => { const [x, y] = questionPoint(t); return xf([x, y, -5]) }, 11.5, deepBack, 20, 8)
  m.oval([0, 35, -5], [14, 14, 5], deepBack, xf, 6)
  m.tube((t) => { const [x, y] = questionPoint(t); return xf([x, y, 2]) }, 8.5, cyanGlow, 24, 10)
  m.oval([0, 35, 2], [10.5, 10.5, 8.5], cyanGlow, xf, 7)
}

function quadArc(sx: number, sy: number, t: number): Vec2 {
  const r = 1 - t
  return [
    sx * (r * r * 9 + 2 * r * t * 7 + t * t * 35),
    sy * (r * r * 35 + 2 * r * t * 7 + t * t * 9)
  ]
}

function drawVein(m: Mesh, xf: Transform3): void {
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      m.tube((t) => { const [x, y] = quadArc(sx, sy, t); return xf([x, y, -4]) }, 7.8, veinBack, 8, 6)
      m.tube((t) => { const [x, y] = quadArc(sx, sy, t); return xf([x, y, 2]) }, 5.5, veinEnamel, 10, 7)
      m.tube((t) => { const [x, y] = quadArc(sx, sy, t); return xf([x, y, 6]) }, 2.1, veinGlow, 7, 4)
    }
  }
}

export function drawFacetedStar(m: Mesh, xf: Transform3, r: number, mat: Vec4, withBack: boolean): void {
  if (withBack) twinkle(m, (p) => xf([p[0], p[1], p[2] - 4]), [0, 0, 0], r * 1.18, starBack)
  const w = 0.24 * r
  const ring: readonly Vec2[] = [
    [0, -r], [w, -w], [0.82 * r, 0], [w, w],
    [0, r], [-w, w], [-0.82 * r, 0], [-w, -w]
  ]
  const tip = xf([0, 0, 7])
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i] ?? [0, 0]
    const b = ring[(i + 1) % ring.length] ?? [0, 0]
    emitTri(m, tip, xf([a[0], a[1], 0]), xf([b[0], b[1], 0]), [0.5, 0.5], [0, 1], [1, 1], mat)
  }
}

function emitStarsGag(
  m: Mesh, q: AvatarPose, cloud: ObstacleCloud, center: Vec3, baseZ: number, side: number, hasPet: boolean
): void {
  const u = q.gagU ?? 0.35
  const rawSize = min(1.15, max(0, q.gagSize ?? 0))
  const singlePrimary = Boolean(q.thumbnailFrame) && rawSize <= 0.7
  const specs: readonly { s: number; ox: number; oy: number; r: number; mat: Vec4; back: boolean }[] = singlePrimary
    ? [{ s: side, ox: 252, oy: -132, r: 28, mat: starGold, back: true }]
    : [
      { s: -1, ox: 258, oy: -152, r: 34, mat: starGold, back: true },
      { s: hasPet ? -1 : 1, ox: hasPet ? 314 : 256, oy: hasPet ? -72 : -144, r: 26, mat: starCream, back: false },
      { s: -1, ox: 222, oy: -214, r: 22, mat: starCoral, back: false },
      { s: hasPet ? -1 : 1, ox: hasPet ? 296 : 230, oy: hasPet ? -198 : -78, r: 18, mat: starGold, back: false }
    ]
  specs.forEach((sp, idx) => {
    const stagger = 0.05 * idx
    const localU = singlePrimary ? u : max(0, min(1, (u - stagger) / max(0.2, 1 - stagger)))
    const pop = singlePrimary ? rawSize : rawSize * max(0, motionEnvelope('pop', localU)) / max(0.25, motionEnvelope('pop', max(0.18, u)))
    const sNow = min(1.15, max(0, singlePrimary ? rawSize : min(rawSize * 1.1, pop)))
    if (sNow < 0.04) return
    const envR = sp.r * 1.2 + 24
    const fit = fitSideAnchor(cloud, center, sp.s, sp.ox, sp.oy, envR, envR, envR, 1)
    if (!fit || (idx === 3 && !fit.secondary)) return
    const drift = 24 * smooth(0, 1, localU)
    const rot = 0.15 * q.roll + sp.s * 12 * localU
    const anchor: Vec3 = [fit.ax + sp.s * drift * 0.65, fit.ay - drift * 0.45, baseZ + 4 * (3 - idx)]
    const xf = makeGagFrame(anchor, rot, fit.scale * sNow)
    drawFacetedStar(m, xf, sp.r, sp.mat, sp.back)
  })
}

function spliceOpaqueIndices(m: Mesh, idxStart: number): void {
  const gagCount = m.count - idxStart
  if (gagCount <= 0) return
  const transCount = idxStart - m.opaque
  if (transCount > 0) {
    const gagSlice = m.indices.slice(idxStart, m.count)
    m.indices.copyWithin(m.opaque + gagCount, m.opaque, idxStart)
    m.indices.set(gagSlice, m.opaque)
  }
  m.opaque += gagCount
}

export function emitProceduralGag(
  m: Mesh, q: AvatarPose, head: Transform3, obstacles: GagObstacleInput
): boolean {
  const kind = q.gag
  const size = min(1.15, max(0, q.gagSize ?? 0))
  if (!kind || size < 0.04) return false
  if ((m.n + MAX_GAG_VERTS) * 16 > m.vertices.length || m.count + MAX_GAG_TRIANGLES * 3 > m.indices.length) {
    return false
  }
  const hasPet = q.pet !== 'none' && !q.droneDetached
  const side = hasPet ? -1 : ((q.gagSide ?? -1) < 0 ? -1 : 1)
  const center = head([0, 392, 0])
  const baseZ = center[2] + 340
  const cloud = collectObstacles(m, q, head, obstacles)
  const u = max(0, min(1, q.gagU ?? 0.35))
  const vertStart = m.n
  const idxStart = m.count

  if (isExtendedGag(kind)) {
    emitExtendedGag(kind, { m, q, head, cloud, center, baseZ, side, u, size })
  } else if (isMemeGag(kind)) {
    emitMemeGag(kind, { m, q, head, cloud, center, baseZ, side, u, size })
  } else if (kind === 'stars') {
    emitStarsGag(m, q, cloud, center, baseZ, side, hasPet)
  } else if (kind === 'drop') {
    const fit = fitSideAnchor(cloud, center, side, 260, -76, 26, 44, 70, 1.15)
    if (fit) {
      const sway = 3 * sin(tau * 1.5 * u), slide = 26 * smooth(0.05, 0.95, u)
      drawDrop(m, makeGagFrame([fit.ax + sway, fit.ay + slide, baseZ], 0.15 * q.roll, fit.scale * size))
    }
  } else if (kind === 'bang') {
    const fit = fitSideAnchor(cloud, center, side, 278, -165, 36, 52, 54, 1.15)
    if (fit) {
      drawBang(m, makeGagFrame([fit.ax, fit.ay, baseZ], 0.15 * q.roll, fit.scale * size), side, fit.secondary)
    }
  } else if (kind === 'question') {
    const fit = fitSideAnchor(cloud, center, side, 284, -144, 40, 62, 56, 1.15)
    if (fit) {
      const tilt = 0.15 * q.roll + 9 * sin(tau * 1.25 * u)
      const bob = -5 * sin(PI * u) + 3 * sin(tau * 1.5 * u)
      drawQuestion(m, makeGagFrame([fit.ax, fit.ay + bob, baseZ], tilt, fit.scale * size))
    }
  } else {
    const fit = fitSideAnchor(cloud, center, side, 264, -136, 44, 44, 44, 1.15)
    if (fit) {
      const pulse = 1 + 0.16 * sin(tau * 2 * u) * sin(PI * u)
      drawVein(m, makeGagFrame([fit.ax, fit.ay, baseZ], 0.15 * q.roll, fit.scale * size * pulse))
    }
  }

  if (m.count === idxStart) return false
  if (m.count - idxStart > MAX_GAG_TRIANGLES * 3) {
    m.n = vertStart
    m.count = idxStart
    return false
  }
  spliceOpaqueIndices(m, idxStart)
  return true
}
