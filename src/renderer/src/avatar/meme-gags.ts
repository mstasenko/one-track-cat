import type { ExtendedGagContext } from './emotion-gags'
import { cubic2, drawFacetedStar, fitSideAnchor, makeGagFrame } from './gags'
import { abs, cos, max, mix, PI, sat, sin, smooth, tau, type Mesh } from './mesh'
import { cushion, dye, twinkle } from './tailoring'
import type { AvatarGag, Transform3, Vec2, Vec4 } from './types'

type MemeGagKind =
  | 'sixSeven' | 'cinemaStars' | 'flames' | 'skull'
  | 'quotes' | 'thought' | 'cloud' | 'shockRing' | 'musicNote'

const MEME_GAGS = new Set<AvatarGag>([
  'sixSeven', 'cinemaStars', 'flames', 'skull', 'quotes', 'thought', 'cloud', 'shockRing', 'musicNote'
])

export function isMemeGag(kind: AvatarGag | undefined): kind is MemeGagKind {
  return Boolean(kind && MEME_GAGS.has(kind))
}

const plumBack = dye('#23142e', 'matte')
const deepBack = dye('#162436', 'matte')
const cyanGlow = dye('#59eaff', 'glow')
const starGold = dye('#ffd43b', 'glow')
const starCream = dye('#fff5b0', 'sparkle')
const pureGlow = dye('#ffffff', 'glow')
const flameOrange = dye('#ff5a1f', 'glow')
const flameGold = dye('#ffb830', 'glow')
const flameCore = dye('#fff4b8', 'glow')
const skullBone = dye('#f6f1e6', 'enamel')
const quoteGold = dye('#ffdf59', 'glow')
const cloudWhite = dye('#f5f8ff', 'enamel')
const stormSlate = dye('#3e4763', 'enamel')
const sparkAmber = dye('#ffc83b', 'glow')

// 1. sixSeven: rocking glowing 3D 6 & 7 digits on dark matte pill backplates.
function drawSixDigit(m: Mesh, xf: Transform3): void {
  cushion(m, xf, [0, 0, -6], [20, 29, 4], plumBack, 0.4, 5)
  m.tube((t) => xf([10.5 * cos(tau * t), 8 + 10 * sin(tau * t), 3]), 4.3, cyanGlow, 14, 7)
  m.tube((t) => {
    const [x, y] = cubic2([-10.5, 8], [-12, -14], [-3, -22], [8, -17], t)
    return xf([x, y, 3])
  }, 4.3, cyanGlow, 10, 7)
  m.oval([8, -17, 3], [4.3, 4.3, 4.3], cyanGlow, xf, 3)
}

function drawSevenDigit(m: Mesh, xf: Transform3): void {
  cushion(m, xf, [0, 0, -6], [20, 29, 4], plumBack, 0.4, 5)
  m.tube((t) => xf([mix(-11, 11, t), -18, 3]), 4.4, starGold, 5, 7)
  m.tube((t) => xf([mix(11, -5, t), mix(-18, 19, t), 3]), 4.4, starGold, 8, 7)
  for (const [cx, cy] of [[-11, -18], [11, -18], [-5, 19]] as const) {
    m.oval([cx, cy, 3], [4.4, 4.4, 4.4], starGold, xf, 3)
  }
}

function emitSixSeven(c: ExtendedGagContext): void {
  const fit = fitSideAnchor(c.cloud, c.center, c.side, 276, -132, 62, 52, 52, 1.15)
  if (!fit) return
  const osc = sin(tau * 2 * c.u), s = fit.scale * c.size
  drawSixDigit(c.m, makeGagFrame([fit.ax - 23, fit.ay - 6 * osc, c.baseZ + 2], -8 * osc, s))
  drawSevenDigit(c.m, makeGagFrame([fit.ax + 23, fit.ay + 6 * osc, c.baseZ], 8 * osc, s))
}

// 2. cinemaStars: dramatic golden spotlight rays & sparkling stars flanking the cat.
function drawCinemaCluster(m: Mesh, xf: Transform3, side: number): void {
  for (const ang of [-0.55, -0.15, 0.25]) {
    const dx = side * cos(ang), dy = sin(ang)
    m.tube((t) => xf([dx * mix(20, 48, t), dy * mix(20, 48, t), -4]), (t) => 6.8 * (1 - 0.7 * t), plumBack, 3, 5)
    m.tube((t) => xf([dx * mix(20, 47, t), dy * mix(20, 47, t), 1]), (t) => 4.8 * (1 - 0.72 * t), starGold, 4, 6)
  }
  drawFacetedStar(m, xf, 26, starGold, true)
  twinkle(m, xf, [0, 0, 8], 11, pureGlow)
  const subXf: Transform3 = ([x, y, z]) => xf([x - side * 18, y - 28, z + 2])
  drawFacetedStar(m, subXf, 15, starCream, true)
}

function emitCinemaSide(c: ExtendedGagContext, s: number, oy: number): void {
  const fit = fitSideAnchor(c.cloud, c.center, s, 258, oy, 52, 56, 52, 1.15)
  if (!fit) return
  const pulse = 0.92 + 0.14 * sin(tau * 1.5 * c.u + s)
  const xf = makeGagFrame([fit.ax, fit.ay, c.baseZ], 0.12 * c.q.roll + s * 6 * sin(PI * c.u), fit.scale * c.size * pulse)
  drawCinemaCluster(c.m, xf, s)
}

function emitCinemaStars(c: ExtendedGagContext): void {
  const hasPet = c.q.pet !== 'none' && !c.q.droneDetached && !c.q.thumbnailFrame
  emitCinemaSide(c, -1, -146)
  if (!hasPet) emitCinemaSide(c, 1, -146)
}

// 3. flames: rising glowing orange/gold/white stylized 3D mini-flames & sparks.
function drawFlameLayer(
  m: Mesh, xf: Transform3, w: number, h: number, zOff: number, sway: number, mat: Vec4, nx: number, ny: number
): void {
  m.grid(nx, ny, (u, v) => {
    const r = w * sin(PI * v ** 0.68) * (1 - 0.32 * v)
    const bend = sway * v * v
    m.point(xf([bend + r * sin(tau * u), 22 - h * v, zOff + 0.58 * r * cos(tau * u)]), [u, v], mat)
  }, false, [8, 5])
}

function emitFlames(c: ExtendedGagContext): void {
  const fit = fitSideAnchor(c.cloud, c.center, c.side, 266, -118, 54, 68, 56, 1.15)
  if (!fit) return
  const flick = sin(tau * 2.5 * c.u), rise = -10 * smooth(0, 1, c.u)
  const xf = makeGagFrame([fit.ax, fit.ay + rise, c.baseZ], 0.12 * c.q.roll, fit.scale * c.size)
  drawFlameLayer(c.m, xf, 29, 58, -5, 4 * flick, plumBack, 12, 8)
  drawFlameLayer(c.m, xf, 24, 52, 1, 5 * flick, flameOrange, 12, 8)
  drawFlameLayer(c.m, xf, 16, 38, 5, -3 * flick, flameGold, 12, 8)
  drawFlameLayer(c.m, xf, 9.5, 23, 9, 2 * flick, flameCore, 12, 8)
  const lickXf: Transform3 = ([x, y, z]) => xf([x + c.side * 19, y + 6, z - 1])
  drawFlameLayer(c.m, lickXf, 11, 28, 1, -4 * flick, flameGold, 10, 6)
  c.m.oval([-c.side * 14, -26 - 12 * c.u, 6], [3.8, 4.8, 3.5], flameCore, xf, 3)
  c.m.oval([c.side * 16, -18 - 14 * ((c.u + 0.4) % 1), 6], [3.2, 4.2, 3], flameGold, xf, 3)
}

// 4. skull: stylized bouncing 3D cartoon skull with dark eye sockets, jaw teeth & dark matte backplate.
function drawSkullMesh(m: Mesh, xf: Transform3): void {
  m.oval([0, -6, -7], [34, 31, 6], plumBack, xf, 7)
  cushion(m, xf, [0, 19, -7], [21, 14, 5], plumBack, 0.35, 4)
  m.oval([0, -6, 0], [28, 25, 16], skullBone, xf, 8)
  cushion(m, xf, [0, 18, 1], [16, 10, 11], skullBone, 0.35, 5)
  m.oval([-10.5, -5, 14], [7.5, 8.5, 4], plumBack, xf, 5)
  m.oval([10.5, -5, 14], [7.5, 8.5, 4], plumBack, xf, 5)
  m.oval([0, 7, 15], [3.5, 4.8, 3], plumBack, xf, 3)
  for (const tx of [-6.5, 0, 6.5]) {
    m.tube((t) => xf([tx, mix(14, 25, t), 12.5]), 1.6, plumBack, 2, 4)
  }
}

function emitSkull(c: ExtendedGagContext): void {
  const fit = fitSideAnchor(c.cloud, c.center, c.side, 272, -132, 52, 56, 56, 1.15)
  if (!fit) return
  const bob = -9 * abs(sin(PI * 2 * c.u)), tilt = c.side * 8 * sin(tau * 1.5 * c.u)
  drawSkullMesh(c.m, makeGagFrame([fit.ax, fit.ay + bob, c.baseZ], tilt, fit.scale * c.size))
}

// 5. quotes: floating glowing 3D air-quotes “ ” with dark matte backplate.
function drawCommaQuote(m: Mesh, xf: Transform3, dx: number, dir: number): void {
  m.oval([dx, -6, -5], [8.6, 8.6, 4], plumBack, xf, 4)
  m.tube((t) => {
    const [x, y] = cubic2([dx, -4], [dx + dir * 3, 4], [dx - dir * 2, 11], [dx - dir * 5, 15], t)
    return xf([x, y, -5])
  }, (t) => 7.2 * (1 - 0.55 * t), plumBack, 5, 6)
  m.oval([dx, -6, 2], [6.2, 6.2, 6], quoteGold, xf, 4)
  m.tube((t) => {
    const [x, y] = cubic2([dx, -4], [dx + dir * 3, 4], [dx - dir * 2, 11], [dx - dir * 5, 15], t)
    return xf([x, y, 2])
  }, (t) => 5 * (1 - 0.62 * t), quoteGold, 6, 6)
}

function emitQuotes(c: ExtendedGagContext): void {
  const fit = fitSideAnchor(c.cloud, c.center, c.side, 274, -138, 56, 44, 44, 1.15)
  if (!fit) return
  const bob = -6 * abs(sin(PI * 2 * c.u))
  const xf = makeGagFrame([fit.ax, fit.ay + bob, c.baseZ], 0.12 * c.q.roll, fit.scale * c.size)
  for (const dx of [-25, -11]) drawCommaQuote(c.m, xf, dx, -1)
  for (const dx of [11, 25]) drawCommaQuote(c.m, xf, dx, 1)
}

// 6. thought: ascending 3D cartoon thought bubbles (small -> medium -> puffy cloud).
const PUFF_LOBES: readonly [number, number, number][] = [
  [0, 0, 19], [-16, 3, 13.5], [16, 3, 13.5], [-9, -11, 12.5], [9, -11, 12.5]
]

function drawCloudPuffs(m: Mesh, xf: Transform3, cx: number, cy: number, scaleK: number, frontMat: Vec4, backMat: Vec4): void {
  for (const [lx, ly, r] of PUFF_LOBES) {
    const sr = r * scaleK, br = sr + 3.5 * scaleK
    m.oval([cx + lx * scaleK, cy + ly * scaleK, -5], [br, br, 5 * scaleK], backMat, xf, 4)
    m.oval([cx + lx * scaleK, cy + ly * scaleK, 2], [sr, sr, 0.72 * sr], frontMat, xf, 5)
  }
}

function emitThought(c: ExtendedGagContext): void {
  const fit = fitSideAnchor(c.cloud, c.center, c.side, 276, -134, 62, 66, 56, 1.15)
  if (!fit) return
  const xf = makeGagFrame([fit.ax, fit.ay + 3 * sin(tau * c.u), c.baseZ], 0.1 * c.q.roll, fit.scale * c.size)
  const p1 = smooth(0, 0.12, c.u), p2 = smooth(0.08, 0.22, c.u), p3 = smooth(0.15, 0.3, c.u)
  if (p1 >= 0.05) {
    c.m.oval([-c.side * 34, 33, -5], [10 * p1, 10 * p1, 4], deepBack, xf, 4)
    c.m.oval([-c.side * 34, 33, 2], [7.2 * p1, 7.2 * p1, 6.5 * p1], cloudWhite, xf, 4)
  }
  if (p2 >= 0.05) {
    c.m.oval([-c.side * 16, 13, -5], [13.5 * p2, 13.5 * p2, 4.5], deepBack, xf, 4)
    c.m.oval([-c.side * 16, 13, 2], [10 * p2, 10 * p2, 8.5 * p2], cloudWhite, xf, 5)
  }
  if (p3 >= 0.05) drawCloudPuffs(c.m, xf, c.side * 9, -18, p3, cloudWhite, deepBack)
}

// 7. cloud: tiny hovering dark storm puff cloud with subtle amber spark.
const BOLT_SEGMENTS: readonly [Vec2, Vec2][] = [
  [[3, 10], [-5, 22]], [[-5, 22], [4, 22]], [[4, 22], [-4, 36]]
]

function emitCloud(c: ExtendedGagContext): void {
  const fit = fitSideAnchor(c.cloud, c.center, c.side, 270, -142, 56, 48, 56, 1.15)
  if (!fit) return
  const bob = 3.5 * sin(tau * 1.4 * c.u)
  const xf = makeGagFrame([fit.ax, fit.ay + bob, c.baseZ], 0.1 * c.q.roll, fit.scale * c.size)
  drawCloudPuffs(c.m, xf, 0, -6, 0.96, stormSlate, plumBack)
  for (const [a, b] of BOLT_SEGMENTS) {
    c.m.tube((t) => xf([mix(a[0], b[0], t), mix(a[1], b[1], t), -4]), 4.6, plumBack, 3, 6)
    c.m.tube((t) => xf([mix(a[0], b[0], t), mix(a[1], b[1], t), 3]), 2.8, sparkAmber, 3, 6)
  }
}

// 8. shockRing: expanding radial glowing 3D shock burst ring & rays.
function emitShockRing(c: ExtendedGagContext): void {
  const fit = fitSideAnchor(c.cloud, c.center, c.side, 272, -138, 58, 58, 58, 1.15)
  if (!fit) return
  const expand = 0.74 + 0.3 * smooth(0, 0.75, c.u)
  const xf = makeGagFrame([fit.ax, fit.ay, c.baseZ], 16 * c.u, fit.scale * c.size)
  const rRing = 25 * expand
  c.m.tube((t) => xf([rRing * cos(tau * t), rRing * sin(tau * t), -4]), 6.4, plumBack, 20, 6)
  c.m.tube((t) => xf([rRing * cos(tau * t), rRing * sin(tau * t), 2]), 4.2, cyanGlow, 22, 7)
  drawFacetedStar(c.m, xf, 15, starGold, true)
  for (let k = 0; k < 6; k += 1) {
    const a = (tau * k) / 6 + 0.28, ca = cos(a), sa = sin(a)
    c.m.tube((t) => xf([ca * mix(30, 45, t) * expand, sa * mix(30, 45, t) * expand, -4]), (t) => 5.4 * (1 - 0.65 * t), plumBack, 3, 5)
    c.m.tube((t) => xf([ca * mix(30, 45, t) * expand, sa * mix(30, 45, t) * expand, 2]), (t) => 3.6 * (1 - 0.7 * t), starGold, 3, 6)
  }
}

// 9. musicNote: floating bouncing 3D eighth-note ♪ (bright cyan/gold glow + dark backplate).
function drawEighthNote(m: Mesh, xf: Transform3): void {
  const headXf: Transform3 = ([x, y, z]) => xf([-8 + 0.94 * x + 0.34 * y, 19 - 0.34 * x + 0.94 * y, z])
  m.oval([0, 0, -5], [16.5, 12.5, 5], deepBack, headXf, 6)
  m.tube((t) => xf([3, mix(17, -25, t), -5]), 6.2, deepBack, 6, 6)
  m.tube((t) => {
    const [x, y] = cubic2([3, -25], [19, -21], [26, -11], [20, 4], t)
    return xf([x, y, -5])
  }, (t) => 7 * (1 - 0.45 * t), deepBack, 10, 6)
  m.oval([0, 0, 2], [13, 9.5, 8], cyanGlow, headXf, 7)
  m.tube((t) => xf([3, mix(17, -25, t), 2]), 4.2, cyanGlow, 6, 7)
  m.oval([3, -25, 2], [4.4, 4.4, 4.4], cyanGlow, xf, 3)
  m.tube((t) => {
    const [x, y] = cubic2([3, -25], [19, -21], [26, -11], [20, 4], t)
    return xf([x, y, 2])
  }, (t) => 5 * (1 - 0.55 * t), starGold, 12, 7)
  const spXf: Transform3 = ([x, y, z]) => xf([x - 22, y - 14, z + 3])
  drawFacetedStar(m, spXf, 11, starGold, true)
}

function emitMusicNote(c: ExtendedGagContext): void {
  const fit = fitSideAnchor(c.cloud, c.center, c.side, 270, -134, 52, 58, 54, 1.15)
  if (!fit) return
  const bob = -9 * abs(sin(tau * c.u)), tilt = 10 * sin(tau * c.u)
  drawEighthNote(c.m, makeGagFrame([fit.ax, fit.ay + bob, c.baseZ], tilt, max(0.05, sat(fit.scale * c.size))))
}

const MEME_EMITTERS: Record<MemeGagKind, (c: ExtendedGagContext) => void> = {
  sixSeven: emitSixSeven,
  cinemaStars: emitCinemaStars,
  flames: emitFlames,
  skull: emitSkull,
  quotes: emitQuotes,
  thought: emitThought,
  cloud: emitCloud,
  shockRing: emitShockRing,
  musicNote: emitMusicNote
}

export function emitMemeGag(kind: MemeGagKind, ctx: ExtendedGagContext): void {
  MEME_EMITTERS[kind](ctx)
}
