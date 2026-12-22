import { add, cos, max, mix, norm, PI, scale, sub, rgb, rotate, sin, smooth, sqrt, tau, type Mesh } from './mesh'
import { floatingFrame } from './fit'
import { drawB12Label } from './insignia'
import { cushion, dye, effectiveSegs, ruledRibbon } from './tailoring'
import type { AvatarPose, BodyTransform, Transform3, Vec3, Vec4 } from './types'

const b12Rear = dye('#46525c', 27)
const b12Hull = dye('#cfd4ce', 23)
const b12Lip = dye('#878f93', 7)
const b12Plate = dye('#18232d', 23)
const b12Well = dye('#263846', 1)
const b12Trim = dye('#499abc', 7)
const b12Bore = dye('#0b1826', 23)
const b12Core = dye('#09142d', 23)
const b12Glint = dye('#d8faff', 22)
const b12Mouth = dye('#0b1419', 1)
const b12Chalk = dye('#e5e7d9', 19)
const b12Rotor = dye('#33414b', 27)
const b12Red = dye('#d65542', 23)

const spectrum: readonly Vec3[] = [
  rgb('#36dfec'), rgb('#78adff'), rgb('#b76ff5'), rgb('#fc7975'), rgb('#ffbe60')
]

const b12Stations: readonly (readonly [number, number, number])[] = [
  [-34, 2, 2], [-29, 26, 21], [-17, 40, 31], [-3, 46, 34], [12, 44, 31], [23, 38, 25], [26, 35, 22]
]

function lerpStation(s0: readonly [number, number, number], s1: readonly [number, number, number], t: number): [number, number, number] {
  return [mix(s0[0], s1[0], t), mix(s0[1], s1[1], t), mix(s0[2], s1[2], t)]
}

function sampleSpectrum(u: number): Vec4 {
  const f = (u * spectrum.length) % spectrum.length
  const i0 = Math.floor(f)
  const i1 = (i0 + 1) % spectrum.length
  const t = f - i0
  const c0 = spectrum[i0] ?? [0.2, 0.85, 0.9]
  const c1 = spectrum[i1] ?? c0
  return [mix(c0[0], c1[0], t), mix(c0[1], c1[1], t), mix(c0[2], c1[2], t), 22]
}

function emitHullSpan(m: Mesh, xf: Transform3, startIdx: number, endIdx: number, mat: Vec4, az: number): void {
  const steps = (endIdx - startIdx) * 2
  m.grid(az, steps, (u, v) => {
    const pos = v * (endIdx - startIdx)
    const seg = Math.min(endIdx - startIdx - 1, Math.floor(pos))
    const a0 = b12Stations[startIdx + seg] ?? [0, 1, 1]
    const a1 = b12Stations[startIdx + seg + 1] ?? a0
    const [z, w, h] = lerpStation(a0, a1, pos - seg)
    const a = u * tau
    m.point(xf([w * cos(a), h * sin(a), z]), [u, v], mat)
  })
}

function b12Optic(m: Mesh, xf: Transform3, s: number, az: number): void {
  const cx = 20 * s
  const cy = 2
  const rings: readonly (readonly [number, number, Vec4])[] = [
    [17, 24, b12Well], [16, 30, b12Trim], [13.5, 30, b12Trim], [12.5, 26, b12Bore]
  ]
  for (let i = 0; i < rings.length - 1; i += 1) {
    const r0 = rings[i] ?? [17, 24, b12Well]
    const r1 = rings[i + 1] ?? r0
    m.grid(Math.min(az, 28), 2, (u, v) => {
      const a = u * tau
      const r = mix(r0[0], r1[0], v)
      const z = mix(r0[1], r1[1], v)
      m.point(xf([cx + r * cos(a), cy + r * sin(a), z]), [u, v], i === 1 ? b12Trim : i === 0 ? b12Well : b12Bore)
    })
  }
  m.grid(Math.min(az, 40), 5, (u, v) => {
    const a = u * tau
    const r = max(0.001, v)
    m.point(xf([cx + 12.5 * r * cos(a), cy + 12.5 * r * sin(a), 26 + 2.6 * (1 - r * r)]), [u, v], b12Core)
  }, true)
  m.grid(Math.min(az, 36), 2, (u, v) => {
    const a = u * tau
    const r = mix(0.52, 0.89, v)
    m.point(xf([cx + 12.5 * r * cos(a), cy + 12.5 * r * sin(a), 26.35 + 2.6 * (1 - r * r)]), [u, v], sampleSpectrum(u))
  }, true)
  m.oval([cx - 4, -3, 29], [2.7, 2.2, 0.65], b12Glint, xf, 5)
}

function b12RearTab(m: Mesh, xf: Transform3, s: number): void {
  const emitPart = (t0: number, t1: number, mat: Vec4): void => {
    ruledRibbon(m, 3, 2, (u, v) => {
      const t = mix(t0, t1, v)
      const x = s * mix(36, 55, t)
      const yc = mix(-5, -18, t)
      const z = mix(-13, -26, t)
      const w = mix(13, 7, t) * 0.5
      return xf([x, yc + (u * 2 - 1) * w, z + 2])
    }, (u, v) => [u, v], mat, s < 0)
    ruledRibbon(m, 3, 2, (u, v) => {
      const t = mix(t0, t1, v)
      const x = s * mix(36, 55, t)
      const yc = mix(-5, -18, t)
      const z = mix(-13, -26, t)
      const w = mix(13, 7, t) * 0.5
      return xf([x, yc + (u * 2 - 1) * w, z - 2])
    }, (u, v) => [u, v], mat, s > 0)
  }
  emitPart(0, 0.72, b12Hull)
  emitPart(0.72, 1, b12Red)
}

/** Canonical compact ovoid B-12 drone with TWO rainbow optics, forehead ID, and red-tipped tabs. */
export function b12Drone(m: Mesh, q: AvatarPose, body: BodyTransform): void {
  const { xf } = floatingFrame(q, body)
  const az = effectiveSegs(m, 48, 16)
  // Separate spans duplicate boundary vertices at material transitions.
  emitHullSpan(m, xf, 0, 2, b12Rear, az)
  m.tube((u) => xf([41.5 * cos(u * tau), 32 * sin(u * tau), -12]), 1.6, b12Mouth, Math.min(az, 32), 4)
  emitHullSpan(m, xf, 2, 5, b12Hull, az)
  emitHullSpan(m, xf, 5, 6, b12Lip, az)
  // Shallow recessed face plate + return band linking front lip.
  m.grid(Math.min(az, 36), 2, (u, v) => {
    const a = u * tau
    const r = max(0.001, v)
    m.point(xf([36 * r * cos(a), 23 * r * sin(a), 23]), [u, v], b12Plate)
  }, true)
  m.grid(Math.min(az, 36), 2, (u, v) => {
    const a = u * tau
    m.point(xf([mix(35, 36, v) * cos(a), mix(22, 23, v) * sin(a), mix(26, 23, v)]), [u, v], b12Lip)
  })
  for (const s of [-1, 1]) {
    b12Optic(m, xf, s, az)
    b12RearTab(m, xf, s)
    m.tube((t) => xf([s * mix(17, 27, t), mix(-28, -55, t), mix(-5, -13, t)]), (t) => mix(2, 1.2, t), b12Lip, 6, 4)
    m.oval([s * 27, -55, -13], [3, 3, 3], b12Red, xf, 4)
  }
  m.tube((t) => xf([mix(0, 3, t), mix(-30, -61, t), mix(-11, -15, t)]), 1.2, b12Lip, 5, 4)
  m.oval([3, -61, -15], [2.2, 2.2, 2.2], b12Chalk, xf, 4)
  cushion(m, xf, [0, 19, 24.6], [5, 1.5, 0.8], b12Mouth, 0.45, 4)
  cushion(m, xf, [0, -23, 25], [13, 5, 1.8], b12Plate, 0.42, 4)
  drawB12Label(m, ([x, y, z]) => xf([x, y - 23, z + 27.35]), 20, 7, b12Chalk, m.detail >= 0.5)
  m.tube((u) => xf([13 * cos(u * tau), 13 * sin(u * tau), -32]), 3, b12Rotor, Math.min(az, 24), 5)
  m.oval([0, 0, -32], [11, 11, 2.5], b12Mouth, xf, 6)
}

const porcelain = dye('#e2e6ea', 23)
const shroud = dye('#cdd4da', 23)
const graphite = dye('#1b2229', 23)
const joint = dye('#2c353e', 27)
const bore = dye('#080e17')
const patrol = rgb('#28d7ff')
const alert = rgb('#ff9428')
const hover = dye('#83dfee', 22)

// Slice through the optical axis facing the orthographic camera. A single
// falloff across the slice avoids double blending the two walls of a cone.
function scanLight(m: Mesh, eye: Transform3, color: Vec3): void {
  const origin = eye([0, 0, 26])
  const axis = sub(eye([0, 0, 425]), origin)
  const across = norm([-axis[1], axis[0], 0])
  m.grid(2, 36, (u, v) => {
    const x = 2 * u - 1
    const center = add(origin, scale(axis, v))
    m.point(add(center, scale(across, x * (7 + 111 * v))), [x, v], [...color, 29])
  })
}

function sentinelOptic(m: Mesh, eye: Transform3, color: Vec3): void {
  const led: Vec4 = [...color, 22]
  const segs = effectiveSegs(m, 48, 16)
  m.oval([0, 0, 0], [29, 29, 24], graphite, eye, 14)
  const rim = (radius: number, z: number, width: number, mat: Vec4): void => {
    m.tube((t) => eye([radius * cos(tau * t), radius * sin(tau * t), z]), width, mat, segs, 8)
  }
  rim(24, 12, 3.6, joint)
  rim(21, 16, 3.5, bore)
  m.oval([0, 0, 16], [19, 19, 9], bore, eye, 12)
  rim(14, 22.6, 2.3, led)
  rim(9, 24, 0.9, joint)
  m.oval([0, 0, 24], [6.8, 6.8, 2.4], led, eye, 9)
  m.oval([-2, -2, 26], [2.7, 2.7, 1], b12Glint, eye, 5)
}

function sentinelSide(m: Mesh, xf: Transform3, side: number): void {
  // The cheek narrows toward the nose and wraps underneath the recessed joint.
  const cheek: Transform3 = ([x, y, z]) => xf([
    side * (40 + x * (1 - z * 0.008) - 0.09 * z - 0.009 * y * y), y + 1 - z * 0.12, z - 2
  ])
  m.oval([0, 0, 0], [18, 28, 37], shroud, cheek, 18)
  for (const z of [-10, -3, 4]) {
    m.tube((t) => {
      const y = mix(-9, 7, t)
      const d = z - 0.42 * y
      return cheek([18 * sqrt(1 - (y / 28) ** 2 - (d / 37) ** 2), y, d])
    }, 1.6, graphite, 6, 5)
  }
  m.oval([7, 4, 29], [5, 5.5, 5], joint, cheek, 7)
  m.oval([7, 4, 33], [2.5, 2.7, 2], bore, cheek, 6)
  const rail: Transform3 = ([x, y, z]) => xf([side * (24 + x), 30 + y + 0.23 * z, z])
  cushion(m, rail, [0, 0, 5], [7, 7, 17], graphite, 0.6, 7)
  m.tube((t) => rail([0, 0, 17 + t * 20]), 4, joint, 3, 10)
  m.oval([0, 0, 37], [4.2, 4.2, 1.4], bore, rail, 6)
}

/** Sweeping gimbal and light share a single time sample in both passes. */
export function sentinelDrone(m: Mesh, q: AvatarPose, body: BodyTransform, transparent: boolean): void {
  const frame = floatingFrame(q, body)
  const { theta } = frame
  const cant = rotate(-0.23 + 0.09 * sin(theta * 2), 0.07, 0.04)
  const xf: Transform3 = (p) => frame.xf(add([0, 5 * sin(theta * 3), 0], cant(p)))
  const aim = rotate(-0.14 + 0.26 * sin(theta * 3), 0.46 + 0.07 * cos(theta * 4), 0)
  const eye: Transform3 = (p) => xf(add([0, 4, 29], aim(p)))
  const state = smooth(0.15, 0.84, -cos(theta * 2))
  const color = add(scale(patrol, 1 - state), scale(alert, state))
  if (transparent) { scanLight(m, eye, color); return }

  m.oval([0, 1, -3], [49, 37, 50], graphite, xf, 16)
  const hood: Transform3 = ([x, y, z]) => xf([
    x * (1 + 0.004 * z), -16 + y + 0.002 * z * z + 0.0018 * x * x, z - 7
  ])
  m.oval([0, 0, 0], [54, 27, 56], porcelain, hood, 24)
  m.oval([0, -42, -10], [8, 5, 22], graphite, xf, 9)
  for (const s of [-1, 1]) sentinelSide(m, xf, s)
  m.oval([0, 35, -9], [24, 8, 22], joint, xf, 10)
  m.tube((t) => xf([21 * sin(t * tau), 40, -9 + 19 * cos(t * tau)]), 1.9, hover, 32, 6)
  sentinelOptic(m, eye, color)
}

const snitchGold = dye('#e8ae38', 7)
const snitchSeam = dye('#a86b22', 27)
const snitchSilver = rgb('#dce5ea')
const snitchChamp = rgb('#e9cc84')

function snitchWingPoint(s: number, t: number, v: number, phi: number, theta: number): Vec3 {
  const len = 47 * t
  const b = (2 * v - 1) * 8.5 * Math.pow(sin(PI * t), 0.72)
  return [
    s * (18 + len * cos(phi) + b * sin(phi)),
    -4 - len * sin(phi) + b * cos(phi) - 5 * sin(PI * t),
    -7 * t + 2.5 * sin(PI * v) * sin(PI * t) + 2 * sin(40 * theta - 3 * t) * t * t
  ]
}

const wingRibTargets: readonly (readonly [number, number])[] = [
  [0.48, 0.06], [0.68, 0.28], [0.84, 0.57], [0.94, 0.85]
]

/** Chased Golden Snitch with articulated ribbed sails driven by absolute sample time. */
export function goldenSnitch(m: Mesh, q: AvatarPose, body: BodyTransform): void {
  const { xf, theta } = floatingFrame(q, body)
  const phi = 0.37 + 0.49 * sin(40 * theta)
  m.oval([0, 0, 0], [21, 21, 21], snitchGold, xf, 10)
  for (const beta of [-0.63, 0.63]) {
    m.tube((u) => {
      const a = u * tau
      return xf([21.3 * cos(a), 21.3 * sin(a) * cos(beta), 21.3 * sin(a) * sin(beta)])
    }, 0.9, snitchSeam, effectiveSegs(m, 32, 16), 4)
  }
  m.oval([-6, -7, 19.5], [2.4, 2.0, 0.9], b12Glint, xf, 4)
  for (const s of [-1, 1]) {
    m.oval([s * 18, -4, 0], [4, 5, 5], snitchSeam, xf, 5)
    m.grid(24, 6, (t, v) => {
      const col: Vec4 = [
        mix(snitchChamp[0], snitchSilver[0], smooth(0.05, 0.72, t)),
        mix(snitchChamp[1], snitchSilver[1], smooth(0.05, 0.72, t)),
        mix(snitchChamp[2], snitchSilver[2], smooth(0.05, 0.72, t)),
        7
      ]
      m.point(xf(snitchWingPoint(s, t, v, phi, theta)), [t, v], col)
    }, s < 0)
    for (const edgeV of [0, 1]) {
      m.tube((t) => xf(snitchWingPoint(s, t, edgeV, phi, theta)), 0.95, snitchSeam, 18, 4)
    }
    for (const [tt, tv] of wingRibTargets) {
      m.tube((u) => xf(snitchWingPoint(s, mix(0.08, tt, u), mix(0.5, tv, u), phi, theta)), (u) => mix(0.85, 0.45, u), snitchSeam, 5, 3)
    }
  }
}
