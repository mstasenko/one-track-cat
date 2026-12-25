import { abs, add, cos, max, mix, PI, samplePath3, sin, smooth, sqrt, tau, type Mesh } from './mesh'
import { opticalTransform } from './fit'
import { materials } from './finishes'
import { dotRingGlyph } from './insignia'
import { cushion, dye, effectiveSegs } from './tailoring'
import type { ItemContext, ItemDraw, ItemDrawers, Transform3, Vec3, Vec4 } from './types'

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

const eyewearSpecs: Record<'alley-workshop-goggles' | 'wizard-novelty-specs' | 'wizard-goggles', LensSpec> = {
  'alley-workshop-goggles': {
    w: 60, h: 52, bx: 0, by: 0, rimR: 8, taper: false,
    housing: dye('#29252d', 'rubber'), accent: dye('#be8548', 'metal'),
    leftLens: dye('#a487d7', 5), rightLens: dye('#a487d7', 5), opacity: 0.12
  },
  'wizard-novelty-specs': {
    w: 65, h: 54, bx: 0, by: 0, rimR: 4, taper: false,
    housing: dye('#b71848', 23), accent: dye('#137d9b', 23),
    leftLens: dye('#eb7eaa', 5), rightLens: dye('#6fbaef', 5), opacity: 0.13
  },
  'wizard-goggles': {
    w: 64, h: 49, bx: 0.2, by: 0.21, rimR: 11, taper: true,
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

const bridgePts: readonly Vec3[] = [
  [-30, 338, 220], [-14, 330, 221], [0, 327, 221], [14, 330, 221], [30, 338, 220]
]

function sampleBridge(spec: LensSpec, t: number): Vec3 {
  const Y = -27 / spec.h
  const X = -sqrt(max(0, 1 - Y * Y))
  const leftEnd = lensLocal(-1, X, Y, spec)
  return samplePath3([leftEnd, ...bridgePts.slice(1, 4), lensLocal(1, X, Y, spec)], t, leftEnd)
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
  if (spec !== eyewearSpecs['wizard-novelty-specs']) return // A goggle strap takes the place of a wire temple.
  const start = lensLocal(s, 0.77, -sqrt(1 - 0.77 * 0.77), spec)
  const temple: readonly Vec3[] = [start, ...templePts.map(([x, y, z]): Vec3 => [s * x, y, z])]
  m.tube((t) => G(samplePath3(temple, t, start)), (t) => mix(3, 2.2, smooth(0.7, 1, t)), rimMat, 20, 5)
}

function drawWorkshopDetails(m: Mesh, G: Transform3, s: number, spec: LensSpec, segs: number): void {
  // The rubber cup flares back from the brass retaining ring.
  m.tube((u) => G(lensLocal(s, cos(u * tau), sin(u * tau), spec, 6)), 4.5, spec.accent, segs, 6)
  m.grid(segs, 3, (u, v) => {
    const r = mix(1.08, 1.22, v)
    m.point(G(lensLocal(s, r * cos(tau * u), r * sin(tau * u), spec, -26 * v)), [u * 24, v * 4], spec.housing)
  }, s > 0)
  m.oval(gogglesStrap(m, G, s, spec, dye('#83452c', 'leather'))(0), [6, 8, 6], spec.accent, G, 8)
}

/** Leather webbing from the side of a goggle cup back under the cheek fur, 22 units wide; returns its centre line. */
function gogglesStrap(m: Mesh, G: Transform3, s: number, spec: LensSpec, leather: Vec4): (u: number) => Vec3 {
  const [x, y, z] = lensLocal(s, 1.15, 0, spec, -13)
  const line = (u: number): Vec3 => [x + s * (24 * sin(PI * u) - 8 * u), y - 12 * u, z - 186 * u]
  m.grid(20, 2, (u, v) => {
    const [X, Y, Z] = line(u)
    m.point(G([X, Y + mix(-11, 11, v), Z]), [u * 24, v * 4], leather)
  }, s < 0)
  return line
}

function drawNoveltyDetails(m: Mesh, G: Transform3, s: number, spec: LensSpec): void {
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
  // Set the brass retaining ring into the inner shoulder of the rolled leather.
  m.tube((u) => {
    const x = cos(u * tau)
    const y = sin(u * tau)
    const [X, Y, Z] = lensLocal(s, x, y, spec)
    return G([X - s * 6 * x, Y - 6 * y, Z + 8])
  }, 3.6, spec.accent, segs, 5)
  for (const a of [-0.48, 0.48]) {
    m.oval(lensLocal(s, 1.08 * cos(a), 1.08 * sin(a), spec, 11), [4.4, 4.4, 3], spec.accent, G, 4)
  }
  // An ivory welt along the strap's upper edge.
  const line = gogglesStrap(m, G, s, spec, strap)
  m.tube((u) => G(add(line(u), [s * 0.6, -10, 0])), 1.5, ivory, 16, 4)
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
  const bridgeMat = spec === eyewearSpecs['wizard-novelty-specs'] ? dye('#ff82a6', 18) : spec.housing
  m.tube((t) => G(sampleBridge(spec, t)), 3.4, bridgeMat, 16, 5)
  for (const s of [-1, 1]) {
    const rimMat = spec === eyewearSpecs['wizard-novelty-specs'] && s > 0 ? spec.accent : spec.housing
    drawSharedFrame(m, G, s, spec, rimMat, segs)
    if (spec === eyewearSpecs['alley-workshop-goggles']) drawWorkshopDetails(m, G, s, spec, segs)
    else if (spec === eyewearSpecs['wizard-novelty-specs']) drawNoveltyDetails(m, G, s, spec)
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

function drawBandVisor(c: ItemContext): void {
  const { m, q, glass } = c
  const G = opticalTransform(q, c.head)
  if (glass) {
    const pane = dye('#5396a3', 5)
    m.grid(56, 12, (u, v) => {
      const t = 2 * u - 1
      m.point(G(visorLocal(t, v)), [t, 2 * v - 1], pane, [0, 0, 1, 0.15])
    })
    return
  }
  const gasket = dye('#25343b', 'rubber')
  const pulse = 0.5 + 0.5 * cos(tau * q.time * 0.2)
  const light: Vec4 = [0.3, mix(0.64, 0.87, pulse), mix(0.73, 0.94, pulse), materials.glow]
  for (const v of [0, 1]) {
    m.tube((u) => G(visorLocal(2 * u - 1, v)), 4, gasket, 40, 5)
  }
  m.tube((u) => {
    const p = visorLocal(2 * u - 1, 0)
    return G([p[0], p[1], p[2] + 3.8])
  }, 2.5, light, 40, 5)
  c.light(G, visorLocal(0, 0), 40, light, 0.38 + 0.16 * pulse)
  for (const s of [-1, 1]) {
    m.tube((v) => G(visorLocal(s, v)), 4, gasket, 12, 5)
    const joinPts: readonly Vec3[] = [
      [s * 171, 314, 188], [s * 177, 302, 190], [s * 179, 292, 154],
      [s * 177, 307, 92], [s * 159, 341, 28], [s * 146, 349, 10]
    ]
    m.tube((t) => G(samplePath3(joinPts, t, [0, 0, 0])), 3, gasket, 20, 5)
    for (const v of [0.18, 0.35]) {
      m.oval(visorLocal(s * 0.96, v), [4.5, 4.5, 4.5], light, G, 6)
    }
  }
  const tileXf: Transform3 = ([x, y, z]) => G([-171 - z, 314 + y, 188 + x])
  cushion(m, tileXf, [0, 0, 1.5], [7, 7, 1.5], dye('#145385', 19), 0.32, 4)
  dotRingGlyph(m, tileXf, 5.2, dye('#80f4f3', 22), 3.4)
}

const optical = (draw: (m: Mesh, G: Transform3, glass: boolean) => void): ItemDraw => ({
  glass: true,
  draw: (c) => { draw(c.m, opticalTransform(c.q, c.head), c.glass) }
})

const lensPair = (spec: LensSpec): ItemDraw => optical((m, G, glass) => { emitDualLens(m, G, spec, glass) })

export const eyewearItems = {
  'neon-band-visor': { glass: true, draw: drawBandVisor },
  'alley-workshop-goggles': lensPair(eyewearSpecs['alley-workshop-goggles']),
  'wizard-novelty-specs': lensPair(eyewearSpecs['wizard-novelty-specs']),
  'wizard-goggles': lensPair(eyewearSpecs['wizard-goggles'])
} satisfies ItemDrawers
