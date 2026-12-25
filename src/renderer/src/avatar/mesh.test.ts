import { describe, expect, it } from 'vitest'
import { Mesh } from './mesh'
import { flatDisc, polyFan } from './tailoring'

function gridCells(nx: number, ny: number, detail: number, floor?: [number, number]): number {
  const m = new Mesh()
  m.detail = detail
  m.grid(nx, ny, (u, v) => { m.point([u, v, 0], [u, v], [1, 1, 1, 1]) }, false, floor)
  return m.count / 6
}

describe('mesh grid detail', () => {
  it('never subdivides a grid beyond the requested count at reduced detail', () => {
    // A flat 1 x 1 quad (a key cap face) stays two triangles at preview and export detail, and a two-row band keeps two rows.
    for (const detail of [0.35, 0.42, 0.5, 1]) {
      expect(gridCells(1, 1, detail)).toBe(1)
      expect(gridCells(12, 2, detail)).toBeLessThanOrEqual(12 * 2)
    }
    expect(gridCells(12, 2, 0.5)).toBe(6 * 2)
  })

  it('scales larger grids down to their floor', () => {
    expect(gridCells(48, 16, 0.5)).toBe(24 * 8)
    expect(gridCells(48, 16, 0.05)).toBe(3 * 3)
    expect(gridCells(48, 16, 0.05, [6, 4])).toBe(6 * 4)
    expect(gridCells(5, 5, 0.05, [8, 8])).toBe(5 * 5)
  })
})

describe('patterned polygon fans', () => {
  it('give every vertex its design position as UV, so a pattern runs straight across the fan', () => {
    const m = new Mesh()
    polyFan(m, (p) => p, [[0, 0], [40, 0], [40, 30], [0, 30]], [1, 1, 1, 1], 0, [10, 20], [0, 0, 0, 5])
    for (let i = 0; i < m.n * 16; i += 16) {
      expect([m.vertices[i + 6], m.vertices[i + 7]]).toEqual([m.vertices[i], m.vertices[i + 1]])
    }
  })

  it('give a flat disc its centre in the design units of its rim, so a finish does not pinch towards it', () => {
    // Every vertex's UV is its design position, so the centre's is the mean of the rim's.
    const m = new Mesh()
    flatDisc(m, (p) => p, 7, -3, 20, 12, [1, 1, 1, 27], 12, 2)
    expect(m.n).toBe(36)
    for (let i = 0; i < m.n * 16; i += 16) {
      expect([m.vertices[i + 6], m.vertices[i + 7]]).toEqual([m.vertices[i], m.vertices[i + 1]])
    }
  })
})
