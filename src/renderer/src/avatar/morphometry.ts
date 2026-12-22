import { mix, smooth } from './mesh'
import { avg, clamp, earPigment, light, outline, type Face } from './portrait'
import type { CatProfile, CatShape, Vec2, Vec3 } from './types'

type Inside = ReturnType<typeof outline>
const sides = [-1, 1]
const median = (a: number[], fallback: number): number => a.sort((x, y) => x - y)[Math.floor(a.length / 2)] ?? fallback

// Measure through the matte in the eye frame. Two outside samples reject
// thin gaps. The frame itself is never a silhouette, even on a tight crop.
function ray(f: Face, inside: Inside, u: number, v: number, du: number, dv: number): number {
  for (let i = 0; i <= 78; i++) {
    if (!f.inFrame(u, v)) break
    if (!inside(u, v) && !inside(u + 3 * du, v + 3 * dv)) return i * 0.02
    u += du
    v += dv
  }
  return NaN
}

interface Band { width: number; support: number; rough: number }

function band(f: Face, inside: Inside, v: number, radius: number): Band {
  const widths: number[] = []
  const bends: number[] = []
  for (const s of sides) {
    // Discard clipped temples even when the edge of the matte curves
    // back into this band on a tilted head.
    if (!f.inFrame(s * 0.94, 0)) continue
    const rows: number[] = []
    for (let j = -8; j <= 8; j++) {
      const h = v + radius * j / 8
      if (!f.inFrame(s * 0.91, h)) continue
      const start = h < 0.42 ? 0.61 : 0.36
      const r = start + ray(f, inside, s * start, h, s * 0.02, 0)
      if (r > start + 0.02 && r < 2.05) rows.push(r)
    }
    if (rows.length < 9) continue
    widths.push(median([...rows], 0))
    // Subtract the local slope. A smooth wedge isn't a broken-up fur edge.
    for (let i = 2; i < rows.length; i++) {
      const a = rows[i - 2] ?? 0
      const b = rows[i - 1] ?? 0
      const c = rows[i] ?? 0
      bends.push(clamp((Math.abs(a - 2 * b + c) - 0.018) * 15))
    }
  }
  // A shoulder behind one side can extend past the opposite cheek. Limit
  // that extrapolation and shrink one-sided estimates towards the prior.
  const near = Math.min(...widths)
  const width = avg(widths.map(w => Math.min(w, near + 0.48))) * 2
  const support = widths.length === 2 ? 1 : widths.length * 0.65
  return { width: mix(2.36, width, support), support, rough: avg(bends) }
}

interface Ear { height: number; center: number; width: number }

type Pinnae = Required<Pick<CatShape, 'earHeight' | 'earWidth' | 'earSpread' | 'fold'>> & { earTips: [Vec2, Vec2]; observed: boolean }

function earPeak(f: Face, inside: Inside, base: number, s: number): Ear | undefined {
  // The rim can flare farther than the root. Follow the contiguous
  // cross-section above the temple as well as the vertical ray.
  const columns = []
  for (let i = 0; i < 54; i++) {
    const x = 0.48 + i * 0.02
    const u = s * x
    let y = 0.46 + ray(f, inside, u, -0.46, 0, -0.02)
    for (const h of [base, base + 0.29]) {
      if (inside(u, -h) && inside(u - s * 0.08, -h)) y = Math.max(y, h + ray(f, inside, u, -h, 0, -0.02))
    }
    if (!Number.isFinite(y)) return
    if (y > 0.48) columns.push({ x, y })
  }
  if (columns.length < 12) return
  const peak = columns.sort((a, b) => b.y - a.y).slice(0, 5)
  const height = avg(peak.map(p => p.y)) - base
  const center = avg(peak.map(p => p.x))
  const width = columns.filter(p => p.y > base + height * 0.45).length * 0.02
  if (width < 0.8) return { height, center, width }
}

function ears(f: Face, inside: Inside, breadth: number): Pinnae {
  const top = (u: number): number => 0.46 + ray(f, inside, u, -0.46, 0, -0.02)
  const crown = Array.from({ length: 15 }, (_, i) => top((i - 7) * 0.04)).filter(h => h > 0.5 && h < 1.42)
  const base = median(crown, 0.88)
  const peaks: Ear[] = []
  if (crown.length > 7) {
    for (const s of sides) {
      const peak = earPeak(f, inside, base, s)
      if (peak) peaks.push(peak)
    }
  }
  // A folded ear requires both sides and an observable central crown.
  const highest = Math.max(...peaks.map(p => p.height))
  const fold = crown.length > 9 && peaks.length === 2 && highest > -0.12 ? smooth(0.23, 0.055, highest) : 0
  const raised = peaks.filter(p => p.height > 0.12)
  const fallback = 0.61 - 0.22 * smooth(2.7, 3.08, breadth)
  const height = raised.length ? clamp(avg(raised.map(p => p.height)) + 0.08, 0.32, 0.97) : fallback
  const spread = raised.length ? clamp(2 * avg(raised.map(p => p.center)), 1.65, 2.65) : 2.04
  const width = raised.length ? clamp(1 + (avg(raised.map(p => p.width)) - 0.44) * 0.72, 0.82, 1.3) : 1
  const earHeight = mix(height, 0.105, fold)
  const tip = (s: number): Vec2 => f.xy(s * spread / 2, -base - earHeight)
  return { observed: raised.length > 0, earTips: [tip(-1), tip(1)], earHeight, earWidth: width, earSpread: spread, fold }
}

// Prefer the dark lid just beyond each iris. Weak rims, inconsistent
// heights or a single eye have very little influence on the resting pose.
function openness(f: Face): number {
  const eye = (x: number): number => {
    const lid = (s: number): number => {
      const row = (v: number): number => avg([-0.09, -0.06, 0.06, 0.09].map(u => light(f.pixel(x + u, s * v))))
      let peak = 0
      let depth = 0.14
      for (let j = 7; j <= 20; j++) {
        const v = j / 100
        const edge = row(v - 0.045) + row(v + 0.04) - 2 * row(v)
        if (edge > peak) {
          peak = edge
          depth = v
        }
      }
      return mix(0.14, depth, smooth(12, 54, peak))
    }
    return lid(-1) + lid(1)
  }
  const a = eye(-0.5)
  const b = eye(0.5)
  return clamp(1 + (a + b - 0.56) * 0.93 * smooth(0.14, 0.04, Math.abs(a - b)), 0.83, 1.1)
}

interface Texture { fine: number; relief: number }

function texture(f: Face): Texture {
  const fine: number[] = []
  const relief: number[] = []
  const t = 1 / f.d
  for (const [x, y] of [[0, -0.39], [-0.68, 0.3], [0.68, 0.3]] as const) {
    for (let j = -5; j <= 5; j++) {
      for (let i = -7; i <= 7; i++) {
        const u = x + i * 0.02
        const v = y + j * 0.02
        if (f.fg(u, v) < 0.9) continue
        const at = (a: number, b: number): number => light(f.pixel(u + a, v + b))
        const detail = (r: number): number => Math.abs(at(0, 0) - (at(r, 0) + at(-r, 0) + at(0, r) + at(0, -r)) / 4)
        fine.push(detail(t))
        relief.push(detail(Math.max(2 * t, 0.045)))
      }
    }
  }
  return { fine: median(fine, 0), relief: median(relief, 0) }
}

interface Measurements { cheek: Band; jaw: Band; mane: Band }

type Coat = Pick<CatProfile, 'coat' | 'lengthScale' | 'density' | 'fluff'>

function coatProfile(f: Face, fur: Vec3, m: Measurements, earHeight: number, fold: number, fullness: number): Coat {
  const { cheek, jaw, mane } = m
  const { fine, relief } = texture(f)
  const rough = smooth(0.07, 0.46, (cheek.rough + jaw.rough) / 2)
  const wide = smooth(2.49, 3.17, cheek.width)
  // A voluminous ruff can exceed the jaw scan. Do not interpret a
  // missing lower edge as a narrow jaw when the cheek is still visible.
  const lower = jaw.support ? jaw.width : cheek.width
  const collar = smooth(2.48, 3.32, mix(lower, mane.width, 0.5 * mane.support))
  const fibres = smooth(1.6, 9, fine)
  // A peach cast by itself is common on white and ginger cats. Require
  // exposed, large ears, a narrow jaw and relatively smooth skin as well.
  const pink = smooth(3, 11, fur[0] - fur[1]) * smooth(19, 5, Math.abs(fur[1] - fur[2]))
  const smoothSkin = smooth(0.68, 0.35, fine / Math.max(2, relief))
  const exposed = cheek.support * smooth(2.28, 1.95, cheek.width) * smooth(0.48, 0.64, earHeight)
  const bare = pink * exposed * smoothSkin * smooth(28, 60, f.d)
  const volume = (0.55 * wide + 0.45 * collar) * (1 - fold * 0.65) * smooth(1.92, 2.56, lower)
  const shag = smooth(0.31, 0.84, volume * (0.74 + 0.17 * fibres + 0.24 * rough))
  const narrowNeck = smooth(2.13, 1.76, mane.width) * smooth(0.2, 0.06, jaw.rough)
  const plush = clamp(0.06 + 0.77 * fullness + 0.2 * fibres + 0.18 * fold - 0.35 * shag - 0.28 * narrowNeck) * (1 - bare)
  const ruff = 1.59 + 0.33 * collar + 0.25 * smooth(2.88, 3.19, cheek.width)
  const length = mix(0.56 + 0.72 * plush + 0.02 * rough, ruff, shag)
  const lengthScale = mix(length, 0.13, bare)
  const density = (0.68 + 0.61 * plush + 0.52 * shag) * (1 - 0.95 * bare)
  const sheen = mix(clamp(0.96 - 0.72 * plush - 0.35 * shag), 0.47, bare)
  const coatType = bare > 0.65 ? 'hairless' : shag > 0.5 ? 'longhair' : plush > 0.51 ? 'plush' : 'sleek'
  const fluff = clamp((lengthScale - 0.68) / 1.55)
  return { coat: { coatType, bare, plushness: plush, shagginess: shag, sheen }, density, lengthScale, fluff }
}

type Anatomy = Pick<CatProfile, 'shape' | 'earTips' | 'innerEar' | 'faceWidth'> & Coat

export function anatomy(f: Face, fur: Vec3, noseDepth: number): Anatomy {
  const inside = outline(f, fur)
  const brow = band(f, inside, -0.16, 0.09)
  const cheek = band(f, inside, 0.26, 0.135)
  const jaw = band(f, inside, 0.65, 0.14)
  const mane = band(f, inside, 1.12, 0.16)
  const outer = clamp(cheek.width, brow.width - 0.5, brow.width + 0.5)
  const width = clamp(0.83 * outer + 0.17 * brow.width, 1.76, 3.06)
  const { observed, earTips, ...ear } = ears(f, inside, width)
  const short = smooth(0.77, 0.3, noseDepth)
  const lower = mix(0.5, smooth(0.67, 1.13, jaw.width / width), jaw.support)
  const broad = smooth(1.91, 2.76, width)
  const cheekFullness = clamp(0.53 * broad + 0.23 * lower + 0.24 * short + 0.09 * ear.fold)
  const taper = clamp(1 - (0.43 * lower + 0.38 * broad + 0.19 * short))
  const muzzleWidth = clamp(0.87 + 0.12 * lower + 0.14 * short + 0.07 * broad, 0.87, 1.2)
  const aspect = clamp(1.21 + 0.33 * (width - 2.36), 1.01, 1.44)
  const shape = { ...ear, aspect, cheekFullness, taper, muzzleWidth, eyeOpenness: openness(f) }
  // A rig default on clipped ears provides no evidence of exposed skin.
  const coat = coatProfile(f, fur, { cheek, jaw, mane }, observed ? ear.earHeight : 0, ear.fold, cheekFullness)
  return { shape, earTips, faceWidth: width * f.d, innerEar: earPigment(f, inside, fur), ...coat }
}
