import { mix, sat, smooth } from './mesh'
import type { Vec2 } from './types'

// Head coordinates increase downward and toward the camera. The solid jaw
// swings about the transverse axis below the rear cheek, behind the muzzle.
export function mandible(open: number, width: number, padSpan = width): (x: number, y: number, z: number, l: number, lower: boolean) => Vec2 {
  const pivotY = 419
  const pivotZ = -39
  const angle = (Math.PI / 12) * open
  const c = Math.cos(angle) - 1
  const s = Math.sin(angle)
  const rim = 0.38
  return (x, y, z, l, lower): Vec2 => {
    // Recover the exact corner after the skin grid's asin/sin round trip.
    const t = x >= width - 1e-9 ? 1 : x / width
    const dy = y - pivotY
    const dz = z - pivotZ
    const support = smooth(-4, 103, z) * smooth(150, 60, x)
    // The two lips share a corner. The wider chin below moves with the jaw.
    const arc = (1 - t * t) ** (lower ? 0.8 : 0.52)
    const pad = 0.31 * (1 - (1 - sat(x / padSpan) ** 2) ** 0.71)
    const weight = support * (lower
      ? mix(1, rim + (1 - rim) * arc, smooth(38, 0, l))
      : mix(pad, rim * (1 - arc), smooth(-20, 0, l)) * smooth(-62, 0, l))
    const cup = lower ? (1 - (1 - open) ** 4) * arc * smooth(29, 0, l) * 5.4 * Math.exp(-(x * x) / 155) : 0
    return [y + weight * (dy * c + dz * s) + cup, z + weight * (dz * c - dy * s)]
  }
}
