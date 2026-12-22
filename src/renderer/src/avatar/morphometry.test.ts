import { describe, expect, it } from 'vitest'
import { field } from './matte'
import { anatomy } from './morphometry'
import { frame } from './portrait'
import type { Vec3 } from './types'

interface Silhouette {
  radius: number
  taper?: number
  ears?: number
  rgb?: Vec3
  scale?: number
  crop?: number
  top?: number
  wall?: number
}

// A known two-eye frame makes the contour measurements independently
// testable without relying on the landmark detector or a photo fixture.
function fit({ radius, taper = 0, ears = 0.65, rgb = [136, 101, 68], scale = 72, crop = 2, top = crop, wall = 0 }: Silhouette) {
  const center = Math.round(crop * scale)
  const n = 2 * center
  const eyeY = Math.round(top * scale)
  const data = new Uint8Array(n * n * 4)
  const body = [...rgb, 255]
  const backdrop = [wall, wall, wall, 255]
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const u = Math.abs(x - center) / scale
      const v = (y - eyeY) / scale
      const ear = Math.max(0, 1 - Math.abs(u - 0.93) * 2.6)
      const inside = v > -0.84 - ears * ear && u < radius - Math.max(0, v) * taper && v < 1.5
      // A two-pixel margin keeps the uniform fill out of the border flood.
      data.set(inside && y >= 2 ? body : backdrop, 4 * (y * n + x))
    }
  }
  const eyes = (s: number) => ({ x: center + s * scale / 2, y: eyeY })
  const f = frame(field(data, n, n), [eyes(-1), eyes(1)])
  return anatomy(f, rgb, 0.52)
}

describe('portrait proportions', () => {
  it('keeps a tapered jaw distinct from a broad, rounded face', () => {
    const lean = fit({ radius: 1.03, taper: 0.56 })
    const round = fit({ radius: 1.31 })
    expect(lean.faceWidth).toBeLessThan(round.faceWidth)
    expect(lean.shape.cheekFullness).toBeLessThan(0.3)
    expect(round.shape.cheekFullness).toBeGreaterThan(0.75)
    expect(lean.shape.taper).toBeGreaterThan(0.7)
    expect(round.shape.taper).toBeLessThan(0.3)
    expect(round.shape.muzzleWidth).toBeGreaterThan(lean.shape.muzzleWidth)
    expect(lean.coat?.coatType).toBe('sleek')
    expect(round.coat?.coatType).toBe('plush')
  })

  it('uses visible ear peaks and does not mistake the frame for folded ears or a ruff', () => {
    const upright = fit({ radius: 1.3 })
    const folded = fit({ radius: 1.3, ears: 0.04 })
    const cropped = fit({ radius: 1.3, crop: 0.75 })
    expect(upright.shape.earHeight).toBeGreaterThan(0.55)
    expect(upright.shape.fold).toBe(0)
    expect(folded.shape.fold).toBeGreaterThan(0.9)
    expect(cropped.shape.fold).toBe(0)
    expect(cropped.faceWidth / 72).toBeCloseTo(2.36)
    expect(cropped.lengthScale).toBeLessThan(1.4)
  })

  it('keeps relative width and length stable across background and sampling changes', () => {
    const small = fit({ radius: 1.73, scale: 54 })
    const large = fit({ radius: 1.73, scale: 108, wall: 255 })
    expect(small.faceWidth / 54).toBeCloseTo(large.faceWidth / 108, 1)
    expect(small.coat?.coatType).toBe('longhair')
    expect(small.lengthScale).toBeGreaterThan(1.55)
    expect(small.lengthScale).toBeCloseTo(large.lengthScale, 1)
  })

  it('does not treat a default ear height on a top crop as evidence of bare skin', () => {
    const cropped = fit({ radius: 0.91, taper: 0.28, rgb: [197, 181, 179], top: 0.76 })
    expect(cropped.coat?.bare).toBe(0)
    expect(cropped.shape.fold).toBe(0)
  })

  it('requires shape and resolution evidence before treating smooth peach tones as bare skin', () => {
    const rgb: Vec3 = [197, 181, 179]
    const bare = fit({ radius: 0.91, taper: 0.28, rgb, ears: 0.85 })
    expect(bare.coat?.coatType).toBe('hairless')
    expect(bare.lengthScale).toBeLessThan(0.22)
    expect(fit({ radius: 1.28, rgb }).coat?.bare).toBe(0)
    expect(fit({ radius: 0.91, rgb, scale: 24 }).coat?.bare).toBe(0)
    expect(fit({ radius: 0.91, rgb, crop: 0.77 }).coat?.bare).toBe(0)
  })
})
