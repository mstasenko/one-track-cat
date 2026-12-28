import { cos, max, min, mix, PI, sat, sin, smooth, sqrt, tau, type Mesh } from './mesh'
import { dye, twinkle } from './tailoring'
import { drawFacetedStar, fitSideAnchor, makeGagFrame, type ObstacleCloud } from './gags'
import type { AvatarGag, AvatarPose, Transform3, Vec2, Vec3, Vec4 } from './types'

type ExtendedGagKind = 'smugSparkle' | 'doubleDrop' | 'tears' | 'dots' | 'hearts' | 'orbitStars' | 'zzz'

const EXTENDED_GAGS = new Set<AvatarGag>([
  'smugSparkle', 'doubleDrop', 'tears', 'dots', 'hearts', 'orbitStars', 'zzz'
])

export function isExtendedGag(kind: AvatarGag | undefined): kind is ExtendedGagKind {
  return Boolean(kind && EXTENDED_GAGS.has(kind))
}

const dropGem = dye('#32bdf4', 'gem')
const tearGem = dye('#4fd2ff', 'gem')
const pureGlow = dye('#ffffff', 'glow')
const plumBack = dye('#23142e', 'matte')
const deepBack = dye('#162436', 'matte')
const starGold = dye('#ffd43b', 'glow')
const starCream = dye('#fff5b0', 'sparkle')
const heartPink = dye('#ff4d8d', 'enamel')
const heartRose = dye('#ff7aa8', 'enamel')
const zzzSky = dye('#6ee7ff', 'glow')
const zzzIndigo = dye('#8fa8ff', 'glow')

export interface ExtendedGagContext {
  m: Mesh
  q: AvatarPose
  head: Transform3
  cloud: ObstacleCloud
  center: Vec3
  baseZ: number
  side: number
  u: number
  size: number
}

function drawSmugSparkle(m: Mesh, xf: Transform3): void {
  drawFacetedStar(m, xf, 33, starGold, true)
  const diag: Transform3 = ([x, y, z]) => xf([(x - y) * 0.7071, (x + y) * 0.7071, z + 3])
  twinkle(m, diag, [0, 0, 0], 17, starCream)
  twinkle(m, xf, [0, 0, 8], 13, pureGlow)
}

function emitSmugSparkle(c: ExtendedGagContext): void {
  const fit = fitSideAnchor(c.cloud, c.center, c.side, 250, -142, 42, 44, 44, 1.15)
  if (!fit) return
  const pulse = 0.9 + 0.18 * sin(tau * 2 * c.u)
  const rot = 0.15 * c.q.roll + c.side * (26 * smooth(0, 1, c.u) - 10)
  drawSmugSparkle(c.m, makeGagFrame([fit.ax, fit.ay, c.baseZ], rot, fit.scale * c.size * pulse))
}

function drawCompactDrop(m: Mesh, xf: Transform3, mat: Vec4): void {
  m.grid(16, 12, (u, v) => {
    const r = 46 * v * sqrt(max(0, 1 - v))
    m.point(xf([r * sin(tau * u), 72 * v - 36, 0.74 * r * cos(tau * u)]), [u, v], mat)
  }, false, [10, 8])
  m.oval([-6, -6, 11.5], [3.6, 8, 2.8], pureGlow, xf, 5)
}

function emitDoubleDrop(c: ExtendedGagContext): void {
  const fit = fitSideAnchor(c.cloud, c.center, c.side, 266, -86, 52, 58, 76, 1.15)
  if (!fit) return
  const sBase = fit.scale * c.size
  const slide1 = 34 * smooth(0, 0.82, c.u)
  const u2 = sat((c.u - 0.14) / 0.86)
  const slide2 = 36 * smooth(0, 0.9, u2)
  const roll = 0.15 * c.q.roll
  drawCompactDrop(c.m, makeGagFrame([fit.ax - c.side * 16, fit.ay - 18 + slide1, c.baseZ + 4], roll, sBase * 0.88), dropGem)
  drawCompactDrop(c.m, makeGagFrame([fit.ax + c.side * 18, fit.ay + 8 + slide2, c.baseZ], roll, sBase * 0.72), dropGem)
}

function insideCloudBox(cloud: ObstacleCloud, x: number, y: number, r: number): boolean {
  const okX = x - r >= cloud.left && x + r <= cloud.right
  return okX && y - r >= cloud.top && y + r <= cloud.bottom
}

function emitSingleTear(c: ExtendedGagContext, s: number, phaseShift: number): void {
  if (c.cloud.right - c.cloud.left < 180) return
  const phase = (1.35 * c.u + phaseShift) % 1
  const slide = 30 * smooth(0, 1, phase)
  const env = 0.65 + 0.35 * sin(PI * phase)
  const anchor = c.head([s * 118, 398 + slide, 185])
  const tearScale = 0.34 * c.size * env
  if (tearScale < 0.05 || !insideCloudBox(c.cloud, anchor[0], anchor[1], 16)) return
  const z = max(anchor[2], c.center[2] + 220)
  drawCompactDrop(c.m, makeGagFrame([anchor[0], anchor[1], z], 0.2 * c.q.roll - s * 4, tearScale), tearGem)
}

function emitTears(c: ExtendedGagContext): void {
  emitSingleTear(c, -1, 0)
  emitSingleTear(c, 1, 0.28)
}

function emitDots(c: ExtendedGagContext): void {
  const fit = fitSideAnchor(c.cloud, c.center, c.side, 276, -134, 62, 26, 26, 1.15)
  if (!fit) return
  const xf = makeGagFrame([fit.ax, fit.ay, c.baseZ], 0.1 * c.q.roll, fit.scale * c.size)
  for (let idx = 0; idx < 3; idx += 1) {
    const popIn = smooth(0.11 * idx, 0.11 * idx + 0.13, c.u)
    if (popIn < 0.05) continue
    const dx = c.side * (idx - 1) * 33
    const bob = -3.5 * sin(PI * popIn) + 2 * sin(tau * 1.4 * c.u + idx)
    c.m.oval([dx, bob, -4], [14 * popIn, 14 * popIn, 5 * popIn], plumBack, xf, 6)
    c.m.oval([dx, bob, 2], [10.6 * popIn, 10.6 * popIn, 9 * popIn], pureGlow, xf, 6)
  }
}

function heartContour(a: number): Vec2 {
  return [
    16 * sin(a) ** 3,
    -(13 * cos(a) - 5 * cos(2 * a) - 2 * cos(3 * a) - cos(4 * a))
  ]
}

function drawHeart(m: Mesh, xf: Transform3, mat: Vec4): void {
  m.grid(18, 8, (u, v) => {
    const [hx, hy] = heartContour(tau * u)
    const lat = PI * (v - 0.5)
    const rim = max(0, cos(lat)) ** 0.72
    m.point(xf([1.65 * rim * hx, 1.65 * mix(-2, hy, rim), -14 * sin(lat)]), [u, v], mat)
  }, false, [12, 6])
  m.oval([-8, -12, 12], [3.6, 5.6, 2.8], pureGlow, xf, 4)
}

const HEART_SPECS: readonly { birth: number; scale: number; ox: number; oy: number; rose: boolean }[] = [
  { birth: 0, scale: 0.92, ox: 0, oy: 12, rose: false },
  { birth: 0.11, scale: 0.72, ox: 23, oy: -12, rose: true },
  { birth: 0.22, scale: 0.56, ox: -17, oy: -30, rose: false }
]

function emitHearts(c: ExtendedGagContext): void {
  const fit = fitSideAnchor(c.cloud, c.center, c.side, 268, -118, 58, 72, 56, 1.15)
  if (!fit) return
  for (const [idx, sp] of HEART_SPECS.entries()) {
    const localU = sat((c.u - sp.birth) / (1 - sp.birth))
    const appear = smooth(0, 0.18, localU)
    if (appear < 0.05) continue
    const rise = -24 * smooth(0, 1, localU)
    const sway = 6 * sin(tau * 1.2 * localU + idx * 1.3)
    const anchor: Vec3 = [fit.ax + c.side * sp.ox + sway, fit.ay + sp.oy + rise, c.baseZ + 4 * (2 - idx)]
    const tilt = 0.15 * c.q.roll + 7 * sin(tau * localU + idx)
    drawHeart(c.m, makeGagFrame(anchor, tilt, fit.scale * c.size * sp.scale * appear), sp.rose ? heartRose : heartPink)
  }
}

function clampToCloud(cloud: ObstacleCloud, x: number, y: number, pad: number): Vec2 {
  return [
    max(cloud.left + pad, min(cloud.right - pad, x)),
    max(cloud.top + pad, min(cloud.bottom - pad, y))
  ]
}

function emitOrbitStars(c: ExtendedGagContext): void {
  if (c.cloud.right - c.cloud.left < 180) return
  for (let k = 0; k < 3; k += 1) {
    const a = tau * (c.u * 1.35 + k / 3)
    const p = c.head([144 * cos(a), 190 + 20 * sin(a), 24 + 116 * sin(a)])
    const depth = 0.86 + 0.18 * sin(a)
    const sStar = c.size * depth
    const [ax, ay] = clampToCloud(c.cloud, p[0], p[1], 32 * sStar)
    const xf = makeGagFrame([ax, ay, c.center[2] + 280 + 50 * sin(a)], 18 * cos(a), sStar)
    drawFacetedStar(c.m, xf, 22, k === 1 ? starCream : starGold, true)
    twinkle(c.m, xf, [0, 0, 7.5], 9, pureGlow)
  }
}

function drawZLayer(
  m: Mesh, xf: Transform3, hw: number, hh: number, z: number, r: number, mat: Vec4, segs: number, sides: number
): void {
  m.tube((t) => xf([mix(-hw, hw, t), -hh, z]), r, mat, segs, sides)
  m.tube((t) => xf([mix(hw, -hw, t), mix(-hh, hh, t), z]), r, mat, segs, sides)
  m.tube((t) => xf([mix(-hw, hw, t), hh, z]), r, mat, segs, sides)
  for (const [cx, cy] of [[-hw, -hh], [hw, -hh], [-hw, hh], [hw, hh]] as const) {
    m.oval([cx, cy, z], [r, r, r * 0.85], mat, xf, 3)
  }
}

function drawZGlyph(m: Mesh, xf: Transform3, hw: number, hh: number, r: number, frontMat: Vec4): void {
  drawZLayer(m, xf, hw, hh, -4, r * 1.38, deepBack, 3, 6)
  drawZLayer(m, xf, hw, hh, 2, r, frontMat, 4, 7)
}

function emitZzz(c: ExtendedGagContext): void {
  const fit = fitSideAnchor(c.cloud, c.center, c.side, 272, -132, 58, 74, 54, 1.15)
  if (!fit) return
  const sBase = fit.scale * c.size
  const rise1 = -20 * smooth(0, 1, c.u)
  const sway1 = 5 * sin(tau * 1.1 * c.u)
  const xfSmall = makeGagFrame([fit.ax - c.side * 15 + sway1, fit.ay + 18 + rise1, c.baseZ], -c.side * 7, sBase)
  drawZGlyph(c.m, xfSmall, 12, 14, 3.8, zzzIndigo)
  const u2 = sat((c.u - 0.1) / 0.9)
  const pop2 = smooth(0, 0.16, u2)
  if (pop2 < 0.05) return
  const rise2 = -24 * smooth(0, 1, u2)
  const sway2 = 7 * sin(tau * 1.1 * u2 + 0.9)
  const xfBig = makeGagFrame([fit.ax + c.side * 15 + sway2, fit.ay - 18 + rise2, c.baseZ + 4], c.side * 8, sBase * pop2)
  drawZGlyph(c.m, xfBig, 19, 22, 5.2, zzzSky)
}

const GAG_EMITTERS: Record<ExtendedGagKind, (c: ExtendedGagContext) => void> = {
  smugSparkle: emitSmugSparkle,
  doubleDrop: emitDoubleDrop,
  tears: emitTears,
  dots: emitDots,
  hearts: emitHearts,
  orbitStars: emitOrbitStars,
  zzz: emitZzz
}

export function emitExtendedGag(kind: ExtendedGagKind, ctx: ExtendedGagContext): void {
  GAG_EMITTERS[kind](ctx)
}
