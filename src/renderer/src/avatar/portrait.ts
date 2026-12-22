import { mix, num, smooth } from './mesh'
import type { Field } from './matte'
import type { CatProfile, Vec2, Vec3 } from './types'

export const clamp = (x: number, lo = 0, hi = 1): number => Math.max(lo, Math.min(hi, x))
export const hex = (c: Vec3): string => '#' + c.map(v => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('')
export const light = ([r, g, b]: Vec3): number => 0.26 * r + 0.62 * g + 0.12 * b
export const chroma = (c: Vec3): number => Math.max(...c) - Math.min(...c)
export const blend = (a: Vec3, b: Vec3, t: number): Vec3 =>
  [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)]
export const avg = (a: number[]): number => a.reduce((s, v) => s + v, 0) / Math.max(1, a.length)

export function mean(colors: Vec3[], fallback: Vec3 = [102, 92, 82]): Vec3 {
  if (!colors.length) return fallback
  const result: Vec3 = [0, 0, 0]
  for (const c of colors) {
    result[0] += c[0] / colors.length
    result[1] += c[1] / colors.length
    result[2] += c[2] / colors.length
  }
  return result
}

export function trimmed(colors: Vec3[], fallback?: Vec3): Vec3 {
  const cut = Math.floor(colors.length / 5)
  colors.sort((a, b) => light(a) - light(b))
  return mean(colors.slice(cut, colors.length - cut), fallback)
}

export interface Face {
  d: number
  inFrame: (u: number, v: number) => boolean
  xy: (u: number, v: number) => Vec2
  fg: (u: number, v: number) => number
  pixel: (u: number, v: number) => Vec3
}

export function frame(f: Field, [a, b]: CatProfile['eyes']): Face {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const xy = (u: number, v: number): Vec2 =>
    [a.x + (u + 0.5) * dx - v * dy, a.y + (u + 0.5) * dy + v * dx]
  function pixel(u: number, v: number): Vec3 {
    const [x, y] = xy(u, v)
    if (x < 0 || y < 0 || x > f.w - 1 || y > f.h - 1) return [0, 0, 0]
    const i = 4 * (Math.round(x) + Math.round(y) * f.w)
    return [num(f.data, i), num(f.data, i + 1), num(f.data, i + 2)]
  }
  const margin = 2 * Math.ceil(Math.max(f.w, f.h) / 288)
  function inFrame(u: number, v: number): boolean {
    const [x, y] = xy(u, v)
    return x >= margin && x < f.w - margin && y >= margin && y < f.h - margin
  }
  return { xy, inFrame, d: Math.hypot(dx, dy), fg: (u, v) => f.fg(...xy(u, v)), pixel }
}

export function patch(f: Face, x: number, y: number, rx: number, ry: number): Vec3[] {
  const out: Vec3[] = []
  for (let j = -4; j <= 4; j++) {
    for (let i = -4; i <= 4; i++) {
      const u = x + i * rx / 4
      const v = y + j * ry / 4
      if (i * i + j * j <= 16 && f.fg(u, v) > 0.5) out.push(f.pixel(u, v))
    }
  }
  return out
}

function eyeColor(f: Face, x: number): Vec3[] {
  const ring: Vec3[] = []
  for (let j = -3; j <= 5; j++) {
    for (let i = -7; i <= 7; i++) {
      const r = Math.hypot(i, j * 1.19)
      if (r < 3 || r > 7.2) continue
      const c = f.pixel(x + i * 0.021, j * 0.021)
      if (light(c) > 34 && light(c) < 233) ring.push(c)
    }
  }
  const quality = (c: Vec3): number => chroma(c) + Math.min(light(c), 173) * 0.5 - 1.6 * Math.max(0, c[0] - c[1] - 8)
  return ring.sort((a, b) => quality(b) - quality(a)).slice(2, 36)
}

export function iris(f: Face): Pick<CatProfile, 'iris' | 'measuredIris'> {
  const raw = trimmed([...eyeColor(f, -0.5), ...eyeColor(f, 0.5)], [143, 163, 138])
  const y = light(raw)
  const sat = 1.22 + 0.85 * smooth(55, 6, chroma(raw))
  const display = (v: number): number => clamp(y, 109, 196) + sat * (v - y)
  const tint: Vec3 = [display(raw[0]), display(raw[1]), display(raw[2])]
  // Diffuse window reflections on pale green irises.
  const sage = raw[1] >= Math.max(raw[0], raw[2] - 2) && chroma(raw) < 17
  return { measuredIris: hex(raw), iris: sage ? '#8FA38A' : hex(tint) }
}

function noseScore(f: Face, u: number, v: number): number {
  const at = (x: number, y: number): number => light(f.pixel(u + x, v + y))
  const [r, g, b] = f.pixel(u, v)
  const pink = r - g - Math.abs(g - b) * 0.48
  const core = (at(-0.08, 0) + at(0.08, 0) + at(0, 0.058)) / 3
  const sides = Math.min(at(-0.19, 0.06), at(0.19, 0.06))
  const surround = (at(0, -0.13) + sides + at(0, 0.15)) / 3
  // On black fur a weak highlight on the nasal plane between the two
  // nostrils is more useful than the absolute darkest patch.
  const glint = Math.min(at(0, -0.04), at(0.035, -0.05)) - Math.max(at(-0.135, 0.04), at(0.135, 0.04))
  const relief = smooth(54, 20, surround) * clamp(glint, 0, 32)
  return surround - core + pink * 1.4 + relief * 2.75 - 126 * Math.abs(u) - 86 * Math.abs(v - 0.5)
}

export function leather(f: Face): { u: number; v: number; color: Vec3 } {
  let best = -Infinity
  let u = 0
  let v = 0.5
  for (let j = 3; j <= 20; j++) {
    for (let i = -7; i <= 7; i++) {
      const x = i * 0.034
      const y = j * 0.04
      if (f.fg(x, y) < 0.5) continue
      const score = noseScore(f, x, y)
      if (score > best) {
        best = score
        u = x
        v = y
      }
    }
  }
  return { u, v, color: trimmed(patch(f, u, v, 0.077, 0.046), [46, 35, 35]) }
}

// Measure the visible outline in the eye frame. A very dark coat also
// needs a luminance boundary when the background is textured (e.g. lace).
export function outline(f: Face, fur: Vec3): (u: number, v: number) => boolean {
  const y = light(fur)
  return (u, v) => f.fg(u, v) >= 0.6 && (y > 52 || light(f.pixel(u, v)) < y + 86)
}

type Inside = ReturnType<typeof outline>

function tip(inside: Inside, s: number): Vec2 {
  for (let j = 39; j >= 13; j--) {
    for (let i = 12; i <= 28; i++) {
      const u = i * s / 20
      const v = -j / 20
      if (inside(u, v) && inside(u - 0.06, v + 0.14) && inside(u + 0.06, v + 0.14)) return [u, v]
    }
  }
  return [s * 0.87, -0.69]
}

// Preserve the dye sampler independently of the smoothed ear geometry.
export function earPigment(f: Face, inside: Inside, fur: Vec3): string {
  const left = tip(inside, -1)
  const right = tip(inside, 1)
  const uncertain = Math.min(left[1], right[1]) < -1.91
  const reliable = (p: Vec2, s: number): Vec2 => uncertain ? [s * 1.01, -1.35] : p
  const a = reliable(left, -1)
  const b = reliable(right, 1)
  const ear = ([u, v]: Vec2): Vec3[] => patch(f, u * 0.93, v + 0.29, 0.082, 0.14).filter(c => light(c) < light(fur) + 90)
  const inner = trimmed([...ear(a), ...ear(b)], fur)
  return hex(blend(fur, inner, uncertain ? 0.12 : 0.67))
}
