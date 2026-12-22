import { abs, cos, max, mix, PI, sin, smooth, sqrt, tau, type Mesh } from './mesh'
import { opticalTransform } from './fit'
import { outsiderGlyph } from './insignia'
import { cushion, dye, effectiveSegs } from './tailoring'
import type { AvatarGlasses } from '@shared/avatar-types'
import type { AvatarPose, Transform3, Vec3, Vec4 } from './types'

interface LensSpec {
  w: number
  h: number
  bx: number
  by: number
  rimR: number
  taper: boolean
  housing: Vec4
  accent: Vec4
  leftLens: Vec4
  rightLens: Vec4
  opacity: number
}

const eyewearSpecs: Record<'stray-doc-goggles' | 'wizard-spectrespecs' | 'wizard-goggles', LensSpec> = {
  'stray-doc-goggles': {
    w: 65, h: 52, bx: 0, by: 0, rimR: 5, taper: true,
    housing: dye('#29252d', 1), accent: dye('#ae7840', 7),
    leftLens: dye('#a487d7', 5), rightLens: dye('#a487d7', 5), opacity: 0.12
  },
  'wizard-spectrespecs': {
    w: 65, h: 54, bx: 0, by: 0, rimR: 4, taper: false,
    housing: dye('#b71848', 23), accent: dye('#137d9b', 23),
    leftLens: dye('#eb7eaa', 5), rightLens: dye('#6fbaef', 5), opacity: 0.13
  },
  'wizard-goggles': {
    w: 64, h: 49, bx: 0.2, by: 0.21, rimR: 6, taper: true,
    housing: dye('#643c2a', 16), accent: dye('#bd8846', 7),
    leftLens: dye('#e8ae65', 5), rightLens: dye('#e8ae65', 5), opacity: 0.14
  }
}

function lensLocal(s: number, X: number, Y: number, spec: LensSpec, dz = 0): Vec3 {
  const r2 = X * X + Y * Y
  return [
    s * (82 + spec.w * X * (1 + spec.bx * Y * Y)),
    365 + spec.h * Y * (1 + spec.by * X * X),
    211 - 15 * X - 5 * r2 + 26 * max(0, Y) ** 2 * smooth(0.8, -0.24, X) + 6 * max(0, -Y) ** 2 + dz
  ]
}

const templePts: readonly Vec3[] = [
  [163, 302, 197], [179, 292, 154], [191, 307, 92], [195, 341, 28], [191, 349, 10]
]

function sampleTemple(s: number, start: Vec3, t: number): Vec3 {
  const pts: readonly Vec3[] = [start, ...templePts.map(([x, y, z]): Vec3 => [s * x, y, z])]
  const pos = t * (pts.length - 1)
  const i = Math.min(pts.length - 2, Math.floor(pos))
  const a = pts[i] ?? start
  const b = pts[i + 1] ?? a
  const k = pos - i
  return [mix(a[0], b[0], k), mix(a[1], b[1], k), mix(a[2], b[2], k)]
}

const bridgePts: readonly Vec3[] = [
  [-30, 338, 220], [-14, 330, 221], [0, 327, 221], [14, 330, 221], [30, 338, 220]
]

function sampleBridge(spec: LensSpec, t: number): Vec3 {
  const Y = -27 / spec.h
  const X = -sqrt(max(0, 1 - Y * Y))
  const leftEnd = lensLocal(-1, X, Y, spec)
  const rightEnd = lensLocal(1, X, Y, spec)
  const pts: readonly Vec3[] = [leftEnd, ...bridgePts.slice(1, 4), rightEnd]
  const pos = t * (pts.length - 1)
  const i = Math.min(pts.length - 2, Math.floor(pos))
  const a = pts[i] ?? leftEnd
  const b = pts[i + 1] ?? a
  const k = pos - i
  return [mix(a[0], b[0], k), mix(a[1], b[1], k), mix(a[2], b[2], k)]
}

function drawSharedFrame(m: Mesh, G: Transform3, s: number, spec: LensSpec, rimMat: Vec4, segs: number): void {
  const rAt = (u: number): number => {
    const X = cos(u * tau)
    return spec.taper ? spec.rimR - 2 * smooth(-0.45, -0.7, X) : spec.rimR
  }
  m.tube((u) => G(lensLocal(s, cos(u * tau), sin(u * tau), spec)), rAt, rimMat, segs, 6)
  m.grid(segs, 2, (u, v) => {
    const a = u * tau
    const X = cos(a)
    const Y = sin(a)
    const rad = mix(0.93, 1.04, v)
    m.point(G(lensLocal(s, X * rad, Y * rad, spec, -2.5 * (1 - v))), [u, v], rimMat)
  }, s < 0)
  const start = lensLocal(s, 0.77, -sqrt(1 - 0.77 * 0.77), spec)
  m.tube((t) => G(sampleTemple(s, start, t)), (t) => mix(3, 2.2, smooth(0.7, 1, t)), rimMat, 20, 5)
}

function drawDocDetails(m: Mesh, G: Transform3, s: number, spec: LensSpec, segs: number): void {
  const yellow = dye('#d6a438', 23)
  m.tube((u) => G(lensLocal(s, 0.97 * cos(u * tau), 0.97 * sin(u * tau), spec, 3)), 2.2, spec.accent, segs, 5)
  for (const a of [-0.72, 0.72]) {
    m.oval(lensLocal(s, 1.03 * cos(a), 1.03 * sin(a), spec, 2), [2.5, 2.5, 2.2], spec.accent, G, 4)
  }
  m.oval(lensLocal(s, 1.08, -0.18, spec, 1), [5, 6, 4], yellow, G, 5)
  for (const a of [-0.5, -0.32, -0.14]) {
    const p0 = lensLocal(s, 0.94 * cos(a), 0.94 * sin(a), spec, 1.5)
    const p1 = lensLocal(s, 1.07 * cos(a), 1.07 * sin(a), spec, 1.5)
    m.tube((t) => G([mix(p0[0], p1[0], t), mix(p0[1], p1[1], t), mix(p0[2], p1[2], t)]), 1.15, spec.accent, 2, 4)
  }
}

function drawSpectreDetails(m: Mesh, G: Transform3, s: number, spec: LensSpec): void {
  const left = s < 0
  const scallop = dye(left ? '#ff82a6' : '#61e4e0', 18)
  const loop = (u: number): Vec3 => {
    const a = u * tau
    return G([s * (152 + 23 * cos(a)), 328 + 26 * sin(a), 186 - 10 * cos(a)])
  }
  m.tube(loop, 3.8, scallop, 24, 5)
  m.tube((t) => {
    const a = 3.5 * PI * t
    const k = 1 - 0.89 * t
    return G([s * (152 + 19 * k * cos(a)), 328 + 21 * k * sin(a), 188 - 10 * k * cos(a)])
  }, 2, left ? spec.housing : spec.accent, 28, 4)
  for (const a of [-0.65, -0.28]) {
    const target = lensLocal(s, cos(a), sin(a), spec)
    m.tube((t) => G([mix(s * 140, target[0], t), mix(328 + a * 20, target[1], t), mix(188, target[2], t)]), 1.8, scallop, 4, 4)
  }
  for (let i = 0; i < 7; i += 1) {
    const a0 = -1.6 + (i / 7) * 1.48
    const a1 = a0 + 0.17
    const col = i % 2 === 0 ? scallop : (left ? spec.housing : spec.accent)
    m.tube((t) => G(lensLocal(s, 1.07 * cos(mix(a0, a1, t)), 1.07 * sin(mix(a0, a1, t)), spec, 2.2)), 2.2, col, 3, 4)
  }
}

function drawFlightDetails(m: Mesh, G: Transform3, s: number, spec: LensSpec, segs: number): void {
  const strap = dye('#42291f', 16)
  const ivory = dye('#e6dcc8', 19)
  m.tube((u) => G(lensLocal(s, 0.98 * cos(u * tau), 0.98 * sin(u * tau), spec, 3.5)), 2, spec.accent, segs, 5)
  for (const a of [-0.48, 0.48]) {
    m.oval(lensLocal(s, 1.02 * cos(a), 1.02 * sin(a), spec, 3.5), [2.2, 2.2, 1.8], spec.accent, G, 4)
  }
  const start = lensLocal(s, 0.77, -sqrt(1 - 0.77 * 0.77), spec)
  m.grid(16, 2, (t, v) => {
    const p = sampleTemple(s, start, t)
    m.point(G([p[0], p[1] + (v * 2 - 1) * 3.5, p[2]]), [t * 4, v], strap)
  }, s > 0)
  m.tube((t) => {
    const p = sampleTemple(s, start, t)
    return G([p[0], p[1] - 3.6, p[2] + 0.6])
  }, 0.75, ivory, 16, 4)
}

function drawFlightBridgeStamp(m: Mesh, G: Transform3, brass: Vec4): void {
  cushion(m, G, [0, 327, 224], [7, 5, 1.8], brass, 0.35, 4)
  const dark = dye('#2b1c14', 1)
  const strokes: readonly (readonly [Vec3, Vec3])[] = [
    [[-3.2, 324, 226.2], [-3.2, 330, 226.2]],
    [[3.2, 324, 226.2], [3.2, 330, 226.2]],
    [[-3.2, 327, 226.2], [3.2, 327, 226.2]]
  ]
  for (const [a, b] of strokes) {
    m.tube((t) => G([mix(a[0], b[0], t), mix(a[1], b[1], t), a[2]]), 0.8, dark, 2, 4)
  }
}

function emitDualLens(m: Mesh, G: Transform3, spec: LensSpec, glass: boolean): void {
  const segs = effectiveSegs(m, 48, 16)
  if (glass) {
    for (const s of [-1, 1]) {
      const col = s < 0 ? spec.leftLens : spec.rightLens
      m.grid(Math.min(segs, 48), 8, (u, v) => {
        const a = u * tau
        const r = max(0.0001, v)
        const X = r * cos(a)
        const Y = r * sin(a)
        m.point(G(lensLocal(s, X, Y, spec)), [s * X, Y], col, [0, 0, 0, spec.opacity])
      }, s > 0)
    }
    return
  }
  const bridgeMat = spec === eyewearSpecs['wizard-spectrespecs'] ? dye('#ff82a6', 18) : spec.housing
  m.tube((t) => G(sampleBridge(spec, t)), 3.4, bridgeMat, 16, 5)
  for (const s of [-1, 1]) {
    const rimMat = spec === eyewearSpecs['wizard-spectrespecs'] && s > 0 ? spec.accent : spec.housing
    drawSharedFrame(m, G, s, spec, rimMat, segs)
    if (spec === eyewearSpecs['stray-doc-goggles']) drawDocDetails(m, G, s, spec, segs)
    else if (spec === eyewearSpecs['wizard-spectrespecs']) drawSpectreDetails(m, G, s, spec)
    else drawFlightDetails(m, G, s, spec, segs)
  }
  if (spec === eyewearSpecs['wizard-goggles']) drawFlightBridgeStamp(m, G, spec.accent)
}

function visorLocal(t: number, v: number): Vec3 {
  const t2 = t * t
  const t4 = t2 * t2
  return [
    t * (171 - 10 * v),
    302 + 12 * t4 + v * (117 - 32 * t4 - 25 * smooth(0.22, 0, abs(t))),
    237 - 49 * t2 + 4 * sin(PI * v) + 9 * v * v * v * v * smooth(0.58, 0.23, abs(t))
  ]
}

function drawStrayVisor(m: Mesh, G: Transform3, glass: boolean): void {
  if (glass) {
    const pane = dye('#5396a3', 5)
    m.grid(56, 12, (u, v) => {
      const t = 2 * u - 1
      m.point(G(visorLocal(t, v)), [t, 2 * v - 1], pane, [0, 0, 1, 0.15])
    })
    return
  }
  const gasket = dye('#25343b', 1)
  const pale = dye('#d6d8c9', 23)
  const light = dye('#4ddfef', 22)
  for (const v of [0, 1]) {
    m.tube((u) => G(visorLocal(2 * u - 1, v)), 4, gasket, 40, 5)
  }
  m.tube((u) => {
    const p = visorLocal(2 * u - 1, 0)
    return G([p[0], p[1] - 2.6, p[2] + 1.4])
  }, 1.25, pale, 40, 5)
  for (const s of [-1, 1]) {
    m.tube((v) => G(visorLocal(s, v)), 4, gasket, 12, 5)
    const joinPts: readonly Vec3[] = [
      [s * 171, 314, 188], [s * 177, 302, 190], ...templePts.slice(1).map(([x, y, z]): Vec3 => [s * x, y, z])
    ]
    m.tube((t) => {
      const pos = t * (joinPts.length - 1)
      const i = Math.min(joinPts.length - 2, Math.floor(pos))
      const a = joinPts[i] ?? [0, 0, 0]
      const b = joinPts[i + 1] ?? a
      const k = pos - i
      return G([mix(a[0], b[0], k), mix(a[1], b[1], k), mix(a[2], b[2], k)])
    }, 3, gasket, 20, 5)
    for (const v of [0.18, 0.32]) {
      m.oval(visorLocal(s * 0.96, v), [2, 2, 2], light, G, 4)
    }
  }
  const tileXf: Transform3 = ([x, y, z]) => G([-171 - z, 314 + y, 188 + x])
  cushion(m, tileXf, [0, 0, 1.5], [7, 7, 1.5], dye('#145385', 19), 0.32, 4)
  outsiderGlyph(m, tileXf, 5.2, dye('#80f4f3', 22), 3.4)
}

/** Dispatch refined Stray visor and the three new optical designs on both passes. */
export function drawNewEyewear(m: Mesh, q: AvatarPose, head: Transform3, glass: boolean): boolean {
  const G = opticalTransform(q, head)
  const id: AvatarGlasses = q.glasses
  if (id === 'stray-visor') {
    drawStrayVisor(m, G, glass)
    return true
  }
  if (id === 'stray-doc-goggles' || id === 'wizard-spectrespecs' || id === 'wizard-goggles') {
    emitDualLens(m, G, eyewearSpecs[id], glass)
    return true
  }
  return false
}
