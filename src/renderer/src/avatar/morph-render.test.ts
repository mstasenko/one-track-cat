import { describe, expect, it } from 'vitest'
import { sculpt } from './character'
import { Mesh, num } from './mesh'
import { analyzeCatPhoto } from './photo'
import type { CatProfile } from './types'
import { sculptSuite } from '../../../../tests/sculpt-suite'

const sample = analyzeCatPhoto({ width: 96, height: 96, data: new Uint8Array(96 * 96 * 4).fill(128) })

function* vertices(m: Mesh, material: number) {
  for (let k = 0; k < m.n * 16; k += 16) {
    if (num(m.vertices, k + 11) === material) yield k
  }
}

function halfWidth(m: Mesh, y: number, minDepth = -Infinity, tolerance = 8) {
  let width = 0
  for (const k of vertices(m, 0)) {
    if (Math.abs(num(m.vertices, k + 1) - y) > tolerance || num(m.vertices, k + 2) < minDepth) continue
    width = Math.max(width, Math.abs(num(m.vertices, k) - 512))
  }
  return width
}

function teeth(m: Mesh) {
  // Follow one meridian of each crown from gum (v = 0) to tip (v = 1).
  const crowns: { x: number; height: number }[] = []
  let root = 0
  for (const k of vertices(m, 38)) {
    if (num(m.vertices, k + 6) !== 0) continue
    const v = num(m.vertices, k + 7)
    const y = num(m.vertices, k + 1)
    if (v === 0) root = y
    if (v === 1) crowns.push({ x: num(m.vertices, k) - 512, height: y - root })
  }
  return crowns.sort((a, b) => a.x - b.x)
}

function inspect(m: Mesh, cat: CatProfile, yaw = 0) {
  sculpt(m, cat, { desk: 'none', yaw, open: 0.31 })
  const cornea: number[] = []
  let guards = 0
  for (let k = 0; k < m.n * 16; k += 16) {
    const material = num(m.vertices, k + 11)
    if (material === 2) cornea.push(...m.vertices.subarray(k, k + 3))
    if (material === 8) guards++
  }
  return { cornea, width: halfWidth(m, 420), guards }
}

describe('photo-driven sculpt', sculptSuite, () => {
  it('widens the cheeks without scaling either cornea', () => {
    const mesh = new Mesh()
    mesh.detail = 0.35
    const lean = { ...sample, faceWidth: sample.eyeSpan * 1.9, shape: { ...sample.shape, cheekFullness: 0.1, taper: 0.9 } }
    const round = { ...sample, faceWidth: sample.eyeSpan * 2.7, shape: { ...sample.shape, cheekFullness: 0.9, taper: 0.1 } }
    const a = inspect(mesh, lean)
    const b = inspect(mesh, round)
    expect(b.width).toBeGreaterThan(a.width + 35)
    expect(halfWidth(mesh, 465)).toBeLessThan(halfWidth(mesh, 415))
    expect(a.cornea.length).toBeGreaterThan(0)
    expect(b.cornea).toEqual(a.cornea)
    expect(inspect(mesh, lean, 40).cornea).toEqual(inspect(mesh, round, 40).cornea)
  })

  it('carries two forward whisker pads down beside the opening', () => {
    const mesh = new Mesh()
    for (const [open, yawn] of [[0, 0], [0.45, 0], [0.92, 0.9]] as const) {
      sculpt(mesh, sample, { desk: 'none', open, yawn })
      const row = 490 + 9 * open - 33 * yawn
      expect(halfWidth(mesh, row, 295 - 12 * open, 2)).toBeGreaterThan(32)
    }
  })

  it('cups the tongue across a broad arch during a yawn', () => {
    const mesh = new Mesh()
    sculpt(mesh, sample, { desk: 'none', open: 0.92, yawn: 0.9 })
    const tongue = Array.from(vertices(mesh, 10))
    const highPoint = (u: number) => Math.min(...tongue
      .filter(k => Math.abs(num(mesh.vertices, k + 6) - u) < 0.04)
      .map(k => num(mesh.vertices, k + 1)))
    const centre = highPoint(0)
    expect(highPoint(0.25)).toBeLessThan(centre - 0.5)
    expect(highPoint(0.7)).toBeLessThan(centre + 6)
    expect(highPoint(1)).toBeGreaterThan(centre + 15)
  })

  it('joins both rims of the cavity to the skin at reduced detail', () => {
    const mesh = new Mesh()
    mesh.detail = 0.3
    sculpt(mesh, sample, { desk: 'none', yaw: 45, open: 0.92, yawn: 0.9 })
    const position = (k: number) => mesh.vertices.subarray(k, k + 3).join(',')
    const skin = new Set(Array.from(vertices(mesh, 0), position))
    const rim = Array.from(vertices(mesh, 3)).filter(k => Number.isInteger(num(mesh.vertices, k + 7)))
    expect(rim.length).toBeGreaterThan(20)
    for (const k of rim) expect(skin.has(position(k))).toBe(true)
  })

  it('keeps a narrow frontal opening and a long jaw behind the chin when turned', () => {
    const mesh = new Mesh()
    mesh.detail = 0.5
    // On the cavity floor, the centre-to-corner span measures width in
    // front view and projected jaw length in profile.
    const span = (yaw: number, open: number, yawn: number) => {
      sculpt(mesh, sample, { desk: 'none', yaw, open, yawn })
      let tip = NaN
      let corner = Infinity
      for (const k of vertices(mesh, 3)) {
        if (num(mesh.vertices, k + 7) !== 1) continue
        const x = num(mesh.vertices, k)
        if (num(mesh.vertices, k + 6) === 0) tip = x
        corner = Math.min(corner, x)
      }
      return tip - corner
    }
    for (const [open, yawn] of [[0.45, 0], [0.92, 0.9]] as const) {
      const front = span(0, open, yawn)
      expect(front).toBeGreaterThan(20)
      expect(front).toBeLessThan(35)
      expect(span(45, open, yawn)).toBeGreaterThan(40 + 20 * yawn)
      expect(span(90, open, yawn)).toBeGreaterThan(26 + 25 * yawn)
    }
  })

  it('tucks the chin in below the pads, even with the hinge fully extended', () => {
    const mesh = new Mesh()
    for (const [open, yawn] of [[0, 0], [0.45, 0], [0.92, 0.9]] as const) {
      sculpt(mesh, sample, { desk: 'none', open, yawn })
      // Follow the forward chin through the opening arc, clear of the throat.
      const row = 516 + 65 * open - 33 * yawn
      const width = halfWidth(mesh, row, 235 - 24 * open, 2)
      expect(width).toBeGreaterThan(25)
      expect(width).toBeLessThan(55)
    }
  })

  it('spaces the canines outside the incisors and nests the lower pair', () => {
    const mesh = new Mesh()
    for (const [open, yawn] of [[0.45, 0], [0.92, 0.9]] as const) {
      sculpt(mesh, sample, { desk: 'none', open, yawn })
      const crowns = teeth(mesh)
      const tips = crowns.filter(t => Math.abs(t.height) > 6).map(t => t.x)
      expect(tips).toHaveLength(4)
      const [left = 0, innerL = 0, innerR = 0, right = 0] = tips
      expect(right - left).toBeGreaterThan(30)
      expect(innerR - innerL).toBeGreaterThan(23)
      expect(Math.min(innerL - left, right - innerR)).toBeGreaterThan(2)
      const incisors = crowns.filter(t => t.x > innerL && t.x < innerR)
      expect(incisors.filter(t => t.height > 0)).toHaveLength(6)
      expect(incisors.filter(t => t.height < 0)).toHaveLength(6)
    }
  })

  it('removes guards on bare skin and carries the long coat through a talking turn', () => {
    const mesh = new Mesh()
    mesh.detail = 0.5
    const bare = inspect(mesh, { ...sample, lengthScale: 0.13,
      coat: { coatType: 'hairless', bare: 1, plushness: 0, shagginess: 0, sheen: 0.47 } }, 40)
    expect(bare.guards).toBe(0)
    expect(mesh.frame[3]).toBe(-1)
    const long = inspect(mesh, { ...sample, lengthScale: 2.2,
      coat: { coatType: 'longhair', bare: 0, plushness: 0.6, shagginess: 1, sheen: 0.2 } }, 40)
    expect(long.guards).toBeGreaterThan(0)
    expect(mesh.frame[7]).toBe(1)
    expect(mesh.vertices.subarray(0, mesh.n * 16).every(Number.isFinite)).toBe(true)
  })
})
