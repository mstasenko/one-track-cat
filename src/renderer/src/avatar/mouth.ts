import { abs, add, bell, cos, max, mix, PI, pow, rgb, scale, sin, smooth, sub, tau, type Mesh } from './mesh'
import { lip, oralSteps } from './profiles'
import { dye } from './tailoring'
import type { RigContext } from './character'
import type { AvatarPose, SurfaceFn, Transform3, Vec3, Vec4 } from './types'

function sculptTooth(
  m: Mesh, spin: Transform3, anchor: Vec3, side: number, low: boolean,
  radius: number, length: number, depth: number, tooth: 'canine' | 'incisor' | 'premolar'
): void {
  const canine = tooth === 'canine'
  const incisor = tooth === 'incisor'
  const tint: Vec4 = low ? [0.91, 0.85, 0.73, 38] : [0.97, 0.91, 0.80, 38]
  m.grid(canine ? 16 : 8, canine ? 12 : 4, (u, v) => {
    const a = u * tau
    const r = radius * (incisor ? pow(1 - v ** 4, 0.32) : pow(1 - v, 0.71) * (1 + 0.12 * sin(PI * v)))
    // The shaft bows out at the gum and sweeps inward and back at the tip.
    const lean = canine ? side * (0.09 - 0.17 * v) : 0
    const bend = canine ? (low ? 0.43 - 0.21 * v : 0.12 - 0.36 * v) : -0.13 * v
    const dx = r * cos(a) + length * v * lean
    const dy = (low ? -1 : 1) * v * length
    const dz = r * (canine ? 1.15 : 0.78) * sin(a) + length * v * bend - depth
    m.point(add(anchor, spin([dx, dy, dz])), [u, v], tint)
  }, !low)
}

function sculptTeeth(
  m: Mesh,
  q: AvatarPose,
  turn: number,
  spin: Transform3,
  lipEdge: (t: number, low: boolean) => Vec3
): void {
  const yawn = q.yawn ?? 0
  const reveal = smooth(0.16, 0.44, q.open) * (1 - 0.25 * q.round)
  if (reveal <= 0) return
  const length = reveal * (0.62 + 0.38 * smooth(0.22, 0.76, q.open) + 0.16 * yawn)
  // Coarse preview triangles cut across the curved rim.
  const zBack = 4 + 2 * turn + (3 + 6 * turn) * q.open * smooth(0.5, 0.15, m.detail)
  // The rim wraps back more sharply in profile. Follow its anterior arc
  // and seat the upper roots behind the narrower mandibular pair.
  const canineDepth = zBack + 3.2 + 5 * q.open
  const upperDepth = canineDepth + 2.2 + (9 + 8 * q.round) * turn * q.open
  for (const s of [-1, 1]) {
    const upper = lipEdge(s * (0.71 - 0.105 * turn), false)
    const lower = lipEdge(s * (0.55 - 0.075 * turn), true)
    sculptTooth(m, spin, upper, s, false, 2.52 * reveal, 16.4 * length, upperDepth, 'canine')
    sculptTooth(m, spin, lower, s, true, 2.12 * reveal, 13.7 * length, canineDepth - 4 * turn, 'canine')
  }
  // Six tiny upper and six tiny lower feline incisors between the canines.
  const incisorScale = smooth(0.26, 0.62, q.open) * (1 - 0.35 * q.round) * (0.78 + 0.22 * smooth(0.45, 0.85, q.open))
  if (incisorScale > 0) {
    for (let i = 0; i < 6; i += 1) {
      const slot = (i - 2.5) / 2.5
      const s = slot < 0 ? -1 : 1
      sculptTooth(m, spin, lipEdge(slot * 0.40, false), s, false, 1.15 * incisorScale, 4.5 * incisorScale, zBack + 0.7, 'incisor')
      sculptTooth(m, spin, lipEdge(slot * 0.34, true), s, true, 0.93 * incisorScale, 3.9 * incisorScale, zBack + 1.5, 'incisor')
    }
  }
  // Small side premolars visible during wide shouts and yawns.
  const premolar = smooth(0.38, 0.78, q.open) * (1 - 0.4 * q.round)
  if (premolar > 0) {
    for (const s of [-1, 1]) {
      for (const [idx, t] of [0.81, 0.93].entries()) {
        const upLen = (idx === 0 ? 4.0 : 4.5) * premolar * (1 + 0.14 * yawn)
        const loLen = (idx === 0 ? 3.5 : 3.9) * premolar * (1 + 0.14 * yawn)
        sculptTooth(m, spin, lipEdge(s * t, false), s, false, premolar, upLen, zBack + 9 + 14 * turn * q.open + idx * 1.4, 'premolar')
        sculptTooth(m, spin, lipEdge(s * (t - 0.11), true), s, true, 0.96 * premolar, loLen, zBack + 12 + 10 * turn * q.open + idx * 1.4, 'premolar')
      }
    }
  }
}

export function sculptMouthAndNose(ctx: RigContext): SurfaceFn {
  const { m, cat, q, width, turn, spin, face } = ctx
  const yawn = q.yawn ?? 0
  // A lip point depends on t and low alone within the frame, and the cavity and tongue grids ask for the same columns row
  // after row: each point is sculpted once per frame. Callers only read the points.
  const edges = [new Map<number, Vec3>(), new Map<number, Vec3>()] as const
  const lipEdge = (t: number, low: boolean): Vec3 => {
    const seen = edges[low ? 1 : 0]
    let point = seen.get(t)
    if (!point) {
      const x = abs(t) * width
      point = face(Math.sign(t) || 1, Math.asin(x / 180), lip(x), low, 0)
      seen.set(t, point)
    }
    return point
  }
  const inside = (t: number, v: number, depth: number): Vec3 => {
    const p = lipEdge(t, false)
    const b = lipEdge(t, true)
    return sub(add(scale(p, 1 - v), scale(b, v)), spin([0, 0, depth]))
  }
  if (q.open > 0) {
    // Match each half of the skin grid even when preview detail rounds its
    // column count up. The cavity and lips must share the same boundary.
    for (const start of [-1, 0]) {
      m.grid(oralSteps, 18, (u, v) => {
        const t = sin((start + u) * PI / 2)
        const depth = 20 + (21 + 10 * turn) * q.open + 13 * yawn + 23 * smooth(0.52, 0.94, v)
        const d = v === 1 ? 0 : sin(PI * v) ** 0.64 * (1 - t * t) * depth
        m.point(inside(t, v, d), [t, v], [0, 0, 0, 3])
      })
    }
    // Run from the rounded tip behind the incisors to the root in the throat.
    // Cup the sides of the midline furrow, then round them into the floor.
    const clearance = (3 + 7 * turn) * smooth(0.5, 0.15, m.detail)
    const light = smooth(0.12, 0.9, q.open)
    const rose: Vec4 = [0.55 + 0.32 * light, 0.25 + 0.26 * light, 0.3 + 0.23 * light, 10]
    m.grid(48, 28, (u, v) => {
      const t = 2 * u - 1
      const side = t * t
      const arch = sin(PI * v)
      const curl = yawn * bell((v - 0.33) / 0.25)
      const groove = (0.07 - 0.033 * arch) * bell(t / 0.16)
      const cup = 1 - groove + 0.05 * bell((abs(t) - 0.63) / 0.19)
      const lift = (0.20 + (0.24 - 0.075 * turn) * q.open) * arch + 0.21 * curl
      const h = 1 - lift * cup * (1 - side ** 3) ** 0.8 * (1 - 0.13 * side * arch)
      const depth = 11 + clearance + v * (19 + 13 * turn) + 8 * side + 6 * side ** 3
        + yawn * (4 + 6 * side + 6 * turn * arch - 2.5 * bell((v - 0.2) / 0.17))
      m.point(inside(0.51 * t, h, depth), [t, v], rose)
    })
    sculptTeeth(m, q, turn, spin, lipEdge)
  }
  const inset = 2.5 * turn * smooth(0.43, 0, q.open)
  // Keep at least four sides around the tight lip bend in coarse previews.
  const lipSides = max(8, Math.floor(4 / max(0.1, m.detail)))
  for (const low of [false, true]) {
    m.tube((u) => add(lipEdge(u * 2 - 1, low), spin([0, 0, (low ? -2.4 * q.open : 0) - inset])),
      (u) => 0.2 + sin(PI * u) ** 0.48 * (low ? 0.91 + 0.25 * q.open : 1.19), dye(low ? '#221e23' : '#19161b', 11), 56, lipSides)
  }
  const noseRgb = rgb(cat.nose)
  const nose: Vec3 = [0.043 + noseRgb[0] * 1.16, 0.043 + noseRgb[1] * 1.16, 0.043 + noseRgb[2] * 1.16]
  const surface: SurfaceFn = (x, y, dz = 0, socket?: number) =>
    add(face(Math.sign(x) || 1, Math.asin(abs(x) / 180), y, false, undefined, socket), spin([0, 0, dz]))
  m.grid(40, 20, (u, v) => {
    const t = u * 2 - 1
    const x = t * (30 - 5 * v)
    const y = mix(426 + 7 * t * t, 466 - 25 * abs(t) ** 1.45, v)
    const arch = sin(v * PI)
    const z = 1.1 + 9 * mix(arch, 0.83 * arch ** 0.55, turn) * (1 - t * t) - 3 * bell((abs(x) - 18) / 6) * bell((y - 443) / 5)
    m.point(surface(x, y, z), [u, v], [...nose, 9])
  })
  for (const s of [-1, 1]) m.tube((u) => surface(s * (11 + 15 * u), 447 - 5 * sin(u * 2.1), 6 - 2.5 * u), (u) => 0.5 + 3 * sin(u * PI), dye('#09070c'), 16, 6)
  m.tube((u) => surface(0, 458 + u * (lip(0) - 458), 3), 1.45, dye('#100b11'), 16)
  for (const s of [-1, 1]) {
    for (let row = 0; row < 3; row += 1) {
      for (let i = 0; i < 4; i += 1) {
        const x = 24 + row * 4 + i * 9
        const y = 459 + row * 7 - 1.2 * i + 1.3 * sin(i * 2 + row + s)
        const root = surface(s * x, y, 1.3)
        m.oval([0, 0, 0], [1.6, 1.2, 1.2], dye('#100f13'), (p) => add(root, spin(p)), 4)
      }
    }
  }
  return surface
}
