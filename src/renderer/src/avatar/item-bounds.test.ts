import { describe, expect, it } from 'vitest'
import { avatarItems } from '@shared/avatar-items'
import { sculpt } from './character'
import { react } from './direction'
import { materials } from './finishes'
import { Mesh } from './mesh'
import { outfit } from './outfit'
import { analyzeCatPhoto } from './photo'
import { neutralPose } from './profiles'
import { crookedBrim, crown, witch, witchBand, wizard } from './seasonal'
import type { AvatarPose, CatProfile } from './types'
import { sculptSuite } from '../../../../tests/sculpt-suite'

function portrait(): CatProfile {
  const size = 160, data = new Uint8ClampedArray(size * size * 4).fill(200)
  for (let i = 0; i < size * size; i += 1) data[i * 4 + 3] = 255
  return analyzeCatPhoto({ data, width: size, height: size })
}

const cat = portrait()
const mesh = new Mesh()

function sculptWith(pose: Partial<AvatarPose>, detail = 0.2): Mesh {
  mesh.detail = detail
  return sculpt(mesh, cat, { hat: 'none', glasses: 'none', neckwear: 'none', desk: 'none', time: 2.5, ...pose })
}

function extent(m: Mesh, axis: number, select: (k: number) => boolean = () => true): [number, number] {
  let lo = Infinity
  let hi = -Infinity
  for (let i = 0; i < m.n; i += 1) {
    if (!select(i * 16)) continue
    const v = m.vertices[i * 16 + axis] ?? 0
    lo = Math.min(lo, v)
    hi = Math.max(hi, v)
  }
  return [lo, hi]
}

/**
 * Worn-hat vertices above the eyes (drawn after the fur, before the opaque end) that lie in the head fur: above the
 * skin of the nearest fur root within 15 units but under its outermost shell (layer 1.0), where the fur shows through.
 * The shell height follows the vertex shader: layer 1.0 lifts a root by |d| * (0.57 + 0.24 * loft) + 0.61 d.n.
 */
function inFur(m: Mesh): number {
  const v = m.vertices
  const at = (i: number, k: number): number => v[i * 16 + k] ?? 0
  const cellOf = (x: number, y: number, z: number): string => `${Math.floor(x / 15)},${Math.floor(y / 15)},${Math.floor(z / 15)}`
  const roots = new Map<string, number[]>()
  for (const i of new Set(m.indices.subarray(0, m.fur))) {
    const key = cellOf(at(i, 0), at(i, 1), at(i, 2))
    const cell = roots.get(key)
    if (cell) cell.push(i)
    else roots.set(key, [i])
  }
  const loft = Math.max(0, m.frame[3] ?? 0)
  let count = 0
  for (const p of new Set(m.indices.subarray(m.fur, m.opaque))) {
    if (at(p, 1) >= 300) continue
    const [x, y, z] = [at(p, 0), at(p, 1), at(p, 2)]
    let root = -1
    let best = 15
    for (let dx = -1; dx <= 1; dx += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dz = -1; dz <= 1; dz += 1) {
      for (const r of roots.get(cellOf(x + 15 * dx, y + 15 * dy, z + 15 * dz)) ?? []) {
        const d = Math.hypot(at(r, 0) - x, at(r, 1) - y, at(r, 2) - z)
        if (d < best) [best, root] = [d, r]
      }
    }
    if (root < 0) continue
    const n = [at(root, 3), at(root, 4), at(root, 5)]
    const f = [at(root, 12), at(root, 13), at(root, 14)]
    const along = (w: number[]): number => (w[0] ?? 0) * (n[0] ?? 0) + (w[1] ?? 0) * (n[1] ?? 0) + (w[2] ?? 0) * (n[2] ?? 0)
    const shell = Math.hypot(f[0] ?? 0, f[1] ?? 0, f[2] ?? 0) * (0.57 + 0.24 * loft) + 0.61 * along(f)
    const lift = along([x - at(root, 0), y - at(root, 1), z - at(root, 2)])
    if (lift > 0.5 && lift < shell) count += 1
  }
  return count
}

describe('hats on the head fur', sculptSuite, () => {
  // Before the crooked brims curled up where they are cut back, brimmed hats pressed the crown fur and the party cone
  // sat on the fur, 130 to 376 of these hats' vertices lay in the fur at a head turn of -30, 0 or +30 degrees; now 4
  // to 60 (product detail, this grey cat).
  it.each(['witch', 'wizard-crooked-hat', 'party'] as const)('seats the %s on the head fur, not in it', (hat) => {
    for (const yaw of [-30, 0, 30]) expect(inFur(sculptWith({ hat, yaw, time: 0 }, 0.42))).toBeLessThan(80)
  })

  // Pinched at ear depth, the crooked crowns' feet ran through the skull: skin and fur rose up to 5.8 units over the
  // Witch Hat brim between the band and the brim, seen from above and from the side, and 2.6 over the leather brim.
  // Every top shell point (as shaders.ts lifts it) and guard-hair tip over the brim, outside the foot, now lies under it.
  it.each([['witch', witch], ['wizard-crooked-hat', wizard]] as const)('keeps the head fur under the %s brim', (hat, path) => {
    const m = sculptWith({ hat, time: 0 }, 0.42)
    const at = (i: number, k: number): number => m.vertices[i * 16 + k] ?? 0
    const loft = Math.max(0, m.frame[3] ?? 0)
    const tips: number[][] = []
    for (const i of new Set(m.indices.subarray(0, m.fur))) {
      const lift = Math.hypot(at(i, 12), at(i, 13), at(i, 14)) * (0.57 + 0.24 * loft)
      tips.push([0, 1, 2].map((k) => at(i, k) + lift * at(i, k + 3) + (0.37 + 0.3) * at(i, k + 12)))
    }
    for (let i = 0; i < m.n; i += 1) if (at(i, 11) === 8 && at(i, 9) === 1) tips.push([at(i, 0), at(i, 1), at(i, 2)])
    // Plan distance and angle about the crowns' axis (x 0, z 22); at rest the head frame only moves the hat by (512, 0, 53).
    const reach = (p: readonly number[]): number => Math.hypot(p[0] ?? 0, (p[2] ?? 0) - 22)
    const angle = (p: readonly number[]): number => Math.atan2(p[0] ?? 0, (p[2] ?? 0) - 22)
    let over = 0
    for (const [x = 0, y = 0, z = 0] of tips) {
      const p = [x - 512, y, z - 53]
      // The brim point over the tip: bisect the brim's span at an azimuth, then turn the azimuth onto the tip.
      let [a, v] = [angle(p), 0]
      for (let turn = 0; turn < 4; turn += 1) {
        let [lo, hi] = [0, 1]
        for (let j = 0; j < 30; j += 1) [lo, hi] = reach(crookedBrim(path, a, (lo + hi) / 2)) < reach(p) ? [(lo + hi) / 2, hi] : [lo, (lo + hi) / 2]
        v = lo
        a += angle(p) - angle(crookedBrim(path, a, v))
      }
      const off = reach(p) < reach(crown(path, a, 0)) || reach(p) > reach(crookedBrim(path, a, 1))
      if (!off && y < crookedBrim(path, a, v)[1]) over += 1
    }
    expect(over).toBe(0)
  })
})

describe('crooked hat joins', () => {
  const at = (k: number): number => k * Math.PI / 180
  // Distance in the hat's horizontal plane from the middle of the crown's foot.
  const reach = (path: readonly (readonly number[])[], a: number, p: readonly number[]): number => {
    const [front, back] = [crown(path, a, 0), crown(path, a + Math.PI, 0)]
    return Math.hypot((p[0] ?? 0) - (front[0] + back[0]) / 2, (p[2] ?? 0) - (front[2] + back[2]) / 2)
  }

  // Before, the crown's foot floated up to 5.6 units above the brim at the front right (a slit under the band) and
  // hung up to 36 under it at the back and on the cat's right, where the band showed below the brim.
  it.each([['witch', witch], ['wizard-crooked-hat', wizard]] as const)('stands the %s crown on its brim all round', (_, path) => {
    for (let k = 0; k < 360; k += 1) {
      const foot = crown(path, at(k), 0)
      const root = crookedBrim(path, at(k), 0)
      // The brim starts inside the crown and the foot hides just under it: no gap, nothing hanging below.
      expect(reach(path, at(k), root)).toBeLessThan(reach(path, at(k), foot))
      expect(foot[1] - root[1]).toBeGreaterThan(2.5)
      expect(foot[1] - root[1]).toBeLessThan(3.5)
    }
  })

  // The band had hung under the brim on the cat's right and at the back, its top piping stood 6 units off the crown
  // all round, and its top rose 16 units from the front to the back.
  it('rides the Witch Hat band just over its brim and levels its top on the crown', () => {
    for (let k = 0; k < 360; k += 1) {
      const [piping, top] = [witchBand(at(k), 0, 2), witchBand(at(k), 1)]
      const [root, rim] = [crookedBrim(witch, at(k), 0), crookedBrim(witch, at(k), 1)]
      const v = (reach(witch, at(k), piping) - reach(witch, at(k), root)) / (reach(witch, at(k), rim) - reach(witch, at(k), root))
      // The 1.7-unit lower piping clears the brim beneath it by 3.7 to 4 units all round; the top is level and on the crown.
      const lift = crookedBrim(witch, at(k), Math.max(0, v))[1] - piping[1]
      expect(lift).toBeGreaterThan(5.4)
      expect(lift).toBeLessThan(5.7)
      expect(top[1]).toBeCloseTo(witchBand(0, 1)[1], 9)
      expect(Math.hypot(...crown(witch, at(k), 0.205).map((c, i) => c - (top[i] ?? 0)))).toBeLessThan(1e-9)
    }
  })
})

describe('avatar item bounds', () => {
  // A full yawn lifts the head about 40 units and tips it back; the top of the 1024-unit frame is y = 0. Detail 0.2
  // keeps the sweep fast: its coarser outlines sit at most about three units inside those of the product detail.
  const yawn = react({}, 1.6, { time: 0, kind: 'yawn', source: 'silence', peak: 1.5, end: 3 })
  const hats = avatarItems.filter((item) => item.slot === 'hat').map((item) => item.id)
  it.each(hats)('%s stays inside the frame at a full yawn', (hat) => {
    expect(yawn.yawn).toBe(1)
    expect(extent(sculptWith({ ...yawn, hat }), 1)[0]).toBeGreaterThanOrEqual(3)
  })

  it('scrolls the scanline visor lines over its whole height', () => {
    const glow = (k: number): boolean => mesh.vertices[k + 11] === materials.glow
    let lo = Infinity
    let hi = -Infinity
    for (let t = 0; t < 10; t += 0.25) {
      mesh.clear()
      // The visor alone on a still head (no cat): only the line heights matter.
      outfit(mesh, { ...neutralPose, glasses: 'neon-scanline-visor', time: t }, (p) => p, (p) => p, (x, y, dz = 0) => [x, y, dz], false)
      const [a, b] = extent(mesh, 1, glow)
      lo = Math.min(lo, a)
      hi = Math.max(hi, b)
    }
    // The lines run from -0.9 to 0.9 of the 34-unit half height of the visor.
    expect(hi - lo).toBeGreaterThan(1.6 * 34)
  })
})
