import { abs, cos, max, mix, PI, sin, smooth, tau, type Mesh } from './mesh'
import { neckFit, patchFrame } from './fit'
import { collectibleOrder, drawPin, outsiderGlyph } from './insignia'
import { dye, emitTri, ruledRibbon, seam } from './tailoring'
import type { AvatarPose, BodyTransform, Transform3, Vec3 } from './types'

const kraft = dye('#c4965c', 19)
const kraftInner = dye('#855432', 19)
const kraftCrease = dye('#956337', 19)
const kraftHi = dye('#e6c18a', 19)
const kraftChip = dye('#d4a064', 19)

const tornLipOffsets: readonly number[] = [
  0, -2, 1, -4, 1, -5, -11, -7, -13, -4, 0, -3, 1, -2, 0
]

function sampleLip(f: number): number {
  const pos = ((f + 1) * 0.5) * (tornLipOffsets.length - 1)
  const i = Math.min(tornLipOffsets.length - 2, Math.max(0, Math.floor(pos)))
  const a = tornLipOffsets[i] ?? 0
  const b = tornLipOffsets[i + 1] ?? a
  return mix(a, b, pos - i)
}

function bagCorner(panel: number, f: number, t: number): Vec3 {
  const w = 70 + 4 * t
  const dx = -9 * (1 - t)
  const edgeFade = smooth(0, 0.16, 1 - abs(f)) * smooth(0.86, 0.65, t)
  const ripple = 2 * sin(112 * f) * edgeFade
  if (panel === 0 || panel === 1) {
    const s = panel === 0 ? 1 : -1
    const tear = panel === 0 ? sampleLip(f) * smooth(0.86, 1, t) : 0
    return [dx + w * f, 112 + 141 * t + 6 * f + ripple + tear, 31 + 94 * s]
  }
  const s = panel === 2 ? 1 : -1
  const gusset = abs(f) < 0.24 ? -7 * (1 - abs(f) / 0.24) * sin(PI * t) : 0
  return [dx + s * (w + gusset), 112 + 141 * t + 6 * s, 31 + 94 * f]
}

/** Short inverted grocery paper bag perched between ears with torn asymmetric front lip. */
export function paperBag(m: Mesh, hat: Transform3): void {
  for (let panel = 0; panel < 4; panel += 1) {
    const flip = panel === 1 || panel === 2
    m.grid(28, 10, (u, t) => {
      const f = 2 * u - 1
      m.point(hat(bagCorner(panel, f, t)), [11 * f, 14 * t], kraft)
    }, flip)
    // Turned-down 7-unit inward paper rim at opening.
    const inner = (u: number, v: number): Vec3 => {
      const edge = bagCorner(panel, 2 * u - 1, 1)
      const inset = panel < 2 ? [0, -7 * v, (panel === 0 ? -1 : 1) * 2] : [(panel === 2 ? -1 : 1) * 2, -7 * v, 0]
      return hat([edge[0] + (inset[0] ?? 0), edge[1] + (inset[1] ?? 0), edge[2] + (inset[2] ?? 0)])
    }
    m.grid(14, 2, (u, v) => m.point(inner(u, v), [u * 6, v], kraftInner), !flip)
    if (panel >= 2) {
      m.tube((t) => hat(bagCorner(panel, 0, t)), 1.5, kraftCrease, 8, 4)
    }
  }
  // Folded closed top with 3-unit overlapping flap along x at z=20 and z=44.
  for (const [z0, z1, dy, mat] of [[-63, 44, 0, kraft], [20, 125, -3, kraftHi]] as const) {
    ruledRibbon(m, 4, 2, (u, v) => {
      const f = 2 * u - 1
      return hat([-9 + 70 * f, 112 + 6 * f + dy, mix(z0, z1, v)])
    }, (u, v) => [u * 6, v * 4], mat, true)
  }
  m.tube((t) => hat([mix(-68, -12, t), mix(139, 194, t), 126]), (t) => 0.75 * (1 - 0.85 * t), kraftCrease, 8, 4)
  m.oval([61, 120, 123], [8, 7, 3], kraftChip, hat, 4)
}

interface ClipVert {
  x: number
  y: number
  z: number
  u: number
  r: number
}

function splitPolyByPlane(poly: readonly ClipVert[], axis: 'x' | 'z', value: number): ClipVert[][] {
  if (poly.length < 3) return []
  const pos: ClipVert[] = []
  const neg: ClipVert[] = []
  const dist = (v: ClipVert): number => v[axis] - value
  const lerpV = (a: ClipVert, b: ClipVert, t: number): ClipVert => ({
    x: mix(a.x, b.x, t), y: mix(a.y, b.y, t), z: mix(a.z, b.z, t),
    u: mix(a.u, b.u, t), r: mix(a.r, b.r, t)
  })
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i]
    const b = poly[(i + 1) % poly.length]
    if (!a || !b) continue
    const da = dist(a)
    const db = dist(b)
    if (da >= 0) pos.push(a)
    if (da <= 0) neg.push(a)
    if ((da > 0 && db < 0) || (da < 0 && db > 0)) {
      const hit = lerpV(a, b, da / (da - db))
      pos.push(hit)
      neg.push(hit)
    }
  }
  const out: ClipVert[][] = []
  if (pos.length >= 3) out.push(pos)
  if (neg.length >= 3) out.push(neg)
  return out
}

function clipConeTriangle(tri: readonly [ClipVert, ClipVert, ClipVert]): ClipVert[][] {
  let polys: ClipVert[][] = [[tri[0], tri[1], tri[2]]]
  const cuts: readonly (readonly ['x' | 'z', number])[] = [['x', -73], ['x', 73], ['z', -156], ['z', 77]]
  for (const [axis, val] of cuts) {
    const next: ClipVert[][] = []
    for (const poly of polys) next.push(...splitPolyByPlane(poly, axis, val))
    polys = next
  }
  return polys.filter((poly) => {
    const cx = poly.reduce((s, p) => s + p.x, 0) / poly.length
    const cz = poly.reduce((s, p) => s + p.z, 0) / poly.length
    return !(abs(cx) > 73 && cz > -156 && cz < 77)
  })
}

const strawBase = dye('#c99c53', 21)
const strawEdge = dye('#8e602f', 21)
const seatDark = dye('#77502c', 19)
const strawLight = dye('#edcd8d', 19)
const strawDark = dye('#997039', 19)
const momoGreen = dye('#357c63', 19)
const momoSalmon = dye('#ed8268', 18)
const cordBrown = dye('#654328', 19)
const slideBrass = dye('#c08e48', 7)

function coneVert(u: number, r: number): ClipVert {
  const a = u * tau
  return { x: 256 * r * sin(a), y: 93 + 125 * r + 3 * r * r * sin(5 * a), z: 35 + 203 * r * cos(a), u, r }
}

function emitClippedCone(m: Mesh, hat: Transform3, cols: number, rows: number): void {
  const emitSub = (poly: readonly ClipVert[]): void => {
    const v0 = poly[0]
    if (!v0) return
    const p0 = hat([v0.x, v0.y, v0.z])
    for (let k = 1; k < poly.length - 1; k += 1) {
      const v1 = poly[k]
      const v2 = poly[k + 1]
      if (!v1 || !v2) continue
      const rMid = (v0.r + v1.r + v2.r) / 3
      const mat = rMid > 0.9 ? strawEdge : strawBase
      emitTri(m, p0, hat([v1.x, v1.y, v1.z]), hat([v2.x, v2.y, v2.z]), [v0.u, v0.r], [v1.u, v1.r], [v2.u, v2.r], mat)
    }
  }
  for (let j = 0; j < rows; j += 1) {
    const r0 = j / rows
    const r1 = (j + 1) / rows
    for (let i = 0; i < cols; i += 1) {
      const u0 = i / cols
      const u1 = (i + 1) / cols
      const a = coneVert(u0, r0)
      const b = coneVert(u1, r0)
      const c = coneVert(u1, r1)
      const d = coneVert(u0, r1)
      for (const poly of clipConeTriangle([a, b, c])) emitSub(poly)
      for (const poly of clipConeTriangle([a, c, d])) emitSub(poly)
    }
  }
}

/** Momo's conical straw hat with real ear cut-outs, green binding, salmon feather, Outsider triangle, and raised chin cords. */
export function momoHat(m: Mesh, hat: Transform3): void {
  const cols = max(24, Math.ceil(80 * Math.min(1, m.detail)))
  const rows = max(5, Math.ceil(12 * Math.min(1, m.detail)))
  emitClippedCone(m, hat, cols, rows)
  // Internal fabric head seat bearing the hat on the crown.
  const seatRings: readonly (readonly [number, number, number, number])[] = [
    [38, 46, 113, 35], [57, 69, 184, 27], [67, 81, 244, 16]
  ]
  m.grid(36, 5, (u, v) => {
    const pos = v * 2
    const idx = Math.min(1, Math.floor(pos))
    const r0 = seatRings[idx] ?? [38, 46, 113, 35]
    const r1 = seatRings[idx + 1] ?? r0
    const k = pos - idx
    const a = u * tau
    m.point(hat([mix(r0[0], r1[0], k) * sin(a), mix(r0[2], r1[2], k), mix(r0[3], r1[3], k) + mix(r0[1], r1[1], k) * cos(a)]), [u, v], seatDark)
  })
  // Decorative straw concentric strips.
  const stripRadii: readonly number[] = [0.24, 0.41, 0.58, 0.75, 0.91]
  stripRadii.forEach((r, idx) => {
    const mat = idx % 2 === 0 ? strawLight : strawDark
    m.tube((u) => {
      const a = mix(-0.36 * PI, 0.36 * PI, u)
      return hat([256 * r * sin(a), 93 + 125 * r + 3 * r * r * sin(5 * a) - 0.8, 35 + 203 * r * cos(a)])
    }, 1.4, mat, 22, 4)
  })
  // Green bound front rim and coral/salmon curved feather stitch.
  m.tube((u) => {
    const v = coneVert(mix(-0.22, 0.22, u), 1)
    return hat([v.x, v.y, v.z])
  }, 3, momoGreen, 28, 5)
  m.tube((u) => {
    const a = mix(0.35, 0.53, u)
    const r = mix(0.76, 0.97, u)
    return hat([256 * r * sin(a), 93 + 125 * r + 3 * r * r * sin(5 * a) - 2.2, 35 + 203 * r * cos(a)])
  }, (u) => 2.8 * sin(PI * u) + 0.5, momoSalmon, 10, 4)
  // Blue triangular backing on the front + cyan Outsider glyph.
  const triXf: Transform3 = ([x, y, z]) => hat([x, 191 + y, 208 + 0.6 * y + z])
  emitTri(m, triXf([-13, 7, 0]), triXf([0, -13, 0]), triXf([13, 7, 0]), [0, 1], [0.5, 0], [1, 1], dye('#145385', 19))
  outsiderGlyph(m, triXf, 7, dye('#80f4f3', 22), 1.4)
  // Split raised chin cords clear of whisker pads with brass slide toggles.
  for (const s of [-1, 1]) {
    const pts: readonly Vec3[] = [
      [217 * s, 201, 81], [221 * s, 301, 51], [211 * s, 382, 40], [220 * s, 430, 2]
    ]
    m.tube((t) => {
      const pos = t * 3
      const i = Math.min(2, Math.floor(pos))
      const fallback: Vec3 = [217 * s, 201, 81]
      const a = pts[i] ?? fallback
      const b = pts[i + 1] ?? a
      const k = pos - i
      return hat([mix(a[0], b[0], k), mix(a[1], b[1], k), mix(a[2], b[2], k)])
    }, 2.4, cordBrown, 12, 4)
    m.oval([220 * s, 430, 2], [6, 6, 6], slideBrass, hat, 5)
  }
}

const bandanaPetrol = dye('#255e63', 19)
const bandanaRust = dye('#91432d', 19)
const bandanaTrim = dye('#b48a57', 16)
const bandanaStitch = dye('#dac198', 19)

/** Outsider bandana with petrol face, rust underfold, stitched bib, central glowing sign, and 6 pins. */
export function outsiderBandana(m: Mesh, q: AvatarPose, head: Transform3, body: BodyTransform): void {
  const { J, W, P, Y, band } = neckFit(q, head, body)
  m.grid(96, 14, (u, f) => {
    const a = tau * (u - 0.5)
    m.point(band(a, f, false), [u * 48, f * 8], bandanaPetrol)
  })
  m.tube((u) => band(tau * (u - 0.5), 0, false), 2, bandanaRust, 64, 4)
  m.tube((u) => band(tau * (u - 0.5), 1, false), 2, bandanaRust, 64, 4)
  const bib = (u: number, t: number): Vec3 => {
    const x = 2 * u - 1
    return P(x * (158 - 151 * t), J + (717 - J) * t, 36 + 3 * cos(9 * x))
  }
  m.grid(22, 24, (u, t) => m.point(bib(u, t), [u * 14, t * 14], bandanaPetrol))
  for (const edge of [0, 1]) {
    m.tube((t) => bib(edge, t), 2.3, bandanaTrim, 18, 4)
    const stitchCount = 14
    for (let i = 0; i < stitchCount; i += 1) {
      if (i % 7 === 6) continue
      const t0 = i / stitchCount
      const t1 = (i + 0.55) / stitchCount
      seam(m, (u) => {
        const p = bib(edge === 0 ? 0.05 : 0.95, mix(t0, t1, u))
        return [p[0], p[1], p[2] + 1.8]
      }, 1, bandanaStitch, 0.9)
    }
  }
  const mountOnBand = (angle: number, draw: (xf: Transform3) => void): void => {
    const y = Y(angle, 0.47, false)
    const c = W(angle, y, 47)
    const tx: Vec3 = [W(angle + 0.01, y, 47)[0] - W(angle - 0.01, y, 47)[0], W(angle + 0.01, y, 47)[1] - W(angle - 0.01, y, 47)[1], W(angle + 0.01, y, 47)[2] - W(angle - 0.01, y, 47)[2]]
    const ty: Vec3 = [W(angle, y + 1, 47)[0] - W(angle, y - 1, 47)[0], W(angle, y + 1, 47)[1] - W(angle, y - 1, 47)[1], W(angle, y + 1, 47)[2] - W(angle, y - 1, 47)[2]]
    const insideRef = body([0, y, -24])
    const xf = patchFrame(c, tx, ty, insideRef)
    // Short cloth backing post so medallions never appear to float off the wrap.
    const post = W(angle, y, 31)
    m.tube((t) => [mix(post[0], c[0], t), mix(post[1], c[1], t), mix(post[2], c[2], t)], 5, bandanaPetrol, 2, 5)
    draw(xf)
  }
  mountOnBand(0, (xf) => {
    outsiderGlyph(m, xf, 12.5, dye('#80f4f3', 22), 2.2)
    m.oval([0, 0, 0.5], [16, 16, 1.8], dye('#145385', 19), xf, 6)
  })
  const pinAngles: readonly number[] = [-0.65, -0.46, -0.27, 0.27, 0.46, 0.65]
  pinAngles.forEach((angle, idx) => {
    const id = collectibleOrder[idx]
    if (!id) return
    mountOnBand(angle, (xf) => drawPin(m, xf, 11, id))
  })
}
