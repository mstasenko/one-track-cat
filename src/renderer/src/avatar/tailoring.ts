import { cos, sin, abs, max, min, PI, tau, mix, rgb, add, sub, cross, norm, elem, type Mesh } from './mesh'
import type { Transform3, Vec2, Vec3, Vec4 } from './types'

export const dye = (hex: string, type = 1): Vec4 => [...rgb(hex), type]
export const gold = dye('#ebaa40', 7)
export const brass = dye('#ba773d', 7)
export const thread = dye('#fedc95', 18)
export const cream = dye('#fff7e7', 12)
export const sparkle = dye('#fac351', 13)

const power = (v: number, h: number): number => Math.sign(v) * abs(v) ** h
export const rounded = (a: number, h = 0.46): Vec2 => [power(cos(a), h), power(sin(a), h)]

// Rounded housings, rolled fabric knots, and leather labels share this loft.
export function cushion(m: Mesh, xf: Transform3, at: Vec3, r: Vec3, material: Vec4, h = 0.43, div = 9): void {
  m.grid(div * 2, div, (u, v) => {
    const [x, y] = rounded(u * tau, h)
    const [s, z] = rounded((v - 0.5) * PI, h)
    m.point(xf(add(at, [r[0] * s * x, r[1] * s * y, r[2] * z])), [u * 19, v * 8], material)
  })
}

export function seam(m: Mesh, path: (t: number) => Vec3, count: number, mat: Vec4 = thread, r = 0.96): void {
  for (let i = 0; i < count; i += 1) {
    m.tube((t) => path((i + 0.12 + 0.64 * t) / count), r, mat, 2, 4)
  }
}

export function pom(m: Mesh, xf: Transform3, at: Vec3, size: number, color: Vec4): void {
  m.oval(at, [size, size, size], color, xf, 16)
  // Distribute individual tufts around the sphere on a golden-angle spiral.
  for (let i = 0; i < 268; i += 1) {
    const a = i * 2.39996
    const b = Math.asin(1 - (2 * (i + 0.5)) / 268)
    const h = size * (1.055 + 0.14 * sin(i * 53) ** 2)
    const ray: Vec3 = [sin(a) * cos(b), sin(b), cos(a) * cos(b)]
    m.tube(
      (t) => xf([
        at[0] + ray[0] * mix(size * 0.91, h, t) + 2.3 * sin(i) * t * t,
        at[1] + ray[1] * mix(size * 0.91, h, t) + 2.3 * sin(i + 7) * t * t,
        at[2] + ray[2] * mix(size * 0.91, h, t) + 2.3 * sin(i + 14) * t * t
      ]),
      (t) => size * (0.088 - 0.045 * t * t),
      color,
      4,
      4
    )
  }
}

export function buckle(m: Mesh, xf: Transform3, at: Vec3, w: number, h: number, r: number, metal: Vec4 = gold): void {
  m.tube((u) => {
    const [x, y] = rounded(tau * u, 0.39)
    return xf(add(at, [x * w, y * h, 0]))
  }, r, metal, 40, 7)
  m.tube((u) => xf(add(at, [w * (1.18 * u - 1), 0, r * 0.5])), r * 0.67, metal, 6, 6)
  m.oval(add(at, [-w, 0, 0]), [r * 1.27, r * 2.1, r * 1.27], metal, xf, 5)
}

/** Detail-independent floor for visible curved cross-sections. */
export const effectiveSegs = (m: Mesh, requested: number, floor: number): number =>
  max(requested, Math.ceil(floor / max(0.01, min(1, m.detail))))

function writeVertex(m: Mesh, p: Vec3, normal: Vec3, uv: Vec2, mat: Vec4, flow: Vec4): number {
  const idx = m.n++
  const k = idx * 16
  const a = m.vertices
  a[k] = p[0]; a[k + 1] = p[1]; a[k + 2] = p[2]
  a[k + 3] = normal[0]; a[k + 4] = normal[1]; a[k + 5] = normal[2]
  a[k + 6] = uv[0]; a[k + 7] = uv[1]
  a[k + 8] = mat[0]; a[k + 9] = mat[1]; a[k + 10] = mat[2]; a[k + 11] = mat[3]
  a[k + 12] = flow[0]; a[k + 13] = flow[1]; a[k + 14] = flow[2]; a[k + 15] = flow[3]
  return idx
}

/** Emit one indexed triangle with explicit normal and mesh capacity check. */
export function emitTri(
  m: Mesh, p0: Vec3, p1: Vec3, p2: Vec3,
  uv0: Vec2, uv1: Vec2, uv2: Vec2,
  mat: Vec4, normal?: Vec3, flow: Vec4 = [0, 0, 0, 0]
): void {
  if ((m.n + 3) * 16 > m.vertices.length || m.count + 3 > m.indices.length) return
  const n = normal ?? norm(cross(sub(p1, p0), sub(p2, p0)))
  const i0 = writeVertex(m, p0, n, uv0, mat, flow)
  const i1 = writeVertex(m, p1, n, uv1, mat, flow)
  const i2 = writeVertex(m, p2, n, uv2, mat, flow)
  m.indices[m.count++] = i0
  m.indices[m.count++] = i1
  m.indices[m.count++] = i2
}

/** Flat polygon fan on local plane z facing +z inside xf. */
export function polyFan(m: Mesh, xf: Transform3, pts: readonly Vec2[], mat: Vec4, z = 0, center?: Vec2): void {
  if (pts.length < 3) return
  const cx = center ? center[0] : pts.reduce((s, p) => s + p[0], 0) / pts.length
  const cy = center ? center[1] : pts.reduce((s, p) => s + p[1], 0) / pts.length
  const c = xf([cx, cy, z])
  const n = norm(cross(sub(xf([cx + 1, cy, z]), c), sub(xf([cx, cy + 1, z]), c)))
  const zero: Vec2 = [0, 0]
  for (let i = 0; i < pts.length; i += 1) {
    const a = elem(pts, i, zero)
    const b = elem(pts, (i + 1) % pts.length, zero)
    emitTri(m, c, xf([a[0], a[1], z]), xf([b[0], b[1], z]), [0.5, 0.5], a, b, mat, n)
  }
}

/** Flat circular or elliptical disc on local plane z facing +z inside xf. */
export function flatDisc(m: Mesh, xf: Transform3, cx: number, cy: number, rx: number, ry: number, mat: Vec4, sides = 16, z = 0): void {
  const pts: Vec2[] = []
  for (let i = 0; i < sides; i += 1) {
    const a = (i / sides) * tau
    pts.push([cx + rx * cos(a), cy + ry * sin(a)])
  }
  polyFan(m, xf, pts, mat, z, [cx, cy])
}

/** Flat stroked polyline ribbon on local plane z facing +z inside xf. */
export function strokeStrip(m: Mesh, xf: Transform3, pts: readonly Vec2[], halfW: number, mat: Vec4, z = 0, caps = false): void {
  const origin = xf([0, 0, z])
  const n = norm(cross(sub(xf([1, 0, z]), origin), sub(xf([0, 1, z]), origin)))
  const zero: Vec2 = [0, 0]
  for (let i = 0; i < pts.length - 1; i += 1) {
    const a = elem(pts, i, zero)
    const b = elem(pts, i + 1, zero)
    const dx = b[0] - a[0]
    const dy = b[1] - a[1]
    const len = Math.hypot(dx, dy)
    if (len < 1e-4) continue
    const nx = (-dy / len) * halfW
    const ny = (dx / len) * halfW
    const p0 = xf([a[0] + nx, a[1] + ny, z])
    const p1 = xf([a[0] - nx, a[1] - ny, z])
    const p2 = xf([b[0] - nx, b[1] - ny, z])
    const p3 = xf([b[0] + nx, b[1] + ny, z])
    emitTri(m, p0, p1, p2, [0, 0], [0, 1], [1, 1], mat, n)
    emitTri(m, p0, p2, p3, [0, 0], [1, 1], [1, 0], mat, n)
  }
  if (caps && pts.length > 0) {
    flatDisc(m, xf, elem(pts, 0, zero)[0], elem(pts, 0, zero)[1], halfW, halfW, mat, 6, z)
    const last = elem(pts, pts.length - 1, zero)
    flatDisc(m, xf, last[0], last[1], halfW, halfW, mat, 6, z)
  }
}

/** Fixed-station ruled ribbon preserving all stations at reduced detail. */
export function ruledRibbon(
  m: Mesh,
  cols: number,
  rows: number,
  evalPt: (u: number, v: number) => Vec3,
  evalUv: (u: number, v: number) => Vec2,
  mat: Vec4,
  flip = false
): void {
  const prev = m.detail
  m.detail = 1
  try {
    m.grid(cols, rows, (u, v) => m.point(evalPt(u, v), evalUv(u, v), mat), flip)
  } finally {
    m.detail = prev
  }
}
