import { describe, expect, it } from 'vitest'
import { analyzeCatPhoto, projectCoat } from './photo'
import { field } from './matte'
import { coats } from './coat'
import { sculptSuite } from '../../../../tests/sculpt-suite'

const eyes: [{ x: number; y: number }, { x: number; y: number }] = [{ x: 64, y: 70 }, { x: 116, y: 76 }]

function scene(wall: number, shift = 0): ImageData {
  const data = new Uint8ClampedArray(180 * 220 * 4)
  for (let y = 0; y < 220; y++) {
    for (let x = 0; x < 180; x++) {
      const k = 4 * (y * 180 + x)
      const inside = Math.hypot((x - 90) / 64, (y - 72) / 56) < 1
      data.set(inside ? [128, 86, 50, 255] : [wall, wall, wall, 255], k)
      if (eyes.some(e => Math.hypot(x - e.x + shift, y - e.y) < 9)) data.set([3, 229, 80, 255], k)
      if (Math.hypot(x - 87, y - 99) < 6) data.set([193, 31, 97, 255], k)
    }
  }
  return { width: 180, height: 220, data, colorSpace: 'srgb' }
}

describe('portrait transfer', sculptSuite, () => {
  it('keeps enclosed markings distinct from a matching connected border', () => {
    const img = scene(0)
    img.data.set([0, 0, 0, 255], 4 * (180 * 57 + 90))
    const { fg } = field(img.data, img.width, img.height)
    expect(fg(90, 57)).toBe(1)
    expect(fg(1, 90)).toBe(0)
    expect(fg(90, -1)).toBe(0)
    expect(fg(190, 90)).toBe(0)
  })

  it('removes offset eyes and nose from both dye paths and never retains the photo', () => {
    const img = scene(255, 3)
    const cat = analyzeCatPhoto(img, eyes)
    expect(cat.found).toBe(true)
    expect(cat.source).toBeUndefined()
    expect(cat.chest.coverage).toBe(0)
    expect(cat.nosePoint).toBeDefined()
    expect(cat.markings.flat().every(([r, g, b]) => Math.round(r ?? 0) === 128 && Math.round(g ?? 0) === 86 && Math.round(b ?? 0) === 50)).toBe(true)
    const tile = coats.get(cat)?.tile
    expect(tile?.byteLength).toBe(192 * 192 * 4)
    img.data.fill(0)
    const base = new Uint8Array(4 * 1024 * 1024)
    const tex = projectCoat(base, cat)
    const color = (x: number, y: number): number[] => Array.from(tex.subarray((1024 * y + x) * 4, (1024 * y + x) * 4 + 3))
    for (const x of [430, 594, 512]) expect(color(x, 365)).toEqual([131, 89, 53])
    expect(color(512, 449)).toEqual([131, 89, 53])
    expect(color(512, 754)).toEqual([131, 89, 53])
    expect(base.some(Boolean)).toBe(false)
    expect(() => projectCoat(new Uint8Array(12), cat)).toThrow()
  })

  it('accepts a centred bib and rejects a bright strip on the flank', () => {
    function coverage(x0: number): number {
      const img = scene(255)
      for (let y = 114; y < 215; y++) {
        for (let x = 26; x < 154; x++) {
          const white = Math.abs(x - x0) < 10 && y >= 160 && y < 186
          img.data.set(white ? [210, 215, 220, 255] : [29, 21, 17, 255], (y * 180 + x) * 4)
        }
      }
      return analyzeCatPhoto(img, eyes).chest.coverage
    }
    expect(coverage(79)).toBeGreaterThan(0.05)
    expect(coverage(56)).toBe(0)
  })

  it('does not use an accidental pair from repeating black and white tiles', () => {
    const img = scene(255)
    for (let y = 0; y < 220; y++) {
      for (let x = 0; x < 180; x++) {
        const l = (x % 32 > 15) === (y % 32 > 15) ? 10 : 237
        img.data.set([l, l, l, 255], (y * 180 + x) * 4)
      }
    }
    expect(analyzeCatPhoto(img).found).toBe(false)
  })

  it('rejects reversed, out-of-image or implausible pins and malformed RGBA', () => {
    const img = scene(0)
    expect(() => analyzeCatPhoto(img, [eyes[1], eyes[0]])).toThrow()
    expect(() => analyzeCatPhoto(img, [eyes[0], { x: 181, y: 75 }])).toThrow()
    expect(() => analyzeCatPhoto(img, [eyes[0], { x: 90, y: 188 }])).toThrow()
    expect(() => analyzeCatPhoto({ data: img.data, width: 180, height: 219 })).toThrow()
  })

  it('keeps a flat, transparent image on a procedural fallback', () => {
    const img = scene(80)
    img.data.fill(0)
    const cat = analyzeCatPhoto(img)
    expect(cat.found).toBe(false)
    expect(coats.get(cat)?.tile).toBeUndefined()
  })
})
