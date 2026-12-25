import type { Transform3, Vec2, Vec3, Vec4 } from './types'

export const { sin, cos, sqrt, abs, max, min, exp, pow, PI } = Math
export const tau = 2 * PI
export const rad = PI / 180

export const mix = (a: number, b: number, t: number): number => a + (b - a) * t
export const sat = (x: number): number => max(0, min(1, x))
export const blend4 = (a: Vec4, b: Vec4, t: number): Vec4 => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t), mix(a[3], b[3], t)]
export const smooth = (a: number, b: number, x: number): number => {
  const t = sat((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}
export const bell = (x: number): number => exp(-x * x)
export const rgb = (str: string): Vec3 => [
  parseInt(str.slice(1, 3), 16) / 255,
  parseInt(str.slice(3, 5), 16) / 255,
  parseInt(str.slice(5, 7), 16) / 255
]
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s]
export const cross = (p: Vec3, q: Vec3): Vec3 => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]]
export const norm = (a: Vec3): Vec3 => scale(a, 1 / (Math.hypot(a[0], a[1], a[2]) || 1))

export function rotate(yaw: number, pitch: number, roll: number): Transform3 {
  const a = cos(yaw)
  const b = sin(yaw)
  const c = cos(pitch)
  const d = sin(pitch)
  const e = cos(roll)
  const f = sin(roll)
  return (p: Vec3): Vec3 => {
    const x = p[0]
    const y = p[1]
    const z = p[2]
    const u = x * a + z * b
    const w = z * a - x * b
    const v = y * c + w * d
    return [u * e - v * f, u * f + v * e, w * c - y * d]
  }
}

export const num = (a: ArrayLike<number>, i: number): number => a[i] ?? 0
/** One cell of a Float64Array table. The per-vertex skin and face code reads its tables through it, so the inlined load
 * stays monomorphic; num(), shared by every array kind in the sculpt, would make it generic. */
export const cell = (table: Float64Array, i: number): number => table[i] ?? 0
export const elem = <T>(a: readonly T[], i: number, fallback: T): T => a[i] ?? fallback

/** The point at t (0..1) along straight segments through `points`, evenly spaced in t; `fallback` stands in for a
 * missing point (t below 0). t = 1 still mixes the last segment rather than returning its end: a + (b - a) can round
 * differently from b, and the item meshes keep those bytes. */
export function samplePath3(points: readonly Readonly<Vec3>[], t: number, fallback: Readonly<Vec3>): Vec3 {
  const pos = t * (points.length - 1)
  const i = min(points.length - 2, Math.floor(pos))
  const a = points[i] ?? fallback
  const b = points[i + 1] ?? a
  const k = pos - i
  return [mix(a[0], b[0], k), mix(a[1], b[1], k), mix(a[2], b[2], k)]
}

// Nonuniform cubic Hermite interpolation through anatomical sections.
export function profile(keys: readonly (readonly number[])[], y: number): number[] {
  const empty: readonly number[] = [0]
  let i = 0
  while (i < keys.length - 2 && num(elem(keys, i + 1, empty), 0) < y) i += 1
  const a = elem(keys, max(i - 1, 0), empty)
  const b = elem(keys, i, empty)
  const c = elem(keys, i + 1, b)
  const d = elem(keys, min(i + 2, keys.length - 1), c)
  const a0 = num(a, 0)
  const b0 = num(b, 0)
  const c0 = num(c, 0)
  const d0 = num(d, 0)
  const h = c0 - b0
  const t = sat((y - b0) / h)
  const u = 1 - t
  const blend = t * t * (3 - 2 * t)
  const weight = h * t * u
  const result = new Array<number>(max(0, b.length - 1))
  for (let j = 1; j < b.length; j += 1) {
    const from = num(b, j)
    const to = num(c, j)
    result[j - 1] = mix(from, to, blend) +
      weight * (u * (to - num(a, j)) / (c0 - a0) - t * (num(d, j) - from) / (d0 - b0))
  }
  return result
}

/** The cells Mesh.grid gives `n` at a detail: detail scales it down to `floor`, never above n. */
export const gridCount = (n: number, detail: number, floor = 3): number => detail < 1 ? min(n, max(floor, Math.ceil(n * detail))) : n

/** Half a pixel at the default 410 px box (1024 design units across). */
export const hairRadius = 1.25

export class Mesh {
  detail = 1
  n = 0
  count = 0
  fur = 0
  opaque = 0
  skipStaticDesk = false
  staticDeskSplit: number | undefined = undefined
  frame = new Float32Array(20)
  // Item triangles with a translucent finish, moved out of the opaque pass until the transparent pass (outfit.ts).
  deferred: number[] = []
  // Up to six capsules (a.xyz, radius, b.xyz, strength) that cast the soft key shadow of the contact shade.
  occluders = new Float32Array(48)
  // The lights worn items cast (ItemContext.light), one per slot, four of them (outfit.ts lightSlot, the shader's
  // itemLights): centre.xyz, body radius, rgb, power; power 0 is none.
  lights = new Float32Array(32)
  vertices = new Float32Array(285000 * 16)
  indices = new Uint32Array(1450000)

  clear(): this {
    this.n = 0
    this.count = 0
    this.fur = 0
    this.opaque = 0
    this.deferred.length = 0
    this.staticDeskSplit = undefined
    this.occluders = new Float32Array(48)
    this.lights = new Float32Array(32)
    return this
  }

  occlude(a: Vec3, b: Vec3, radius: number, strength = 1): void {
    const k = this.occluders.findIndex((_, i) => i % 8 === 3 && this.occluders[i] === 0)
    if (k >= 0) this.occluders.set([...a, radius, ...b, strength], k - 3)
  }

  /** Sets light slot 0 to 3 (ItemContext.light documents the arguments), with the radius turned into world units. */
  castLight(slot: number, xf: Transform3, p: Vec3, radius: number, color: Vec3 | Vec4, power = 1): void {
    const at = xf(p)
    const [x, y, z] = sub(xf(add(p, [radius, 0, 0])), at)
    this.lights.set([...at, Math.hypot(x, y, z), color[0], color[1], color[2], power], 8 * slot)
  }

  point(p: Vec3, uv: Vec2, material: Vec4, flow?: Vec4): void {
    const k = this.n++ * 16
    const a = this.vertices
    a[k] = p[0]
    a[k + 1] = p[1]
    a[k + 2] = p[2]
    a[k + 3] = 0
    a[k + 4] = 0
    a[k + 5] = 0
    a[k + 6] = uv[0]
    a[k + 7] = uv[1]
    a[k + 8] = material[0]
    a[k + 9] = material[1]
    a[k + 10] = material[2]
    a[k + 11] = material[3]
    // No default array for a missing flow: point() runs for every vertex and the zeros need no allocation.
    a[k + 12] = flow ? flow[0] : 0
    a[k + 13] = flow ? flow[1] : 0
    a[k + 14] = flow ? flow[2] : 0
    a[k + 15] = flow ? flow[3] : 0
  }

  // Detail scales both counts down to `floor` (never above the requested count): round parts keep a minimum
  // number of sides so tubes and cushions do not turn into bars and boxes at product detail.
  grid(nx: number, ny: number, fn: (u: number, v: number, i: number, j: number) => void, flip = false, floor: Vec2 = [3, 3]): void {
    nx = gridCount(nx, this.detail, floor[0])
    ny = gridCount(ny, this.detail, floor[1])
    const first = this.n
    const stride = nx + 1
    for (let j = 0; j <= ny; j += 1) {
      for (let i = 0; i <= nx; i += 1) fn(i / nx, j / ny, i, j)
    }
    this.computeNormalsAndTriangles(first, nx, ny, stride, flip)
  }

  private computeNormalsAndTriangles(first: number, nx: number, ny: number, stride: number, flip: boolean): void {
    const a = this.vertices
    const I = this.indices
    const sign = flip ? -1 : 1
    for (let j = 0; j <= ny; j += 1) {
      for (let i = 0; i <= nx; i += 1) {
        const idx = first + j * stride + i
        const k = idx * 16
        const l = i ? k - 16 : k
        const r = i < nx ? k + 16 : k
        const t = j ? k - 16 * stride : k
        const b = j < ny ? k + 16 * stride : k
        const x = num(a, r) - num(a, l)
        const y = num(a, r + 1) - num(a, l + 1)
        const z = num(a, r + 2) - num(a, l + 2)
        const u = num(a, b) - num(a, t)
        const v = num(a, b + 1) - num(a, t + 1)
        const w = num(a, b + 2) - num(a, t + 2)
        const X = y * w - z * v
        const Y = z * u - x * w
        const Z = x * v - y * u
        const inv = sign / (sqrt(X * X + Y * Y + Z * Z) || 1)
        a[k + 3] = X * inv
        a[k + 4] = Y * inv
        a[k + 5] = Z * inv
        if (i < nx && j < ny) {
          let m = this.count
          I[m++] = idx
          I[m++] = idx + 1
          I[m++] = idx + stride
          I[m++] = idx + stride
          I[m++] = idx + 1
          I[m++] = idx + stride + 1
          this.count = m
        }
      }
    }
  }

  // Parallel transport keeps thin pipes and whiskers from twisting at bends.
  tube(
    path: (t: number) => Vec3, radius: number | ((t: number) => number), mat: Vec4, segments = 24, sides = 8,
    flow?: (t: number) => Vec4
  ): void {
    let axis: Vec3 | undefined
    let center: Vec3 = [0, 0, 0]
    let tangent: Vec3 = [0, 0, 1]
    let n: Vec3 = [1, 0, 0]
    let b: Vec3 = [0, 1, 0]
    let r = 1
    let ringFlow: Vec4 | undefined
    // Every ring has the same angles u = i / sides: the first ring fills the table, the others read it.
    const ringCos: number[] = []
    const ringSin: number[] = []
    // Two units is one output pixel at the default 1080p box: thicker tubes must still read as round.
    const widest = typeof radius === 'function' ? max(radius(0), radius(0.5), radius(1)) : radius
    this.grid(sides, segments, (u, v, i, j) => {
      if (i === 0) {
        center = path(v)
        tangent = norm(sub(path(min(1, v + 0.001)), path(max(0, v - 0.001))))
        axis ??= abs(tangent[2]) < 0.96 ? [0, 0, 1] : [1, 0, 0]
        n = axis = norm(cross(tangent, cross(axis, tangent)))
        b = cross(tangent, n)
        r = typeof radius === 'function' ? radius(v) : radius
        // flow is a function of t alone (strand coverage, glow): once per ring is the value of every vertex on it.
        ringFlow = flow?.(v)
      }
      if (j === 0) {
        ringCos[i] = cos(u * tau)
        ringSin[i] = sin(u * tau)
      }
      const c = r * (ringCos[i] ?? 0)
      const s = r * (ringSin[i] ?? 0)
      // center + (n * r cos + b * r sin), the same sums as add(center, add(scale(n, ...), scale(b, ...))) without the temporaries.
      this.point([center[0] + (n[0] * c + b[0] * s), center[1] + (n[1] * c + b[1] * s), center[2] + (n[2] * c + b[2] * s)], [u, v], mat, ringFlow)
    }, false, [widest >= 2 ? 6 : 3, 3])
  }

  /** A hair (whisker, ear hair) at least one output pixel wide at the default 410 px box (radius 1.25 units): the
   * thinner modelled width becomes coverage in detail.x, so sub-pixel hairs fade instead of breaking into dashes. */
  strand(path: (t: number) => Vec3, radius: (t: number) => number, mat: Vec4, segments: number): void {
    this.tube(path, (t) => max(hairRadius, radius(t)), mat, segments, 3, (t) => [min(1, radius(t) / hairRadius), 0, 0, 0])
  }

  oval(at: Vec3, r: Vec3, mat: Vec4, xf: Transform3 = (p) => p, div = 16, flow?: Vec4): void {
    this.grid(div * 2, div, (u, v) => {
      const a = u * tau
      const t = PI * (v - 0.5)
      this.point(xf(add(at, [r[0] * sin(a) * cos(t), r[1] * sin(t), r[2] * cos(a) * cos(t)])), [u, v], mat, flow)
    })
  }

  snapshot(): { vertices: Float32Array; indices: Uint32Array; n: number; count: number } {
    return {
      vertices: this.vertices.slice(0, this.n * 16),
      indices: this.indices.slice(0, this.count),
      n: this.n,
      count: this.count
    }
  }

  appendSnapshot(snap: { vertices: Float32Array; indices: Uint32Array; n: number; count: number }): void {
    const base = this.n
    this.vertices.set(snap.vertices, base * 16)
    const dst = this.indices
    const src = snap.indices
    let out = this.count
    for (let i = 0; i < snap.count; i += 1) dst[out++] = (src[i] ?? 0) + base
    this.n += snap.n
    this.count = out
  }
}
