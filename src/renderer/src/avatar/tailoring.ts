import { cos, sin, abs, PI, tau, mix, rgb, add, type Mesh } from './mesh'
import type { Transform3, Vec2, Vec3, Vec4 } from './types'

export const dye = (hex: string, type = 1): Vec4 => [...rgb(hex), type]
export const gold = dye('#ebaa40', 7)
export const brass = dye('#ba773d', 7)
export const thread = dye('#fedc95', 18)
export const cream = dye('#fff7e7', 12)
export const sparkle = dye('#fac351', 13)

const power = (v: number, h: number): number => Math.sign(v) * abs(v) ** h
export const rounded = (a: number, h = 0.46): Vec2 => [power(cos(a), h), power(sin(a), h)]

// Rounded housings, rolled fabric knots, and leather labels share this loft.
export function cushion(m: Mesh, xf: Transform3, at: Vec3, r: Vec3, material: Vec4, h = 0.43, div = 9): void {
  m.grid(div * 2, div, (u, v) => {
    const [x, y] = rounded(u * tau, h)
    const [s, z] = rounded((v - 0.5) * PI, h)
    m.point(xf(add(at, [r[0] * s * x, r[1] * s * y, r[2] * z])), [u * 19, v * 8], material)
  })
}

export function seam(m: Mesh, path: (t: number) => Vec3, count: number, mat: Vec4 = thread, r = 0.96): void {
  for (let i = 0; i < count; i += 1) {
    m.tube((t) => path((i + 0.12 + 0.64 * t) / count), r, mat, 2, 4)
  }
}

export function pom(m: Mesh, xf: Transform3, at: Vec3, size: number, color: Vec4): void {
  m.oval(at, [size, size, size], color, xf, 16)
  // Distribute individual tufts around the sphere on a golden-angle spiral.
  for (let i = 0; i < 268; i += 1) {
    const a = i * 2.39996
    const b = Math.asin(1 - (2 * (i + 0.5)) / 268)
    const h = size * (1.055 + 0.14 * sin(i * 53) ** 2)
    const ray: Vec3 = [sin(a) * cos(b), sin(b), cos(a) * cos(b)]
    m.tube(
      (t) => xf([
        at[0] + ray[0] * mix(size * 0.91, h, t) + 2.3 * sin(i) * t * t,
        at[1] + ray[1] * mix(size * 0.91, h, t) + 2.3 * sin(i + 7) * t * t,
        at[2] + ray[2] * mix(size * 0.91, h, t) + 2.3 * sin(i + 14) * t * t
      ]),
      (t) => size * (0.088 - 0.045 * t * t),
      color,
      4,
      4
    )
  }
}

export function buckle(m: Mesh, xf: Transform3, at: Vec3, w: number, h: number, r: number, metal: Vec4 = gold): void {
  m.tube((u) => {
    const [x, y] = rounded(tau * u, 0.39)
    return xf(add(at, [x * w, y * h, 0]))
  }, r, metal, 40, 7)
  m.tube((u) => xf(add(at, [w * (1.18 * u - 1), 0, r * 0.5])), r * 0.67, metal, 6, 6)
  m.oval(add(at, [-w, 0, 0]), [r * 1.27, r * 2.1, r * 1.27], metal, xf, 5)
}
