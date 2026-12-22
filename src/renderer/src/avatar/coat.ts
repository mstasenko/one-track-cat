import { mix, num, rgb, smooth } from './mesh'
import { clamp, light, type Face } from './portrait'
import type { CatProfile, Vec3 } from './types'

// Only the cleaned, local tile survives analysis. The worker gets just
// CatProfile's scalar properties and the existing sparse marking grid.
interface Coat { tile?: Uint8ClampedArray; body: Vec3; stripe: number }
export const coats = new WeakMap<CatProfile, Coat>()
const size = 192
const center = size / 2

function sample(a: Uint8ClampedArray, n: number, x: number, y: number, c: number): number {
  const i = Math.floor(x)
  const j = Math.floor(y)
  const k = 4 * (j * n + i) + c
  const bottom = k + 4 * n
  return mix(mix(num(a, k), num(a, k + 4), x - i),
    mix(num(a, bottom), num(a, bottom + 4), x - i), y - j)
}

// Pull only valid colours to the next scale. Push the smooth prediction
// into holes and their feather band, without copying a line of edge pixels.
function fill(a: Uint8ClampedArray, n: number, fur: Vec3): void {
  if (n === 3) {
    for (let k = 0; k < a.length; k += 4) {
      if (!a[k + 3]) a.set(fur, k)
    }
    return
  }
  const w = n / 2
  const small = new Uint8ClampedArray(w * w * 4)
  for (let j = 0; j < w; j++) {
    for (let i = 0; i < w; i++) reduce(a, n, small, i, j)
  }
  fill(small, w, fur)
  for (let j = 0; j < n; j++) {
    const y = clamp(j * 0.5 - 0.25, 0, w - 1.001)
    for (let i = 0; i < n; i++) {
      const k = 4 * (j * n + i)
      const t = num(a, k + 3) / 255
      if (t === 1) continue
      const x = clamp(i * 0.5 - 0.25, 0, w - 1.001)
      for (let c = 0; c < 3; c++) a[k + c] = mix(sample(small, w, x, y, c), num(a, k + c), t)
    }
  }
}

function reduce(a: Uint8ClampedArray, n: number, b: Uint8ClampedArray, i: number, j: number): void {
  const k = 8 * (j * n + i)
  const l = k + n * 4
  const dst = (j * n / 2 + i) * 4
  const sum = (c: number): number => num(a, k + c) * num(a, k + 3) + num(a, k + c + 4) * num(a, k + 7) +
    num(a, l + c) * num(a, l + 3) + num(a, l + c + 4) * num(a, l + 7)
  const weight = num(a, k + 3) + num(a, k + 7) + num(a, l + 3) + num(a, l + 7)
  if (!weight) return
  for (let c = 0; c < 3; c++) b[dst + c] = sum(c) / weight
  b[dst + 3] = weight / 4
}

export function cleanFace(f: Face, fur: Vec3, nose: { u: number; v: number }): Uint8ClampedArray {
  const tile = new Uint8ClampedArray(size * size * 4)
  const dark = light(fur) < 42
  for (let j = 0; j < size; j++) {
    const v = j / center - 1
    for (let i = 0; i < size; i++) {
      const u = i / center - 1
      // A short fitted span moves the outer corners farther out in this frame.
      // Keep the inner margin tighter to preserve the bridge marking.
      const corner = Math.abs(u) - 0.5
      const eye = Math.hypot(corner / (corner > 0 ? 0.39 : 0.305), v / 0.26)
      const snout = Math.min(Math.hypot((u - nose.u) / 0.245, (v - nose.v) / 0.197),
        Math.hypot(u / 0.435, (v - 0.42) / 0.445))
      const core = smooth(1, 0.85, Math.hypot(u / 0.99, v / 0.82))
      const confidence = core * smooth(1, 1.2, Math.min(eye, snout)) * smooth(0.5, 1, f.fg(u, v))
      if (confidence <= 0) continue
      const c = f.pixel(u, v)
      // Suppress saturated blue accessories and backdrop spill.
      if (c[2] > Math.max(c[0], c[1]) + 32) continue
      if (dark && light(c) > 110 && (v < -0.53 || Math.abs(u) > 0.73)) continue
      const k = (j * size + i) * 4
      tile.set(c, k)
      tile[k + 3] = 255 * confidence
    }
  }
  fill(tile, size, fur)
  return tile
}

export function markings(tile: Uint8ClampedArray | undefined, fur: Vec3): Vec3[][] {
  return Array.from({ length: 15 }, (_, j) => Array.from({ length: 21 }, (_, i): Vec3 => {
    if (!tile) return fur
    const x = Math.round(clamp(i * center / 10, 4, size - 5))
    const y = Math.round(center * (0.5 + j * 0.1))
    const c: Vec3 = [0, 0, 0]
    for (let v = y - 4; v <= y + 4; v += 2) {
      for (let u = x - 4; u <= x + 4; u += 2) {
        const k = 4 * (v * size + u)
        for (const t of [0, 1, 2] as const) c[t] += num(tile, k + t) / 25
      }
    }
    return c
  }))
}

const pigment = (s: string): Vec3 => rgb(s).map(v => v * 255) as Vec3

// No source coordinates exist outside cleanFace. Continue the flank
// pigment and a soft bib over the entire torso, including its UV padding.
export function projectCoat(base: Uint8Array | Uint8ClampedArray, cat: CatProfile): Uint8Array {
  if (base.length !== 4 * 1024 * 1024) throw new Error('Expected a 1024 square coat atlas')
  const pixels = new Uint8Array(base.length)
  const fur = pigment(cat.fur)
  const bib = pigment(cat.chest.color)
  const { tile, body, stripe } = coats.get(cat) ?? { body: fur, stripe: 0 }
  const smallBib = cat.chest.coverage > 0.015 && cat.chest.coverage < 0.25
  const dark = smooth(42, 22, light(fur)) * smooth(52, 24, light(body))
  const template = smallBib ? dark : 0
  const bibSize = Math.min(1.15, Math.sqrt(cat.chest.coverage) * (dark > 0.8 ? 1 : 1.46))
  const whiteChin = dark > 0.1 && bibSize > 0.55
  const pointed = !cat.found && light(body) > light(fur) + 60
  const packed = new Uint32Array(pixels.buffer)
  // Fill unused texels too so distant mip levels never see a blue screen.
  const solid = new Uint8ClampedArray([fur[0], fur[1], fur[2], 0])
  packed.fill(num(new Uint32Array(solid.buffer), 0))
  const temple = (x: number): Vec3 => {
    const point = cat.markings[1]?.[x]
    return point ? [num(point, 0), num(point, 1), num(point, 2)] : fur
  }
  const left = temple(4)
  const right = temple(16)
  const asymmetry = smooth(50, 95, Math.abs(light(left) - light(right))) * smooth(0.18, 0.7, bibSize)
  for (let j = 82; j < 986; j++) {
    const v = (j - 365) / 164
    const torso = smooth(1.03, 1.58, v)
    const bibY = 1.81 - 0.2 * bibSize
    const stripes = 13 * v + 1.9 * Math.sin(6.3 * v) + Math.sin(11 * v)
    const templateY = template * smooth(0.99, 1.38, v) * smooth(3.38, 3, v)
    const y = clamp((v + 1) * center, 0, size - 1.001)
    for (let i = 152; i < 872; i++) {
      const k = 4 * (j * 1024 + i)
      const u = (i - 512) / 164
      const r = Math.abs(u)
      const x = clamp((u + 1) * center, 0, size - 1.001)
      const face = smooth(1.13, 0.71, Math.sqrt(u * u + 1.25 * v * v))
      const hair = (i + (j >> 2) * (u < 0 ? 1 : -1)) & 63
      const root = 4 * ((413 + (j & 63)) * 1024 + 366 + hair)
      const grain = clamp((2 * num(base, root + 1) - num(base, root - 7) - num(base, root + 9)) / 290, -0.1, 0.1)
      const wave = 0.05 * Math.sin(u * 17 + 5 * v) + grain * 1.06
      const bx = (u - 0.15) * (1.12 + 0.22 * (v - bibY))
      const patch = Math.sqrt(bx * bx + 0.56 * (v - bibY) ** 2)
      const white = smooth(bibSize * 1.32 + 0.01, bibSize * 0.32, patch + wave) * smooth(1.06, 1.52, v) * smooth(0.01, 0.06, bibSize)
      const bars = Math.max(0, Math.sin(stripes - 5 * r + 1.8 * Math.sin(u * 4 + v * 3) + 5 * wave))
      const fade = smooth(0.45, 1.36, r) * smooth(-0.43, 0.21, v)
      const band = stripe * bars * bars * fade * (0.62 + 0.38 * Math.sin(r * 9 + v * 6))
      const original = templateY * smooth(1.48, 0.92, r) * smooth(22, 4, num(base, k + 2) - num(base, k))
      const shade = pointed ? smooth(1.02, 1.62, v + 0.09 * r) : torso
      const flankPatch = asymmetry * smooth(0.26, 0.7, r + wave) * smooth(1.6, 0.18, v)
      const chin = whiteChin ? smooth(1, 0.3, ((u - 0.06) / 0.49) ** 2 + ((v - 0.63) / 0.225) ** 2) : 0
      for (let c = 0; c < 3; c++) {
        const neutral = mix(num(fur, c), num(body, c), shade)
        const flank = mix(neutral, num(u < 0 ? left : right, c), flankPatch)
        const coat = mix(flank * (1 - band), num(bib, c), white)
        const value = tile && face > 0 ? mix(coat, sample(tile, size, x, y, c), face) : coat
        const texture = (mix(value, num(bib, c) * 0.84, chin) + 3) * (1 + grain)
        pixels[k + c] = clamp(Math.round(mix(texture, num(base, k + c), original)), 3, 255)
      }
      pixels[k + 3] = 255 * template
    }
  }
  return pixels
}
