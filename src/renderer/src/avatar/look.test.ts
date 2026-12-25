import { describe, expect, it } from 'vitest'
import { hairRadius, Mesh } from './mesh'
import { cushion } from './tailoring'
import { sculpt } from './character'
import { analyzeCatPhoto } from './photo'
import { gazeJump } from './direction'
import type { AvatarPose, CatProfile } from './types'
import { sculptSuite } from '../../../../tests/sculpt-suite'

function portrait(): CatProfile {
  const size = 160, data = new Uint8ClampedArray(size * size * 4).fill(200)
  for (let i = 0; i < size * size; i += 1) data[i * 4 + 3] = 255
  return analyzeCatPhoto({ data, width: size, height: size })
}

// Unlit hair strands (id 4) other than the fixed whisker and brow-whisker colours.
function hairColours(fur: string): number[][] {
  const m = new Mesh()
  m.detail = 0.42
  sculpt(m, { ...portrait(), fur }, { hat: 'none', glasses: 'none', neckwear: 'none', desk: 'none' })
  const out: number[][] = []
  for (let i = 0; i < m.n; i += 1) {
    const [r, g, b, id] = m.vertices.subarray(i * 16 + 8, i * 16 + 12)
    if (id === 4 && Math.abs((r ?? 0) - 0.68) > 0.001) out.push([r ?? 0, g ?? 0, b ?? 0])
  }
  return out
}

describe('avatar look', sculptSuite, () => {
  it('tints inner-ear hair from the coat instead of a fixed light grey', () => {
    const luma = ([r, g, b]: number[]): number => 0.26 * (r ?? 0) + 0.62 * (g ?? 0) + 0.12 * (b ?? 0)
    const dark = hairColours('#141414'), cream = hairColours('#efe4cc')
    expect(dark.length).toBeGreaterThan(100)
    expect(Math.max(...dark.map(luma))).toBeLessThan(0.36)
    expect(cream.map(luma).reduce((a, b) => a + b) / cream.length).toBeGreaterThan(0.6)
  })

  it('gathers contact-shade proxies for the head, both forearms and a worn hat', () => {
    const m = new Mesh()
    m.detail = 0.42
    const radii = (pose: Parameters<typeof sculpt>[2]): number[] => {
      sculpt(m, portrait(), { glasses: 'none', neckwear: 'none', ...pose })
      return [0, 1, 2, 3, 4, 5].map((i) => m.occluders[i * 8 + 3] ?? 0).filter((r) => r > 0)
    }
    expect(radii({ hat: 'none', desk: 'gaming' })).toHaveLength(3)
    expect(radii({ hat: 'none', desk: 'none' })).toHaveLength(3)
    expect(radii({ hat: 'beanie', desk: 'gaming' })).toHaveLength(4)
    // A new sculpt starts from no proxies, and a seventh proxy is dropped.
    for (let i = 0; i < 4; i += 1) m.occlude([0, 0, 0], [1, 1, 1], 5)
    expect(m.occluders[47]).toBe(1)
    expect(radii({ hat: 'none', desk: 'none' })).toHaveLength(3)
  })

  it('keeps tubes of two units or more round and cushions soft at product detail', () => {
    const m = new Mesh()
    m.detail = 0.35
    const verts = (draw: () => void): number => { const n = m.n; draw(); return m.n - n }
    const mat: [number, number, number, number] = [1, 1, 1, 1]
    // Sides + 1 columns times segments + 1 rows (segments floor at 3, never above the requested count).
    expect(verts(() => m.tube((t) => [0, 100 * t, 0], 5, mat, 8, 8))).toBe(7 * 4)
    expect(verts(() => m.tube((t) => [0, 100 * t, 0], (t) => 1 + t, mat, 8, 8))).toBe(7 * 4)
    expect(verts(() => m.tube((t) => [0, 100 * t, 0], 1.5, mat, 8, 8))).toBe(4 * 4)
    expect(verts(() => m.tube((t) => [0, 100 * t, 0], 5, mat, 2, 4))).toBe(5 * 3)
    expect(verts(() => cushion(m, (p) => p, [0, 0, 0], [20, 10, 8], mat))).toBe(13 * 7)
  })

  it('keeps the ears up under bands and horns and folds them only under covering hats', () => {
    const m = new Mesh()
    m.detail = 0.42
    // Folded ears lean back: their foremost point moves away from the viewer.
    const earFront = (hat: Parameters<typeof sculpt>[2]['hat']): number => {
      sculpt(m, portrait(), { hat, glasses: 'none', neckwear: 'none', desk: 'none' })
      let front = -Infinity
      for (let i = 0; i < m.n; i += 1) if (m.vertices[i * 16 + 11] === 28) front = Math.max(front, m.vertices[i * 16 + 2] ?? front)
      return front
    }
    const bare = earFront('none')
    expect(earFront('wizard-diadem')).toBeCloseTo(bare, 0)
    expect(earFront('demon-horns')).toBeCloseTo(bare, 0)
    expect(earFront('beanie')).toBeLessThan(bare - 10)
  })

  it('moves the idle gaze in short saccades every 0.6 to 2.5 s and holds it in between', () => {
    // A jump starts where the offset changes after a hold; a saccade itself lasts 40 ms.
    const jumps: number[] = []
    let last = gazeJump(0), moving = false
    for (let t = 0.005; t < 60; t += 0.005) {
      const g = gazeJump(t), moved = Math.hypot(g[0] - last[0], g[1] - last[1]) > 1e-9
      if (moved && !moving) jumps.push(t)
      expect(Math.abs(g[0])).toBeLessThanOrEqual(0.07)
      expect(Math.abs(g[1])).toBeLessThanOrEqual(0.04)
      moving = moved
      last = g
    }
    const gaps = jumps.slice(1).map((t, i) => t - (jumps[i] ?? 0))
    expect(gaps.length).toBeGreaterThan(20)
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(0.6 - 0.05)
    expect(Math.max(...gaps)).toBeLessThanOrEqual(2.5 + 0.05)
    expect(gazeJump(12.3)).toEqual(gazeJump(12.3))
  })

  it('draws hairs at least a pixel wide and carries their modelled width as coverage', () => {
    const m = new Mesh()
    m.detail = 0.42
    m.clear()
    m.strand((t) => [0, 100 * t, 0], (t) => 0.5 - 0.4 * t, [1, 1, 1, 4], 8)
    for (let i = 0; i < m.n; i += 1) {
      const [x = 0, , z = 0] = m.vertices.subarray(i * 16, i * 16 + 3)
      expect(Math.hypot(x, z)).toBeCloseTo(hairRadius, 3)
      const v = m.vertices[i * 16 + 7] ?? 0
      expect(m.vertices[i * 16 + 12]).toBeCloseTo((0.5 - 0.4 * v) / hairRadius, 3)
    }
    // Every guard hair of a sculpted cat is at least one pixel across at its root.
    sculpt(m, portrait(), { desk: 'none' })
    let guards = 0
    for (let i = 0; i < m.n; i += 3) {
      if (m.vertices[i * 16 + 11] !== 8) continue
      const a = m.vertices.subarray(i * 16, i * 16 + 2), b = m.vertices.subarray((i + 1) * 16, (i + 1) * 16 + 2)
      expect(Math.hypot((a[0] ?? 0) - (b[0] ?? 0), (a[1] ?? 0) - (b[1] ?? 0))).toBeGreaterThanOrEqual(2 * hairRadius - 0.01)
      guards += 1
    }
    expect(guards).toBeGreaterThan(100)
  })

  // The cornea (id 2) is iris out to st radius about 0.95 and dark beyond: a raised brow that lifted the upper lid past
  // the iris top opened a dark crescent over each eye, plain on light coats.
  it('raises the brow without opening the dark band above the iris', () => {
    const cornea = (pose: Partial<AvatarPose>): number[] => {
      const m = new Mesh()
      m.detail = 0.42
      sculpt(m, portrait(), { desk: 'none', ...pose })
      const out: number[] = []
      for (let i = 0; i < m.n; i += 1) {
        const [u = 0, v = 0] = m.vertices.subarray(i * 16 + 6, i * 16 + 8)
        // The upper lid row (detail w = 0) of the cornea grid.
        if (m.vertices[i * 16 + 11] === 2 && m.vertices[i * 16 + 15] === 0) out.push(Math.hypot(u, v))
      }
      return out
    }
    for (const base of [{}, { wow: 1 }]) {
      const before = cornea(base)
      for (const brow of [0.5, 0.6]) {
        const raised = cornea({ ...base, brow })
        expect(raised.length).toBe(before.length)
        for (const [i, r] of raised.entries()) expect(r, `${JSON.stringify(base)} brow ${brow}`).toBeLessThanOrEqual(Math.max(before[i] ?? 0, 0.95) + 1e-3)
      }
    }
  })
})
