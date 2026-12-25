import { describe, expect, it } from 'vitest'
import { rgb } from './mesh'
import { coatAwarePalette, luminance, palettes, type PaletteCode } from './palettes'
import { materials, paint } from './finishes'
import { fragment } from './shaders'

function hsl(hex: string): [number, number, number] {
  const [r, g, b] = rgb(hex), hi = Math.max(r, g, b), lo = Math.min(r, g, b), l = (hi + lo) / 2, d = hi - lo
  if (d === 0) return [0, 0, l]
  const h = hi === r ? ((g - b) / d + 6) % 6 : hi === g ? (b - r) / d + 2 : (r - g) / d + 4
  return [h * 60, d / (1 - Math.abs(2 * l - 1)), l]
}
const named = {
  scarlet: ([h, s, l]: number[]) => ((h ?? 0) >= 340 || (h ?? 0) < 15) && (s ?? 0) > 0.5 && (l ?? 0) > 0.25,
  gold: ([h, s, l]: number[]) => (h ?? 0) >= 35 && (h ?? 0) < 58 && (s ?? 0) > 0.45 && (l ?? 0) > 0.35,
  green: ([h, s]: number[]) => (h ?? 0) >= 85 && (h ?? 0) < 170 && (s ?? 0) > 0.3,
  silver: ([, s, l]: number[]) => (s ?? 0) < 0.15 && (l ?? 0) > 0.55,
  blue: ([h, s]: number[]) => (h ?? 0) >= 195 && (h ?? 0) < 255 && (s ?? 0) > 0.35,
  bronze: ([h, s, l]: number[]) => (h ?? 0) >= 18 && (h ?? 0) < 40 && (s ?? 0) > 0.25 && (l ?? 0) > 0.25 && (l ?? 0) < 0.55,
  yellow: ([h, s, l]: number[]) => (h ?? 0) >= 45 && (h ?? 0) < 65 && (s ?? 0) > 0.6 && (l ?? 0) > 0.45,
  black: ([, , l]: number[]) => (l ?? 0) < 0.12
}
const forbidden = [['scarlet', 'gold'], ['green', 'silver'], ['blue', 'bronze'], ['yellow', 'black']] as const

describe('avatar palettes and materials', () => {
  it('holds twenty-two four-ink palettes, none of them a franchise colour pair', () => {
    const codes = Object.keys(palettes) as PaletteCode[]
    expect(codes).toHaveLength(22)
    for (const code of codes) {
      const [, ...inks] = palettes[code]
      expect(inks.every((ink) => /^#[0-9a-f]{6}$/.test(ink))).toBe(true)
      if (!code.startsWith('W')) continue
      const [a, b] = [hsl(inks[0]), hsl(inks[1])]
      for (const [x, y] of forbidden) {
        expect(named[x](a) && named[y](b), `${code} ${x}/${y}`).toBe(false)
        expect(named[y](a) && named[x](b), `${code} ${y}/${x}`).toBe(false)
      }
    }
    // The checks catch the pairs they are meant for.
    expect(named.scarlet(hsl('#b3121e')) && named.gold(hsl('#e3b22c'))).toBe(true)
    expect(named.green(hsl('#1a5e33')) && named.silver(hsl('#b8bcc2'))).toBe(true)
  })

  it('starts an item in the first listed palette that stands apart from the coat', () => {
    expect(coatAwarePalette(['N1', 'A6'], '#141414')).toBe('A6')
    expect(coatAwarePalette(['N1', 'A6'], '#efe4cc')).toBe('N1')
    expect(coatAwarePalette(['N1', 'N3'], '#141414')).toBe('N1')
    expect(luminance('#ffffff')).toBeCloseTo(1)
  })

  it('maps every named material to a reachable shader branch, with two-ink patterns in the detail attribute', () => {
    expect(Object.keys(materials)).toHaveLength(24)
    for (const id of [39, 40, 41, 42]) expect(fragment).toContain(`id==${id}`)
    // The desk branch must not swallow ids above its own block.
    expect(fragment).toContain('id>=30&&id<=36')
    expect(paint('canvas', '#ff0000', { second: '#0000ff', kind: 'check' })).toEqual({ mat: [1, 0, 0, 19], flow: [0, 0, 1, 7] })
    expect(paint('wood', '#000000').flow).toEqual([0, 0, 0, 0])
  })

  it('reflects the key window in the cornea in the export frame and lets the upper lid wipe it', () => {
    // A sticker highlight at a fixed uv offset is what the eye pass replaced; keep the reflection tied to K and frame.
    expect(fragment).toContain('normalize(K+V)')
    expect(fragment).toContain('mat3(frame[0].xyz,frame[1].xyz,frame[2].xyz)')
    expect(fragment).toMatch(/smoothstep\(\.06,\.22,D\.w\)/)
  })
})
