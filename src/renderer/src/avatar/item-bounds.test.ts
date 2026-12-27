import { describe, expect, it } from 'vitest'
import { avatarItems } from '@shared/avatar-items'
import { sculpt } from './character'
import { react } from './direction'
import { materials } from './finishes'
import { Mesh, tau } from './mesh'
import { outfit } from './outfit'
import { neutralPose } from './profiles'
import { crookedBrim, crown, witch, witchBand, wizard } from './seasonal'
import type { AvatarPose, Vec3 } from './types'
import { sculptSuite } from '../../../../tests/sculpt-suite'
import { flatCat } from '../../../../tests/avatar-cats'

const cat = flatCat([200, 200, 200], 160)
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

// Project onto the crown from above and onto each tucked ear from the midline. Check both the skin and the
// outer fur triangles in head coordinates, so even a vertex buried too deep for inFur fails on a turned head.
function hatGaps(m: Mesh): [number, number, number] {
  const at = (i: number, k: number): number => m.vertices[16 * i + k] ?? 0
  const f = (k: number): number => m.frame[k] ?? 0
  const loft = 0.57 + 0.24 * Math.max(0, f(3))
  const local = (i: number, shell = false): Vec3 => {
    const lift = shell ? loft * Math.hypot(at(i, 12), at(i, 13), at(i, 14)) : 0
    const axis = (k: number): number => at(i, k) - f(12 + k) + (shell ? lift * at(i, k + 3) + 0.67 * at(i, k + 12) : 0)
    const x = axis(0), y = axis(1), z = axis(2)
    const dot = (j: number): number => (x * f(j) + y * f(j + 1) + z * f(j + 2)) / f(15)
    return [dot(0), 392 + dot(4), dot(8)]
  }
  const hat = [...new Set(m.indices.subarray(m.fur, m.opaque))].map((i) => local(i)).filter((p) => p[1] < 300)
  const sides: [number, number] = [Infinity, Infinity]
  let closest = Infinity
  for (const shell of [false, true]) {
    const points: Vec3[] = []
    const point = (j: number): Vec3 => {
      const i = m.indices[j] ?? 0
      points[i] ??= local(i, shell)
      return points[i]
    }
    for (let j = 0; j < m.fur; j += 3) {
      const a = point(j), b = point(j + 1), c = point(j + 2)
      if (Math.min(a[1], b[1], c[1]) > 300) continue
      const ear = at(m.indices[j] ?? 0, 11) === 28
      const k = ear ? 1 : 0
      const depth = (p: Vec3): number => ear ? Math.abs(p[0]) : p[1]
      const bx = b[k] - a[k], bz = b[2] - a[2], cx = c[k] - a[k], cz = c[2] - a[2]
      const det = bx * cz - bz * cx
      if (Math.abs(det) < 1e-8) continue
      const lo = Math.min(a[k], b[k], c[k]), hi = Math.max(a[k], b[k], c[k])
      for (const p of hat) {
        if (p[k] < lo || p[k] > hi) continue
        const x = p[k] - a[k], z = p[2] - a[2]
        const u = (x * cz - z * cx) / det, v = (bx * z - bz * x) / det
        if (u < 0 || v < 0 || u + v > 1) continue
        const gap = (1 - u - v) * depth(a) + u * depth(b) + v * depth(c) - depth(p)
        closest = Math.min(closest, gap)
        const side = p[0] < 0 ? 0 : 1
        if (shell && !ear) sides[side] = Math.min(sides[side], gap)
      }
    }
  }
  return [closest, ...sides]
}

const softCones = ['school-apprentice-hat', 'school-star-chart-hat', 'school-night-study-cap', 'school-cloud-tip-hat'] as const
const pointedHats = ['santa', 'witch', 'wizard-crooked-hat', ...softCones, 'school-hedge-hat', 'school-frost-hat'] as const
const berets = ['school-quill-beret', 'school-inkblot-beret'] as const
const lowCrowns = ['santa', ...softCones, ...berets] as const

// The first grid wraps around the crown. Santa's first fleece grid wraps around the cuff.
// Read the same rings as the renderer, omitting each ring's duplicate seam.
function hatGrid(hat: AvatarPose['hat'], cuff = false) {
  mesh.clear().detail = 1
  outfit(mesh, { ...neutralPose, hat }, (p) => p, (p) => p, (x, y, dz = 0) => [x, y, dz], false)
  let start = 0
  if (cuff) {
    while (start < mesh.n && mesh.vertices[16 * start + 11] !== materials.fleece) start += 1
  }
  const at = (i: number, k: number): number => mesh.vertices[16 * (start + i) + k] ?? 0
  // The night cap's striped knit turns its UVs sideways.
  const around = at(1, 6) > 0 ? 6 : 7
  let stride = 1
  while (start + stride < mesh.n && at(stride, around) > 0) stride += 1
  expect(stride).toBeGreaterThan(32)
  return { at, stride }
}

function checkRings(hat: AvatarPose['hat'], rows: number[], cuff = false): void {
  const { at, stride } = hatGrid(hat, cuff)
  for (const row of rows) {
    const first = row * stride
    const x = (i: number): number => at(first + i, 0)
    const z = (i: number): number => at(first + i, 2)
    checkEllipse(stride - 1, x, z)
  }
}

function checkEllipse(n: number, x: (i: number) => number, z: (i: number) => number): void {
  // Fit the centre and both radii from the full ring. A side clamp can leave the four axial points looking right.
  const step = tau / n
  const mean = (f: (i: number) => number): number => Array.from({ length: n }, (_, i) => f(i)).reduce((a, b) => a + b, 0) / n
  const cx = mean(x), cz = mean(z)
  const w = 2 * mean((i) => x(i) * Math.sin(i * step))
  const d = 2 * mean((i) => z(i) * Math.cos(i * step))
  expect(Math.min(w, d) / Math.max(w, d)).toBeGreaterThan(0.75)
  // Three consecutive samples on an ellipse enclose a constant signed area. It vanishes on a flat and flips at a dent.
  const twiceArea = 2 * w * d * Math.sin(step) * (1 - Math.cos(step))
  for (let i = 0; i < n; i += 1) {
    expect(Math.abs(Math.hypot((x(i) - cx) / w, (z(i) - cz) / d) - 1)).toBeLessThan(0.01)
    const prev = (i + n - 1) % n, next = (i + 1) % n
    const turn = (z(i) - z(prev)) * (x(next) - x(i)) - (x(i) - x(prev)) * (z(next) - z(i))
    expect(turn / twiceArea).toBeCloseTo(1, 1)
  }
}

describe('round hat bases', () => {
  it.each(pointedHats)('keeps the %s crown elliptical', (hat) => { checkRings(hat, [0, 1, 2]) })
  it('keeps Santa’s fleece cuff round across the full roll', () => { checkRings('santa', [0, 8, 16, 23], true) })
  it.each(berets)('rounds the %s from its slumped crown to its band', (hat) => {
    checkRings(hat, [11, 15, 18])
  })
})

describe('hats on the head fur', sculptSuite, () => {
  // Gravity points down (+y). A hat perched on uncompressed fur can clear the head yet hover above the skull
  // pole at y=232. Measure the fabric at the brow, both temples and the nape, away from any dangling trim.
  it.each(lowCrowns)('rests the %s low around the crown', (hat) => {
    const { at, stride } = hatGrid(hat, hat === 'santa')
    // A quarter turn around the fleece roll reaches its underside. The berets end at their band.
    const row = hat === 'santa' ? 8 : hat.endsWith('-beret') ? 18 : 0
    const y = (u: number): number => at(row * stride + Math.round(u * (stride - 1)), 1)
    expect(y(0)).toBeGreaterThanOrEqual(248)
    expect(Math.min(y(0.25), y(0.75))).toBeGreaterThanOrEqual(240)
    expect(y(0.5)).toBeGreaterThanOrEqual(230)
  })

  it.each(lowCrowns)('clears the %s when the ears draw in on a happy tilt', (hat) => {
    const m = sculptWith({ hat, yaw: 28, pitch: 6, roll: 8, hype: 1, hatTilt: 6, time: 0 }, 0.5)
    expect(inFur(m)).toBe(0)
    expect(hatGaps(m)[0]).toBeGreaterThan(0)
  })

  it.each([...pointedHats, ...berets])('seats the %s between the ears and clear of the fur', (hat) => {
    for (const [yaw, pitch, roll] of [[0, 0, 0], [-30, 0, 0], [30, 0, 0], [-28, 0, 0], [28, 0, 0], [-28, -6, -8], [28, 6, 8]] as const) {
      const m = sculptWith({ hat, yaw, pitch, roll, time: 0 }, 0.42)
      const pose = [yaw, pitch, roll].join(', ')
      expect(inFur(m), pose).toBe(0)
      const [gap, left, right] = hatGaps(m)
      expect(gap, pose).toBeGreaterThan(0)
      expect(Math.max(left, right), pose).toBeLessThan(12)
    }
  })

  it.each([...pointedHats, ...berets])('clears the head when the %s is pulled down', (hat) => {
    // The full downward travel and the tilted pull-down from motion-accessories.ts stress different sides of the hat.
    for (const [hatBob, hatTilt] of [[-0.5, 0], [-0.3, -2]] as const) {
      const m = sculptWith({ hat, yaw: 28, pitch: 6, roll: 8, hatBob, hatTilt, time: 0 }, 0.5)
      expect(inFur(m)).toBe(0)
      expect(hatGaps(m)[0]).toBeGreaterThan(0)
    }
  })

  it('seats the party cone on the head fur', () => {
    for (const yaw of [-30, 0, 30]) expect(inFur(sculptWith({ hat: 'party', yaw, time: 0 }, 0.42))).toBeLessThan(80)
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
