import { hairRadius, type Mesh } from './mesh'
import type { CatCoat } from './types'

// Deterministic tapered guard hairs grow from the animated mesh. Barycentric
// sampling keeps the hair roots attached through blinks and head turns.
export function comb(
  m: Mesh, density = 1, extra: readonly (readonly [number, number])[] = [], coat?: CatCoat
): void {
  const shag = coat?.shagginess ?? 0
  const velvet = coat?.plushness ?? 0
  const scatter = 0.64 - 0.28 * velvet - 0.32 * (coat?.sheen ?? 0)
  const a = m.vertices
  const idx = m.indices
  let seed = 73453
  let saved = seed
  let range = 0
  const root = new Float64Array(16)
  const random = (): number => (((seed = (Math.imul(seed, 1664525) + 1013904223) | 0)) >>> 0) / 4294967296
  for (let i = 0; i < m.fur; i += 6) {
    // Extra palm and neck rows must not reshuffle guard hairs on the face.
    if (i === extra[range]?.[1]) {
      seed = saved
      range += 1
    }
    if (i === extra[range]?.[0]) saved = seed
    const A = (idx[i] ?? 0) * 16
    const B = (idx[i + 1] ?? 0) * 16
    const C = (idx[i + 2] ?? 0) * 16
    const u = random()
    const v = random() * (1 - u)
    const w = 1 - u - v
    // The root's vertex record: every channel blended alike, in one loop (16 inlined calls overran V8's inlining budget).
    for (let c = 0; c < 16; c += 1) root[c] = u * (a[A + c] ?? 0) + v * (a[B + c] ?? 0) + w * (a[C + c] ?? 0)
    const sample = (k: number): number => root[k] ?? 0
    const nz = sample(5)
    const h = sample(12)
    const j = sample(13)
    const k = sample(14)
    const l = Math.sqrt(h * h + j * j + k * k)
    const reach = random()
    const curl = (random() - 0.5) * scatter
    const shine = random()
    random() // was the hair width, now coverage in the shader (from shine); kept so the hairs stay where they were
    if (l < 2 || nz < -0.36 || shine < 1 - density * (nz > 0.42 ? 0.64 : 1)) continue
    // Correlate neighbouring guard hairs by root UV, independent of camera
    // and draw order. A short double coat has a tighter length distribution.
    const U = sample(6)
    const V = sample(7)
    // An unshaggy coat skips the sines: ±0 locks leave length and twist exactly as they are.
    const lock = shag ? shag * Math.sin(0.31 * U + 0.13 * V + 1.7 * Math.sin(V * 0.09)) : 0
    const length = 0.88 * (1.065 + (0.83 - 0.4 * velvet) * (reach - 0.5) + 0.18 * lock)
    const twist = curl + 0.23 * lock
    const nx = sample(3)
    const ny = sample(4)
    const x = sample(0)
    const y = sample(1)
    const z = sample(2)
    const tip = length * (0.59 + 0.38 * (1 - nz)) * (1 - 0.34 * shag)
    const dx = (h - twist * j) * length + l * nx * tip
    const dy = (j + twist * h) * length + l * ny * tip
    const dz = k * length + l * nz * tip
    const f = hairRadius * (1 + 0.34 * shag) / (Math.hypot(dx, dy) + 0.001)
    const X = dy * f
    const Y = -dx * f
    // All three corners carry the same root UV, shade and pigment.
    const shade = sample(15)
    const red = sample(8)
    const green = sample(9)
    const blue = sample(10)
    const material = a[A + 11] ?? 0
    const n = m.n
    for (let p = 0; p < 3; p += 1) {
      const o = m.n++ * 16
      const sign = p === 0 ? 1 : -1
      a[o] = x + (p === 2 ? dx : X * sign)
      a[o + 1] = y + (p === 2 ? dy : Y * sign)
      a[o + 2] = z + (p === 2 ? dz : 0.55)
      a[o + 3] = nx
      a[o + 4] = ny
      a[o + 5] = nz
      a[o + 6] = U
      a[o + 7] = V
      a[o + 8] = shine
      a[o + 9] = p === 2 ? 1 : 0
      a[o + 10] = shade
      a[o + 11] = 8
      // A guard carries its own root pigment wherever the portrait fades out.
      a[o + 12] = red
      a[o + 13] = green
      a[o + 14] = blue
      a[o + 15] = material
      idx[m.count++] = n + p
    }
  }
}
