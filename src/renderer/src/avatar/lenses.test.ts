import { describe, expect, it } from 'vitest'
import type { AvatarGlasses } from '@shared/avatar-types'
import { sculpt } from './character'
import { heart } from './lenses'
import { Mesh, rgb } from './mesh'
import { analyzeCatPhoto } from './photo'
import { sculptSuite } from '../../../../tests/sculpt-suite'

describe('lens outlines', () => {
  it('centres the heart lens area on the eye', () => {
    const n = 4096
    let area = 0
    let cx = 0
    let cy = 0
    for (let i = 0; i < n; i += 1) {
      const [x0, y0] = heart((2 * Math.PI * i) / n)
      const [x1, y1] = heart((2 * Math.PI * (i + 1)) / n)
      const cross = x0 * y1 - x1 * y0
      area += cross / 2
      cx += (x0 + x1) * cross
      cy += (y0 + y1) * cross
    }
    expect(Math.abs(cx / (6 * area))).toBeLessThan(0.01)
    expect(Math.abs(cy / (6 * area))).toBeLessThan(0.01)
  })
})

// The cat's own geometry (drawn before the patch) that stands in front of the patch cloth, and the corneas beside it.
// The lids of the covered eye once broke through the cloth at every blink, and the cornea slid out at yaw 30.
function underPatch(glasses: AvatarGlasses, cloth: string, yaw: number, blink: number): { poking: number; corneasRight: number } {
  const data = new Uint8ClampedArray(96 * 96 * 4)
  for (let i = 0; i < data.length; i += 4) data.set([60, 60, 64, 255], i)
  const m = new Mesh()
  m.detail = 0.5
  sculpt(m, analyzeCatPhoto({ width: 96, height: 96, data }), { glasses, hat: 'none', neckwear: 'none', desk: 'none', yaw, blink, time: 2.5 })
  const v = m.vertices
  const ink = rgb(cloth)
  const at = (i: number): [number, number, number] => [v[i * 16] ?? 0, v[i * 16 + 1] ?? 0, v[i * 16 + 2] ?? 0]
  const isCloth = (i: number): boolean => [0, 1, 2].every((k) => Math.abs((v[i * 16 + 8 + k] ?? 0) - (ink[k] ?? 0)) < 1e-6)
  let first = -1
  const pad: [number, number, number][] = []
  for (let i = 0; i < m.n; i += 1) {
    if (!isCloth(i)) continue
    if (first < 0) first = i
    // The inner four fifths of the cloth (uv y = 4 * radius fraction); the rim tube covers the edge.
    if ((v[i * 16 + 7] ?? 0) <= 3.2) pad.push(at(i))
  }
  if (!pad.length) throw new Error(`no ${cloth} cloth on ${glasses}`)
  const left = Math.min(...pad.map((p) => p[0]))
  // Only pad points nearer than 6 in x and y count below, so a vertex farther than that outside the pad's box has none:
  // skipping it changes no count and takes about 40 % off each test (most of the search over every pad point).
  const right = Math.max(...pad.map((p) => p[0])) + 6
  const low = Math.min(...pad.map((p) => p[1])) - 6
  const high = Math.max(...pad.map((p) => p[1])) + 6
  let poking = 0
  let corneasRight = 0
  for (let i = 0; i < first; i += 1) {
    const [x, y, z] = at(i)
    if (v[i * 16 + 11] === 2 && x > left) corneasRight += 1
    if (x < left - 6 || x > right || y < low || y > high) continue
    let best = 36
    let front = Infinity
    for (const p of pad) {
      const d = (p[0] - x) ** 2 + (p[1] - y) ** 2
      if (d < best) [best, front] = [d, p[2]]
    }
    if (z > front) poking += 1
  }
  return { poking, corneasRight }
}

describe('eye patches', sculptSuite, () => {
  it.each([['pirate-black-patch', '#4a4952'], ['pirate-stitched-patch', '#8a5a34'], ['pirate-captain-patch', '#18161c']] as const)(
    '%s hides the closed eye at a blink and a turn',
    (id, cloth) => {
      for (const yaw of [0, 30, -30]) {
        for (const blink of [0, 0.5, 1]) {
          const { poking, corneasRight } = underPatch(id, cloth, yaw, blink)
          expect(poking, `yaw ${yaw} blink ${blink}`).toBe(0)
          // Only the open eye has a cornea, and it is left of the patch.
          expect(corneasRight, `yaw ${yaw} blink ${blink}`).toBe(0)
        }
      }
    }
  )
})
