import { abs, cos, max, min, mix, PI, sin, tau } from './mesh'
import { opticalTransform } from './fit'
import { palettes } from './palettes'
import { cushion, dye, effectiveSegs, rounded } from './tailoring'
import type { ItemContext, ItemDrawers, Transform3, Vec2, Vec3, Vec4 } from './types'

// Eyewear by outline: one unit outline (x outward, y down) gives the lenses, the rim, the temple root and the
// bridge; an item only picks its outline, sizes, inks and extras. Glass goes in the transparent pass.

export interface Frames {
  readonly shape: (a: number) => Vec2
  /** Minimum outline samples for both the rim and the pane, including at export detail. */
  readonly minSegments?: number
  /** Lens half-width and half-height in design units. */
  readonly size: Vec2
  readonly rim: Vec4
  readonly rimR: number
  readonly tint: string
  /** Base opacity of the lens tint. */
  readonly alpha?: number
  /** Outline angle of the temple root and of the bridge end. */
  readonly temple?: number
  readonly bridge?: number
  /** Bridge sag in design units; 0 for a straight bar. */
  readonly sag?: number
  /** Which eyes get a lens (a monocle has one); no temples for frames clipped to the nose. */
  readonly sides?: readonly number[]
  readonly temples?: false
  readonly extra?: (c: ItemContext, G: Transform3, lens: LensPoint) => void
}

export type LensPoint = (s: number, r: number, a: number, dz?: number) => Vec3

function lensPoint(f: Frames): LensPoint {
  return (s, r, a, dz = 0) => {
    const [X, Y] = f.shape(a)
    const x = X * r
    const y = Y * r
    return [s * (84 + f.size[0] * x), 366 + f.size[1] * y, 213 - 15 * x - 6 * (x * x + y * y) + dz]
  }
}

export function frames(c: ItemContext, f: Frames): void {
  const { m, q, glass } = c
  // Frames on temples slip on a nod (fit.ts opticalTransform); strapped goggles, monocles and pince-nez hold.
  const G = opticalTransform(q, c.head, f.temples !== false && !f.sides)
  const lens = lensPoint(f)
  const segs = effectiveSegs(m, 48, f.minSegments ?? 16)
  if (glass) {
    const tint = dye(f.tint, 'glass')
    // The glint channel (motion rows on flash, cut and pan) sweeps the glass shader's soft highlight band (D.xy) over
    // the middle of each lens and back, at offsets -0.6..0.6 of the lens, fading in and out by alpha so it never runs
    // along the rim. The lens coordinates are not mirrored, so one light slants and moves both streaks the same way.
    const g = min(1, max(0, q.glint ?? 0))
    // At rest (g 0) the attributes are exactly the plain lens's.
    const detail: Vec4 = [g > 0 ? mix(-0.6, 0.6, g) : 0, sin(PI * g) ** 0.5, 0, f.alpha ?? 0.14]
    for (const s of f.sides ?? [-1, 1]) {
      m.grid(segs, 8, (u, v) => {
        const r = max(0.0001, v)
        m.point(G(lens(s, r, tau * u)), [s * r * cos(tau * u), r * sin(tau * u)], tint, detail)
      }, s > 0)
    }
    return
  }
  for (const s of f.sides ?? [-1, 1]) {
    m.tube((u) => G(lens(s, 1, tau * u)), f.rimR, f.rim, segs, 6)
    if (f.temples === false) continue
    // Temples end under the cheek fur (x <= 150), as the classic frames do.
    const [x, y, z] = lens(s, 1, f.temple ?? -0.35)
    m.tube((u) => G([x + s * (150 - abs(x)) * sin(u * PI / 2) - s * 7 * u ** 8, y - 34 * u + 10 * u ** 4, z - u * 196]), max(2.2, f.rimR * 0.75), f.rim, 23)
  }
  if (!f.sides) bridge(c, G, lens(1, 1, f.bridge ?? PI), f)
  f.extra?.(c, G, lens)
}

function bridge({ m }: ItemContext, G: Transform3, [x, y, z]: Vec3, f: Frames): void {
  const sag = f.sag ?? 6
  m.tube((u) => G([mix(-x, x, u), y - sag * sin(PI * u), z + 3 * sin(PI * u)]), max(2.2, f.rimR * 0.85), f.rim, 12)
}

const horn: Frames = {
  shape: (a) => rounded(a, 0.3), size: [60, 40], rim: dye('#3d2a22', 'enamel'), rimR: 5.5, tint: '#8d6fd8', bridge: -2.6,
  extra: ({ m }, G, lens) => {
    for (const s of [-1, 1]) {
      const [x, y, z] = lens(s, 1, -0.35)
      m.oval([x, y, z + 5.5], [4.2, 3.8, 2.5], dye(palettes.W1[4], 'metal'), G, 8)
    }
  }
}

const browline: Frames = {
  shape: (a) => rounded(a, 0.55), size: [62, 42], rim: dye(palettes.A6[4], 'metal'), rimR: 2, tint: '#9fb4bf',
  bridge: 1.5 * PI - 0.35, sag: 2,
  // Tortoiseshell brow bars, the bridge mended with two overlapping turns of paper tape.
  extra: ({ m }, G, lens) => {
    const bar = dye('#6b4a2e', 'enamel')
    for (const s of [-1, 1]) m.tube((u) => G(lens(s, 1, mix(PI * 1.04, PI * 1.96, u), 2)), (u) => 3 + 3.2 * sin(PI * u) ** 0.4, bar, 24, 6)
    const [, y, z] = lens(1, 1, 1.5 * PI - 0.35)
    cushion(m, G, [0, y - 2, z + 3], [20, 9, 5], dye(palettes.A1[3], 'paper'), 0.3, 6)
    const wrap: Transform3 = ([x, v, w]) => G([x + 0.36 * v, y - 2 + v, z + 3 + w])
    cushion(m, wrap, [2, 0, 0], [7, 10, 6], dye('#f2efe6', 'paper'), 0.3, 6)
  }
}

// Classic heart curve, y down. Its area centroid sits on the eye: centring the bounding box instead put the wide lobes,
// which carry the look, about 12 design units above the eye, because the tip is long and thin.
export const heart = (a: number): Vec2 => [
  sin(a) ** 3 * 16 / 17,
  -(13 * cos(a) - 5 * cos(2 * a) - 2 * cos(3 * a) - cos(4 * a)) / 17 + 0.05
]

// Angle 0 of a lens outline points out from the nose, as on the other shapes, so the glass coordinates (and the glint
// across them) run the same way on both lenses: the heart curve starts at its top cusp, a quarter turn earlier.
const hearts: Frames = {
  shape: (a) => heart(a + PI / 2), minSegments: 40, size: [56, 50], rim: dye(palettes.A1[4], 'metal'), rimR: 3.2,
  tint: '#db5264', alpha: 0.25, temple: 1.7 - PI / 2, bridge: 4.5 - PI / 2, sag: 3
}

// Flat-topped hexagon with slightly softened corners.
const hexagon = (a: number): Vec2 => {
  const k = ((a % (PI / 3)) + PI / 3) % (PI / 3)
  const r = cos(PI / 6) / cos(k - PI / 6) * 0.97 + 0.03
  return [r * cos(a), r * sin(a)]
}

const honeycomb: Frames = {
  shape: hexagon, size: [56, 48], rim: dye(palettes.W4[4], 'metal'), rimR: 2.8, tint: palettes.W4[2], alpha: 0.17,
  // Seat the bridge on a flat. At export detail the rim skips the inner corner.
  temple: -0.3, bridge: PI + 0.25, sag: 4
}

/** One wrap visor across both eyes with scan lines that scroll down, 5 sweeps per 10 s. */
function scanlineVisor(c: ItemContext): void {
  const { m, q, glass } = c
  const G = opticalTransform(q, c.head)
  const [, , rail, cyan] = palettes.N1
  const at = (x: number, y: number, dz = 0): Vec3 => [150 * x, 368 + 34 * y * (1 - 0.25 * x * x), 222 - 70 * x * x + dz]
  if (glass) {
    m.grid(effectiveSegs(m, 40, 20), 6, (u, v) =>
      m.point(G(at(mix(-1, 1, u), mix(-1, 1, v))), [mix(-1, 1, u), mix(-0.4, 0.4, v)], dye('#1b2a3a', 'glass'), [0, 0, 0, 0.3]))
    return
  }
  const frame = dye(rail, 'enamel')
  const scan = dye(cyan, 'glow')
  m.tube((u) => G(at(mix(-1.02, 1.02, u), -1.08, 1)), 3.2, frame, 32, 6)
  m.tube((u) => G(at(mix(-1.02, 1.02, u), 1.06, 1)), 2.6, frame, 32, 6)
  for (let i = 0; i < 4; i += 1) {
    const y = -0.9 + 1.8 * ((((q.time * 0.5 + i / 4) % 1) + 1) % 1)
    m.tube((u) => G(at(mix(-0.9, 0.9, u), y, 2)), 1.8, scan, 32, 5)
  }
  c.light(G, at(0, 0, 2), 34, scan, 0.7)
  for (const s of [-1, 1]) {
    m.tube((t) => G(at(s * 1.02, mix(-1.08, 1.06, t), 1)), 3.2, frame, 4, 6)
    const [x, y, z] = at(s * 1.02, -0.6)
    m.tube((u) => G([x, y - 10 * u, z - 170 * u]), 2.6, frame, 12)
  }
}

export const lensItems = {
  'school-horn-rectangles': { glass: true, draw: (c) => { frames(c, horn) } },
  'alley-taped-browline': { glass: true, draw: (c) => { frames(c, browline) } },
  'alley-heart-lenses': { glass: true, draw: (c) => { frames(c, hearts) } },
  'neon-scanline-visor': { glass: true, draw: scanlineVisor },
  'school-honeycomb-rims': { glass: true, draw: (c) => { frames(c, honeycomb) } }
} satisfies ItemDrawers

