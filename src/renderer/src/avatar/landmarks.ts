import type { Field } from './matte'

interface Point { x: number; y: number }
interface Patch extends Point {
  score: number
  pupil: number
  ring: number
  lid: number
  surround: number
  catchlight: number
}
interface Pair {
  score: number
  l: Patch
  r: Patch
  d: number
}
interface Image extends Field { grey: Uint8Array }
type Sample = (u: number, v: number) => number

const read = (a: ArrayLike<number>, i: number): number => a[i] ?? 0
const limit = (v: number): number => Math.min(1, Math.max(0, v))

function image(f: Field): Image {
  const grey = new Uint8Array(f.w * f.h)
  for (let i = 0; i < grey.length; i++) {
    const p = 4 * i
    grey[i] = (2 * read(f.data, p) + 5 * read(f.data, p + 1) + read(f.data, p + 2)) >> 3
  }
  return { ...f, grey }
}

function eyelid(at: Sample, s: number): number {
  const trough = (u: number): number => Math.min(at(u, s * 0.095), at(u, s * 0.14), at(u, s * 0.18))
  return (trough(-0.065) + trough(0) + trough(0.065)) / 3
}

// Each opposing ray pair must agree on its light/dark polarity. A single
// strong edge through the window is weaker than a closed eye socket.
function surround(at: Sample): { dark: number; bright: number } {
  const px = (u: number, v: number): number => (at(u, v) + at(u * 1.18, v * 1.18)) / 2
  const top = px(0, -0.24)
  const bottom = px(0, 0.24)
  const right = px(0.265, 0)
  const left = px(-0.265, 0)
  const se = px(0.19, 0.16)
  const sw = px(-0.19, 0.16)
  const ne = px(0.19, -0.16)
  const nw = px(-0.19, -0.16)
  return {
    dark: (Math.min(top, bottom) + Math.min(left, right) + Math.min(se, ne) + Math.min(sw, nw)) / 4,
    bright: (Math.max(top, bottom) + Math.max(left, right) + Math.max(se, ne) + Math.max(sw, nw)) / 4
  }
}

function irisTone(f: Image, x: number, y: number, d: number): number {
  const tint = (u: number, v: number): number => {
    const i = 4 * (Math.round(x + u * d) + Math.round(y + v * d) * f.w)
    const r = read(f.data, i)
    const g = read(f.data, i + 1)
    const b = read(f.data, i + 2)
    return g - 0.3 * r - 0.7 * b
  }
  const side = (u: number): number => (tint(u, 0) + tint(u, 0.06)) / 2
  const iris = (side(-0.09) + side(-0.045) + side(0.045) + side(0.09)) / 4
  const coat = (side(-0.25) + side(0.25) + tint(0, -0.25) + tint(0, 0.25)) / 4
  return limit((iris - coat - 3) / 17) + limit((iris - 8) / 32) * 0.4
}

// Distances are fractions of the trial interocular distance d. Discard
// the brightest centre sample to tolerate a catchlight across a slit pupil.
function eye(f: Image, x: number, y: number, d: number): Patch | undefined {
  const centerOffset = y * f.w + x
  const at = (u: number, v: number): number => read(f.grey, centerOffset + Math.round(u * d) + Math.round(v * d) * f.w)
  const core = at(0, 0)
  const above = at(0, -0.045)
  const below = at(0, 0.045)
  const pupil = (core + above + below - Math.max(core, above, below)) / 2
  const l = at(-0.105, 0.025)
  const r = at(0.105, 0.025)
  const brow = at(0, -0.15)
  if (Math.min(pupil, brow) > 110 || Math.max(l, r, below) < 32) return
  if (Math.max(l, r, below, above, core) - Math.min(pupil, brow) < 8) return
  const iris = (s: number, v: number): number =>
    (v + at(s * 0.07, -0.015) + at(s * 0.075, 0.055) + at(s * 0.125, 0.055)) / 4
  const left = iris(-1, l)
  const right = iris(1, r)
  const ring = (left + right) / 2
  const top = eyelid(at, -1)
  const low = eyelid(at, 1)
  const lid = (top + low) / 2
  const { dark: inside, bright: outside } = surround(at)
  const spot = (u: number): number => Math.max(at(u, 0), at(u, -0.045), at(u, -0.082))
  const glint = Math.max(spot(-0.045), spot(0), spot(0.045))
  const asym = Math.abs(left - right)
  const center = limit((ring - pupil - asym * 0.35) / 80)
  const rim = limit((ring - lid - Math.abs(top - low) * 0.2) / 80)
  const dark = limit((inside - 0.25 * pupil - 0.4 * lid - 0.35 * ring - asym * 0.35) / 100)
  const light = ((core + below + above) / 3 + ring * 2) / 3
  const bright = limit((light - Math.max(outside, lid) - asym * 0.15) / 100)
  const gleam = limit((glint - Math.max(ring, pupil) - 20) / 100)
  const score = center + 0.95 * rim + 3 * bright + 2.25 * dark + 0.65 * gleam
    - Math.min(pupil, lid) / 110 - pupil / 190 - asym / 185
  if (score < 0.9) return
  const catchlight = limit((glint - ring - 25) / 75) * limit((glint - 135) / 55)
  return { x, y, score: score + 1.25 * irisTone(f, x, y, d), pupil, ring, lid, surround: (inside + outside) / 2, catchlight }
}

function retain(cells: Map<number, Patch>, index: number, hit: Patch): void {
  const prev = cells.get(index)
  if (!prev || hit.score > prev.score) cells.set(index, hit)
}

// Keep one local maximum per cell at each scale so a strong whisker
// highlight cannot crowd every other eye out of the shortlist.
function candidates(f: Image, d: number): Patch[] {
  const cell = 0.13 * d
  const stride = Math.ceil(f.w / cell)
  const step = Math.max(1, Math.round(d / 34))
  // The farthest point on either side is the outer surround sample.
  const margin = Math.ceil(0.265 * 1.18 * d)
  const best = new Map<number, Patch>()
  for (let y = Math.ceil(Math.max(0.08 * f.h, 0.32 * d)); y < Math.min(0.79 * f.h, f.h - 0.38 * d); y += step) {
    for (let x = margin; x < f.w - margin; x += step) {
      if (f.fg(x, y) < 0.3) continue
      const hit = eye(f, x, y, d)
      const index = Math.floor(x / cell) + Math.floor(y / cell) * stride
      if (hit) retain(best, index, hit)
    }
  }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, 105)
}

// Triangular leather, lighter whisker pads and a local pink excess are
// complementary cues. A black nose or a short muzzle need not show pink.
function muzzle(at: Sample, pink: Sample): number {
  let peak = 0
  for (let v = 0.29; v < 0.8; v += 0.055) {
    for (let u = -0.16; u <= 0.16; u += 0.04) {
      const leather = (at(u - 0.07, v) + at(u + 0.07, v) + at(u, v + 0.055)) / 3
      const whiskers = Math.min(at(u - 0.21, v + 0.08), at(u + 0.21, v + 0.08))
      const edge = (at(u, v - 0.125) + whiskers + at(u, v + 0.16)) / 3 - leather
      const color = pink(u, v) - pink(u, v - 0.13)
      const falloff = Math.abs(v - 0.5) + 1.6 * Math.abs(u)
      peak = Math.max(peak, limit(edge / 95) + limit(color / 65) - falloff)
    }
  }
  return peak
}

// Express the constellation in the pair’s rotated coordinate system.
// Ears may be folded or cropped. Most of the central face must be present.
function context(f: Image, l: Point, r: Point): number {
  const dx = r.x - l.x
  const dy = r.y - l.y
  const x = (u: number, v: number): number => (r.x + l.x) / 2 + dx * u - dy * v
  const y = (u: number, v: number): number => (r.y + l.y) / 2 + dy * u + dx * v
  const fg = (u: number, v: number): number => f.fg(x(u, v), y(u, v))
  const pixel = (n: number, size: number): number => Math.max(0, Math.min(size - 1, Math.round(n)))
  const p = (u: number, v: number): number => pixel(x(u, v), f.w) + f.w * pixel(y(u, v), f.h)
  const at = (u: number, v: number): number => read(f.grey, p(u, v))
  const pink = (u: number, v: number): number => {
    const i = p(u, v) * 4
    return read(f.data, i) - read(f.data, i + 1) - Math.abs(read(f.data, i + 1) - read(f.data, i + 2)) * 0.5
  }
  const ears = (s: number): number => fg(s * 0.82, -0.85) + fg(s, -1.07) - fg(s * 1.45, -1.05)
  let face = 0
  let symmetry = 0
  for (const v of [-0.5, -0.25, 0, 0.3, 0.62]) {
    for (const u of [0.14, 0.38, 0.66, 0.86]) {
      face += fg(-u, v) + fg(u, v)
      symmetry += limit(Math.abs(at(-u, v) - at(u, v)) / 90)
    }
  }
  if (face < 23) return -Infinity
  return 2 * (face / 40 - 1) - symmetry / 15 + 0.23 * (ears(-1) + ears(1)) + 1.3 * muzzle(at, pink)
}

function pair(f: Image, l: Patch, r: Patch, d: number, floor: number): number {
  const dx = r.x - l.x
  const dy = r.y - l.y
  if (Math.abs(dy) > 0.57 * dx) return -Infinity
  const span = Math.sqrt(dx * dx + dy * dy) / d
  if (span < 0.8 || span > 1.23) return -Infinity
  const similarity = Math.abs(l.ring - r.ring) + Math.abs(l.pupil - r.pupil)
    + 0.55 * Math.abs(l.lid - r.lid) + 0.4 * Math.abs(l.surround - r.surround)
  const placement = Math.abs((l.x + r.x) / f.w - 1) + Math.abs((l.y + r.y) / f.h - 0.75)
  const score = 0.6 * (l.score + r.score) + 0.8 * Math.min(l.score, r.score)
    - similarity / 200 - 0.8 * placement - Math.abs(dy) / dx - 3 * Math.abs(span - 1)
    + 0.65 * Math.min(l.catchlight, r.catchlight) - 0.25 * limit((Math.min(l.pupil, r.pupil) - 65) / 35)
  // At best the two ear terms add 0.92 and the muzzle adds 2.6.
  if (score + 3.52 <= floor) return -Infinity
  return score + context(f, l, r)
}

// Recenter a rim response using the local iris and socket. Input samples
// stay within the same bounds as the coarse scan at this scale.
function refine(f: Field, p: Patch, d: number): Point {
  let count = 0
  let sx = 0
  let sy = 0
  let pupilY = 0
  let core = 0
  const step = Math.ceil(d / 90)
  for (let j = -Math.floor(d * 0.18); j <= d * 0.18; j += step) {
    for (let i = -Math.floor(d * 0.27); i <= d * 0.27; i += step) {
      const offset = 4 * (p.x + i + (p.y + j) * f.w)
      const r = read(f.data, offset)
      const g = read(f.data, offset + 1)
      const b = read(f.data, offset + 2)
      const green = g - (r + b) / 2
      const yellow = Math.min(r, g) - b
      const blue = (g + b) / 2 - r
      const color = Math.max(green, yellow - 1.35 * Math.max(0, r - g), blue * 2)
      const dark = limit((p.surround - p.ring - 35) / 42) * limit((p.surround - g) / 105)
      const weight = (dark + limit((color - 6) / 14) ** 2) * limit(1.4 - (i / (d * 0.27)) ** 2 - (j / (d * 0.18)) ** 2)
      count += weight
      sx += i * weight
      sy += j * weight
      const shadow = limit((p.ring - g - 20) / 60) * limit(1 - (i / (d * 0.12)) ** 2 - (j / (d * 0.17)) ** 2)
      core += shadow
      pupilY += j * shadow
    }
  }
  const mass = Math.max(count, 0.018 * (d / step) ** 2)
  // Weak irises can be outshone by coloured fur. Dark coats can merge
  // with the pupil, so only a lighter surround supports a vertical shift.
  const irisX = limit((p.ring - 40) / 60) * sx / mass
  const shadowY = limit((p.surround - 65) / 55) * pupilY / Math.max(core, 0.008 * (d / step) ** 2)
  return { x: p.x + 0.92 * irisX, y: p.y + 0.2 * sy / mass + 0.8 * shadowY }
}

function shortlist(f: Image, d: number): Pair[] {
  const points = candidates(f, d)
  const possible: Pair[] = []
  let floor = 1
  for (const l of points) {
    for (const r of points) {
      const score = pair(f, l, r, d, floor)
      if (score > floor) {
        possible.push({ l, r, score, d })
        floor = Math.max(floor, score - 2)
      }
    }
  }
  return possible.sort((a, b) => b.score - a.score).slice(0, 12)
}

function offset(a: Pair, b: Pair): number {
  const gap = (p: Point, q: Point): number => Math.hypot(p.x - q.x, p.y - q.y)
  return (gap(a.l, b.l) + gap(a.r, b.r)) / (a.d + b.d)
}

function agreement(a: Pair, b: Pair): number {
  return a.d === b.d ? 0 : b.score * limit(1.4 - 6 * offset(a, b))
}

// Uncorrelated pixel noise produces accidental high-contrast matches at
// every scale. Compare adjacent pixels with samples several pixels away.
function noisy(f: Image): boolean {
  let near = 0
  let far = 0
  let steps = 0
  let flat = 0
  const step = Math.max(1, Math.ceil(Math.max(f.w, f.h) / 72))
  for (let y = 0; y < f.h; y += step) {
    for (let x = 0; x < f.w - 7; x += step) {
      const i = y * f.w + x
      const change = Math.abs(read(f.grey, i) - read(f.grey, i + 1))
      near += change
      flat += Number(change === 0)
      steps++
      far += Math.abs(read(f.grey, i) - read(f.grey, i + 7))
    }
  }
  // Also reject block patterns with flat runs separated by abrupt jumps.
  return near > 0.8 * far || (flat > 0.83 * steps && far > 32 * steps)
}

// Multiple near-tied responses on a slit, lid and iris should yield
// one stable centre. Never merge candidates on unrelated parts of the image.
function consensus(f: Image, ranked: Pair[], best: Pair): [Point, Point] {
  const a = { x: 0, y: 0 }
  const b = { x: 0, y: 0 }
  let weight = 0
  for (const candidate of ranked.slice(0, 12)) {
    if (offset(best, candidate) > 0.25) continue
    const w = Math.max(0, 1 + candidate.score - best.score)
    const l = refine(f, candidate.l, candidate.d)
    const r = refine(f, candidate.r, candidate.d)
    a.x += l.x * w
    a.y += l.y * w
    b.x += r.x * w
    b.y += r.y * w
    weight += w
  }
  return [{ x: a.x / weight, y: a.y / weight }, { x: b.x / weight, y: b.y / weight }]
}

function nestedPeak(outer: Pair, inner: Pair): boolean {
  if (inner.d > outer.d * 0.44) return false
  const x = (inner.l.x + inner.r.x) / 2
  const y = (inner.l.y + inner.r.y) / 2
  const near = (p: Point): boolean => Math.hypot(p.x - x, p.y - y) < outer.d * 0.21
  return near(outer.l) || near(outer.r)
}

function search(f: Image): [Point, Point] | undefined {
  if (noisy(f)) return
  const possible: Pair[] = []
  const size = Math.min(f.w, f.h)
  for (let d = Math.max(19, 0.075 * size); d <= 0.55 * size; d *= 1.22) {
    possible.push(...shortlist(f, d))
  }
  // Isolated peaks from fur and background clutter seldom recur at nearby scales.
  const ranked = possible.map(candidate => {
    let support = 0
    for (const other of possible) support = Math.max(support, agreement(candidate, other))
    // A coherent close-up can also contain two high responses within
    // a single iris at a smaller scale. Prefer the supported larger fit.
    const room = Math.min(candidate.l.x, f.w - candidate.r.x) / candidate.d
    const portrait = room > 0.62 && possible.some(p => nestedPeak(candidate, p)) ? limit(support / 2) : 0
    return { ...candidate, score: 0.75 * candidate.score + 0.25 * support + 1.2 * portrait }
  }).sort((a, b) => b.score - a.score)
  const best = ranked[0]
  if (!best || best.score <= 2.9) return
  // Two unrelated fits of similar strength are ambiguous.
  if (ranked.some(other => other.score > best.score * 0.97 && offset(best, other) > 0.24)) return
  return consensus(f, ranked, best)
}

export function locateEyes(f: Field): { found: boolean; eyes: [Point, Point]; side: number } {
  const best = search(image(f))
  if (best) return { found: true, eyes: best, side: 0 }
  return { found: false, eyes: [{ x: 0.39 * f.w, y: 0.4 * f.h }, { x: 0.61 * f.w, y: 0.4 * f.h }], side: 0 }
}
