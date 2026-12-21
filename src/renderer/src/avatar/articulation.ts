import { sat, smooth } from './mesh'
import type { Vec2 } from './types'

// Head coordinates increase downward and toward the camera. The solid jaw
// swings about the transverse axis below the rear cheek, behind the muzzle.
export function mandible(open: number, width: number): (x: number, y: number, z: number, l: number, lower: boolean) => Vec2 {
  const pivotY = 419
  const pivotZ = -39
  const angle = (Math.PI / 12) * open
  const c = Math.cos(angle) - 1
  const s = Math.sin(angle)
  return (x, y, z, l, lower): Vec2 => {
    const dy = y - pivotY
    const dz = z - pivotZ
    const support = smooth(-4, 103, z) * smooth(164, 81, x)
    // Both lip contours meet the same cheek skin at and beyond the corner.
    const t = sat(x / width)
    const corner = 1 - Math.pow(1 - t * t, 0.71)
    const weight = support * (lower ? 1 - 0.69 * corner * smooth(37, 0, l) : 0.31 * corner * smooth(-62, 0, l))
    const cup = lower ? (1 - (1 - open) ** 4) * (1 - corner) * smooth(24, 0, l) * 6.6 * Math.exp(-(x * x) / 185) : 0
    return [y + weight * (dy * c + dz * s) + cup, z + weight * (dz * c - dy * s)]
  }
}
