import { cos, PI, sin, tau, type Mesh } from './mesh'
import { dye, emitTri, flatDisc, polyFan, strokeStrip } from './tailoring'
import type { Transform3, Vec2, Vec4 } from './types'

export type CollectibleBadgeId = 'music' | 'outsider' | 'plant' | 'cat' | 'police' | 'neco'
export type HouseCrest = 'lion' | 'serpent' | 'eagle' | 'badger'

export const collectibleOrder: readonly CollectibleBadgeId[] = [
  'music', 'outsider', 'plant', 'cat', 'police', 'neco'
]

const nickel = dye('#baa995', 7)
const darkEye = dye('#131922', 23)

/** Shared two-dot + open-bottom ring Outsider sign centered at origin in local xy. */
export function outsiderGlyph(m: Mesh, xf: Transform3, scale: number, fg: Vec4, z = 0): void {
  const dotR = 0.11 * scale
  flatDisc(m, xf, -0.34 * scale, -0.6 * scale, dotR, dotR, fg, 8, z)
  flatDisc(m, xf, 0.34 * scale, -0.6 * scale, dotR, dotR, fg, 8, z)
  const arc: Vec2[] = []
  const start = 0.72 * PI
  const end = 2.28 * PI
  for (let i = 0; i <= 14; i += 1) {
    const a = start + (end - start) * (i / 14)
    arc.push([0.44 * scale * cos(a), (0.18 + 0.44 * sin(a)) * scale])
  }
  strokeStrip(m, xf, arc, 0.075 * scale, fg, z, true)
}

function drawMusicGlyph(m: Mesh, xf: Transform3, r: number, z: number): void {
  const gold = dye('#ffcc53', 7)
  flatDisc(m, xf, -0.25 * r, 0.34 * r, 0.29 * r, 0.21 * r, gold, 10, z)
  strokeStrip(m, xf, [[0, 0.32 * r], [0, -0.55 * r], [0.49 * r, -0.36 * r]], 0.075 * r, gold, z, true)
}

function drawPlantGlyph(m: Mesh, xf: Transform3, r: number, z: number): void {
  const yellow = dye('#f9ca52', 18)
  const pts: Vec2[] = [
    [0, 0.64 * r], [-0.6 * r, -0.1 * r], [-0.43 * r, -0.52 * r],
    [0, -0.27 * r], [0.43 * r, -0.52 * r], [0.6 * r, -0.1 * r]
  ]
  polyFan(m, xf, pts, yellow, z, [0, 0.02 * r])
  strokeStrip(m, xf, [[0, 0.52 * r], [0, 0.8 * r]], 0.07 * r, yellow, z, true)
}

function drawCatGlyph(m: Mesh, xf: Transform3, r: number, z: number): void {
  const cyan = dye('#61e6f0', 22)
  const rows = ['10001', '11011', '11111', '10101', '01110']
  const pitch = 0.24 * r
  const h = pitch * 0.48
  rows.forEach((row, ry) => {
    const cy = (ry - 2) * pitch
    for (let rx = 0; rx < 5; rx += 1) {
      if (row[rx] !== '1') continue
      const cx = (rx - 2) * pitch
      polyFan(m, xf, [[cx - h, cy - h], [cx + h, cy - h], [cx + h, cy + h], [cx - h, cy + h]], cyan, z, [cx, cy])
    }
  })
}

function drawPoliceGlyph(m: Mesh, xf: Transform3, r: number, z: number): void {
  const gold = dye('#eeba4e', 7)
  const pts: Vec2[] = []
  for (let i = 0; i < 10; i += 1) {
    const a = -PI / 2 + (i / 10) * tau
    const rad = (i % 2 === 0 ? 0.73 : 0.34) * r
    pts.push([rad * cos(a), rad * sin(a)])
  }
  polyFan(m, xf, pts, gold, z, [0, 0])
}

function drawNecoGlyph(m: Mesh, xf: Transform3, r: number, z: number): void {
  const tulip = dye('#f07f89', 18)
  const pts: Vec2[] = [
    [-0.55 * r, -0.6 * r], [-0.2 * r, -0.3 * r], [0, -0.65 * r], [0.2 * r, -0.3 * r],
    [0.55 * r, -0.6 * r], [0.42 * r, 0.1 * r], [0, 0.41 * r], [-0.42 * r, 0.1 * r]
  ]
  polyFan(m, xf, pts, tulip, z, [0, -0.1 * r])
  strokeStrip(m, xf, [[0, 0.34 * r], [0, 0.69 * r]], 0.075 * r, tulip, z, true)
}

const badgeFields: Record<CollectibleBadgeId, Vec4> = {
  music: dye('#182d43', 23),
  outsider: dye('#eceadb', 23),
  plant: dye('#b84135', 23),
  cat: dye('#142e3b', 23),
  police: dye('#28405e', 23),
  neco: dye('#276e55', 23)
}

const badgeGlyphs: Record<CollectibleBadgeId, (m: Mesh, xf: Transform3, r: number, z: number) => void> = {
  music: drawMusicGlyph,
  outsider: (m, xf, r, z) => outsiderGlyph(m, xf, r, dye('#2771b7', 19), z),
  plant: drawPlantGlyph,
  cat: drawCatGlyph,
  police: drawPoliceGlyph,
  neco: drawNecoGlyph
}

/** 16-sided collectible pin with 1.5-unit backing, nickel border, and raised motif at z=2.4. */
export function drawPin(m: Mesh, xf: Transform3, radius: number, id: CollectibleBadgeId): void {
  flatDisc(m, xf, 0, 0, radius, radius, nickel, 16, 1.5)
  flatDisc(m, xf, 0, 0, radius * 0.85, radius * 0.85, badgeFields[id], 16, 1.9)
  badgeGlyphs[id](m, xf, radius, 2.4)
}

const shieldOutline: readonly Vec2[] = [
  [-0.85, -0.87], [0.85, -0.87], [0.76, 0.24], [0.44, 0.69], [0, 0.98], [-0.44, 0.69], [-0.76, 0.24]
]

function scalePts(pts: readonly Vec2[], s: number): Vec2[] {
  return pts.map(([x, y]) => [x * s, y * s])
}

function drawLion(m: Mesh, xf: Transform3, s: number, _hw: number, primary: Vec4, trim: Vec4, z: number): void {
  const mane: Vec2[] = []
  for (let i = 0; i < 16; i += 1) {
    const a = (i / 16) * tau
    const r = (0.42 + 0.075 * cos(8 * a)) * s
    mane.push([-0.07 * s + r * cos(a), -0.13 * s + r * sin(a)])
  }
  polyFan(m, xf, mane, trim, z, [-0.07 * s, -0.13 * s])
  const muzzle: Vec2[] = [
    [-0.3, -0.34], [0.12, -0.41], [0.23, -0.21], [0.48, -0.11],
    [0.27, 0.09], [0.12, 0.09], [0.02, 0.36], [-0.23, 0.11]
  ]
  polyFan(m, xf, scalePts(muzzle, s), primary, z + 0.35, [0.02 * s, -0.05 * s])
  flatDisc(m, xf, 0.1 * s, -0.22 * s, 0.075 * s, 0.075 * s, trim, 6, z + 0.65)
}

function drawSerpent(m: Mesh, xf: Transform3, s: number, hw: number, _primary: Vec4, trim: Vec4, z: number): void {
  const body: Vec2[] = [
    [0.4, -0.42], [0.08, -0.55], [-0.35, -0.36], [-0.24, -0.1],
    [0.29, 0.06], [0.32, 0.31], [-0.02, 0.52], [-0.34, 0.38]
  ]
  strokeStrip(m, xf, scalePts(body, s), hw, trim, z, true)
  const head: Vec2[] = [[0.36, -0.55], [0.54, -0.42], [0.36, -0.29], [0.18, -0.42]]
  polyFan(m, xf, scalePts(head, s), trim, z + 0.2, [0.36 * s, -0.42 * s])
  flatDisc(m, xf, 0.41 * s, -0.45 * s, 0.075 * s, 0.075 * s, darkEye, 6, z + 0.5)
}

function drawEagle(m: Mesh, xf: Transform3, s: number, hw: number, _primary: Vec4, trim: Vec4, z: number): void {
  for (const side of [-1, 1]) {
    const wing: Vec2[] = [[0, -0.04], [0.22 * side, -0.38], [0.64 * side, -0.55], [0.45 * side, -0.14], [0.24 * side, 0.02], [0.08 * side, 0.31]]
    strokeStrip(m, xf, scalePts(wing, s), hw * 0.85, trim, z, true)
  }
  const body: Vec2[] = [[-0.1, -0.31], [0.12, -0.4], [0.29, -0.29], [0.11, -0.21], [0, 0.52]]
  polyFan(m, xf, scalePts(body, s), trim, z + 0.25, [0.08 * s, -0.1 * s])
  flatDisc(m, xf, 0.06 * s, -0.34 * s, 0.075 * s, 0.075 * s, darkEye, 6, z + 0.55)
}

function drawBadger(m: Mesh, xf: Transform3, s: number, hw: number, primary: Vec4, trim: Vec4, z: number): void {
  const face: Vec2[] = [
    [-0.52, -0.36], [-0.31, -0.53], [0, -0.38], [0.31, -0.53],
    [0.52, -0.36], [0.28, 0.14], [0, 0.49], [-0.28, 0.14]
  ]
  polyFan(m, xf, scalePts(face, s), trim, z, [0, -0.04 * s])
  for (const side of [-1, 1]) {
    strokeStrip(m, xf, [[0.35 * side * s, -0.34 * s], [0.08 * side * s, 0.26 * s]], hw * 0.85, primary, z + 0.3, false)
    flatDisc(m, xf, 0.23 * side * s, -0.12 * s, 0.075 * s, 0.075 * s, darkEye, 6, z + 0.55)
  }
  flatDisc(m, xf, 0, 0.37 * s, 0.11 * s, 0.11 * s, darkEye, 6, z + 0.55)
}

const crestDrawers: Record<HouseCrest, (m: Mesh, xf: Transform3, s: number, hw: number, primary: Vec4, trim: Vec4, z: number) => void> = {
  lion: drawLion,
  serpent: drawSerpent,
  eagle: drawEagle,
  badger: drawBadger
}

/** Seven-point house crest shield kept under 180 triangles with optional detail stitching. */
export function drawHouseCrest(
  m: Mesh, xf: Transform3, scale: number, crest: HouseCrest,
  primary: Vec4, trim: Vec4, metal: Vec4, tiePin = false
): void {
  const outer = scalePts(shieldOutline, scale)
  const inner = scalePts(shieldOutline, scale * 0.86)
  const borderMat: Vec4 = tiePin ? metal : [trim[0], trim[1], trim[2], 19]
  const faceMat: Vec4 = [primary[0], primary[1], primary[2], tiePin ? 23 : 19]
  const animalMat: Vec4 = [trim[0], trim[1], trim[2], 18]
  polyFan(m, xf, outer, borderMat, 0.6, [0, 0])
  for (let i = 0; i < outer.length; i += 1) {
    const a = outer[i] ?? [0, 0]
    const b = outer[(i + 1) % outer.length] ?? [0, 0]
    const p0 = xf([a[0], a[1], 0])
    const p1 = xf([b[0], b[1], 0])
    const p2 = xf([b[0], b[1], 0.6])
    const p3 = xf([a[0], a[1], 0.6])
    emitTri(m, p0, p1, p2, [0, 0], [1, 0], [1, 1], borderMat)
    emitTri(m, p0, p2, p3, [0, 0], [1, 1], [0, 1], borderMat)
  }
  polyFan(m, xf, inner, faceMat, 1.0, [0, 0])
  const strokeHalfW = (tiePin ? 0.09 : 0.07) * scale
  crestDrawers[crest](m, xf, scale, strokeHalfW, faceMat, animalMat, 2.3)
  if (m.detail >= 0.5) {
    for (let i = 0; i < inner.length; i += 1) {
      const a = inner[i] ?? [0, 0]
      const b = inner[(i + 1) % inner.length] ?? [0, 0]
      for (const t of [0.22, 0.68]) {
        const px = a[0] + (b[0] - a[0]) * t
        const py = a[1] + (b[1] - a[1]) * t
        const dx = (b[0] - a[0]) * 0.14
        const dy = (b[1] - a[1]) * 0.14
        strokeStrip(m, xf, [[px * 0.92, py * 0.92], [(px + dx) * 0.92, (py + dy) * 0.92]], 0.025 * scale, animalMat, 1.5, false)
      }
    }
  }
}

const b12Font: readonly (readonly string[])[] = [
  ['110', '101', '110', '101', '110'], // B
  ['001', '010', '010', '010', '100'], // /
  ['010', '110', '010', '010', '111'], // 1
  ['110', '001', '010', '100', '111']  // 2
]

/** Crisp B/12 stroke badge; collapses to a slash and two ticks below 0.5 detail. */
export function drawB12Label(m: Mesh, xf: Transform3, width: number, height: number, fg: Vec4, full: boolean): void {
  if (!full) {
    strokeStrip(m, xf, [[-width * 0.14, height * 0.32], [width * 0.14, -height * 0.32]], height * 0.11, fg, 0, false)
    strokeStrip(m, xf, [[-width * 0.38, -height * 0.18], [-width * 0.24, -height * 0.18]], height * 0.11, fg, 0, false)
    strokeStrip(m, xf, [[width * 0.24, height * 0.18], [width * 0.38, height * 0.18]], height * 0.11, fg, 0, false)
    return
  }
  const cw = width / 15
  const ch = height / 5
  const hw = cw * 0.48
  const hh = ch * 0.48
  b12Font.forEach((rows, ci) => {
    const ox = -width * 0.5 + ci * 4 * cw
    rows.forEach((row, ry) => {
      const cy = -height * 0.5 + (ry + 0.5) * ch
      for (let rx = 0; rx < 3; rx += 1) {
        if (row[rx] !== '1') continue
        const cx = ox + (rx + 0.5) * cw
        polyFan(m, xf, [[cx - hw, cy - hh], [cx + hw, cy - hh], [cx + hw, cy + hh], [cx - hw, cy + hh]], fg, 0, [cx, cy])
      }
    })
  })
}
