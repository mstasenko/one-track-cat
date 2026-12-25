import { add, cos, max, mix, PI, sin, tau } from './mesh'
import { frames, type Frames } from './lenses'
import { palettes } from './palettes'
import { dye, rounded } from './tailoring'
import type { ItemContext, ItemDrawers, Vec2, Vec3, Vec4 } from './types'

// More eyewear by outline (see lenses.ts): each item is one Frames row, plus an extra for its odd part.

const circle = (a: number): Vec2 => [cos(a), sin(a)]
const octagon = (a: number): Vec2 => {
  const k = ((a % (PI / 4)) + PI / 4) % (PI / 4)
  const r = cos(PI / 8) / cos(k - PI / 8)
  return [r * cos(a), r * sin(a)]
}
// Aviator teardrop: fuller at the outer bottom (x outward, y down).
const teardrop = (a: number): Vec2 => [cos(a) + 0.16 * max(0, sin(a)) * cos(a) ** 2, sin(a) * (0.82 + 0.2 * sin(a))]

const teardropLenses: Frames = {
  shape: teardrop, size: [58, 46], rim: dye(palettes.A3[4], 'metal'), rimR: 2.2, tint: palettes.A3[2], alpha: 0.22,
  bridge: PI + 0.25, sag: 2,
  // The second, straight bar over the nose.
  extra: ({ m }, G, lens) => {
    const [x, y, z] = lens(1, 1, 1.5 * PI - 0.62)
    m.tube((u) => G([mix(-x, x, u), y, z + 2 * sin(PI * u)]), 1.8, dye(palettes.A3[4], 'metal'), 10)
    // Two tapered scuffs follow the outer cheek of the left lens.
    const scuff = dye(palettes.A4[3], 'enamel')
    for (const a of [0.24, 0.52]) {
      m.tube((t) => G(lens(-1, mix(0.9, 0.56, t), a + 0.22 * t, 0.8)), (t) => mix(2.1, 0.4, t), scuff, 4, 4)
    }
  }
}

const bottleBrass = dye(palettes.A5[4], 'metal')
const bottleSpecs: Frames = {
  shape: circle, size: [44, 44], rim: bottleBrass, rimR: 3.8, tint: '#527d59', alpha: 0.28, sag: 8,
  extra: ({ m }, G, lens) => {
    for (const s of [-1, 1]) {
      m.tube((u) => G(lens(s, 0.91, tau * u, 1.5)), 6.5, dye('#497f5f', 'prism'), 48, 6)
      m.tube((u) => G(lens(s, 0.62, tau * u, 3)), 2.8, dye('#8fb996', 'prism'), 40, 5)
      // Two brass clips clasp the bottle glass at the temple and bridge.
      for (const a of [-0.35, PI]) {
        m.tube((t) => G(lens(s, 0.94, a + mix(-0.18, 0.18, t), 2)), (t) => 4 + 4 * sin(PI * t), bottleBrass, 8, 6)
      }
    }
  }
}

const splitLenses: Frames = {
  shape: (a) => rounded(a, 0.2), size: [58, 38], rim: dye(palettes.N5[2], 'metal'), rimR: 2.4, tint: palettes.N5[2], alpha: 0.3,
  // Keep the small reticle high in the outer corner so the pupil stays clear.
  extra: ({ m }, G, lens) => {
    for (const s of [-1, 1]) m.tube((u) => G(lens(s, 1.02, mix(0.15, PI - 0.15, u), 4)), 2.8, dye(s < 0 ? palettes.N5[3] : palettes.N5[4], 'glow'), 20, 6)
    const glow = dye(palettes.N5[4], 'glow')
    const [x, y, z] = lens(1, 0.68, -PI / 6, 4)
    m.tube((u) => G([x + mix(-8, 8, u), y, z]), 2, glow, 2, 5)
    m.tube((u) => G([x, y + mix(-8, 8, u), z]), 2, glow, 2, 5)
  }
}

function traceFrames(c: ItemContext): void {
  const { q } = c
  // Circuit traces along each top rim; a bead runs along them, one pass per 2.5 s.
  frames(c, {
    shape: (a) => rounded(a, 0.25), size: [60, 40], rim: dye(palettes.N6[2], 'prism'), rimR: 2.6, tint: palettes.N6[1], alpha: 0.26,
    extra: ({ m }, G, lens) => {
      for (const s of [-1, 1]) {
        const arc = (u: number): number => mix(PI * 1.1, PI * 1.9, u)
        for (const a of [arc(0), arc(1)]) {
          m.tube((t) => G(lens(s, mix(1, 1.14, t), a, t)), 2.5, dye(palettes.N6[2], 'brushed'), 2, 6)
        }
        m.tube((u) => G(lens(s, 1.14, arc(u), 1)), 2.5, dye('#238c84', 'enamel'), 20, 6)
        const k = (q.time * 0.4 + (s + 1) / 4) % 1
        m.oval(G(lens(s, 1.14, arc(k), 2)), [5, 5, 5], dye(palettes.N6[4], 'glow'), (p) => p, 6)
      }
    }
  })
}

const sootSquares: Frames = {
  shape: (a) => rounded(a, 0.14), size: [52, 46], rim: dye('#4a4c50', 'brushed'), rimR: 3, tint: '#2c2e33', alpha: 0.34,
  extra: ({ m }, G, lens) => {
    const soot = dye('#27232b', 'enamel')
    for (const s of [-1, 1]) {
      m.tube((u) => G(lens(s, 1, PI * mix(1.08, 1.92, u), 1.5)), (u) => 3 + 3 * sin(PI * u), soot, 24, 6)
    }
  }
}

function quillSpecs(c: ItemContext): void {
  const [, , bone, moss, pewter] = palettes.W8
  frames(c, {
    shape: octagon, size: [50, 42], rim: dye(pewter, 'metal'), rimR: 2.2, tint: bone, alpha: 0.12,
    // A small feather vane rides along each temple.
    extra: ({ m }, G, lens) => {
      for (const s of [-1, 1]) {
        const [x, y, z] = lens(s, 1, -0.35)
        const quill = (t: number, w: number): Vec3 => G([x + s * (40 * t + 0.6 * w), y - 30 * t + 0.8 * w, z - 110 * t])
        const plume = dye(s < 0 ? bone : moss, 'feather')
        m.grid(16, 2, (u, v) => m.point(quill(0.2 + 0.8 * u, mix(-12, 8, v) * sin(PI * u)), [u, v], plume))
        m.tube((t) => quill(t, 0), (t) => 2 - 1.4 * t, dye(bone, 'feather'), 16, 5)
      }
    }
  })
}

const filterDiscs: Frames = {
  shape: octagon, size: [50, 46], rim: dye(palettes.W2[4], 'metal'), rimR: 2.4, tint: palettes.W2[2], alpha: 0.1,
  // On a flat of the octagon, the bridge still meets the rim when export skips the corner.
  bridge: PI + 0.25,
  // Three tinted discs swung aside on a hinged arm.
  extra: ({ m }, G, lens) => {
    const hinge = lens(1, 1, -0.2)
    const inks = [palettes.W2[1], palettes.W2[3], palettes.W2[2]]
    m.tube((u) => G(add(hinge, [26 * u, -40 * u, 2])), 1.6, dye(palettes.W2[4], 'metal'), 6)
    inks.forEach((ink, i) => {
      const at = add(hinge, [16 + 12 * i, -46 - 16 * i, 4 + 2 * i])
      m.oval(at, [17, 17, 1.4], dye(ink, 'prism'), G, 10)
      m.tube((u) => G(add(at, [17 * cos(tau * u), 17 * sin(tau * u), 0])), 1.3, dye(palettes.W2[4], 'metal'), 20, 4)
    })
  }
}

/** A cord or chain from the lens edge down to the collar, lagging the head roll. */
function hangingCord(c: ItemContext, from: (s: number) => Vec3, s: number, links: boolean, mat: Vec4): void {
  const { m, q } = c
  const o = from(s)
  const sway = 6 * sin(tau * q.time * 0.2) - 1.4 * q.roll
  const path = (t: number): Vec3 => [o[0] + s * 46 * t + sway * t * t, o[1] + 150 * t - 30 * t * t, o[2] - 40 * t + 30 * sin(PI * t)]
  if (!links) {
    m.grid(2, 24, (u, t) => m.point(add(path(t), [7 * (u - 0.5), 0, 0]), [u, 16 * t], mat))
    m.oval(path(1), [4.5, 5, 2], dye(palettes.W7[4], 'brushed'), undefined, 6)
    return
  }
  m.tube(path, 1.65, mat, 32, 5)
  m.oval(o, [5, 6, 5], mat, undefined, 8)
  for (let i = 1; i <= 16; i += 1) m.oval(path(i / 16), [3.5, 3.5, 3.5], mat, undefined, 7)
}

function chainMonocle(c: ItemContext): void {
  const metal = dye(palettes.A5[4], 'metal')
  frames(c, {
    shape: circle, size: [44, 44], rim: metal, rimR: 3.4, tint: palettes.A5[3], alpha: 0.1, sides: [1], temples: false,
    extra: (cc, G, lens) => { hangingCord(cc, (s) => G(lens(s, 1, 0.4)), 1, true, metal) }
  })
}

const tickMonocle: Frames = {
  shape: circle, size: [46, 46], rim: dye(palettes.W5[4], 'metal'), rimR: 3, tint: palettes.W5[3], alpha: 0.1, sides: [-1], temples: false,
  // Set the quarter marks a little proud of the other eight graduations.
  extra: ({ m }, G, lens) => {
    const tick = dye(palettes.W5[3], 'metal')
    for (let i = 0; i < 12; i += 1) {
      const quarter = i % 3 === 0
      m.tube((u) => G(lens(-1, mix(1, quarter ? 1.31 : 1.2, u), i * tau / 12, 1)), quarter ? 2.6 : 1.4, tick, 2, 5)
    }
    m.tube((u) => G(lens(-1, 1, 0.3 * (u - 0.5), 0)), 4.2, dye(palettes.W5[4], 'brushed'), 4, 6)
  }
}

function ribbonPinceNez(c: ItemContext): void {
  frames(c, {
    shape: (a) => [cos(a), 0.82 * sin(a)], size: [44, 36], rim: dye(palettes.W7[4], 'metal'), rimR: 1.2, tint: palettes.W7[2],
    alpha: 0.08, temples: false, sag: -9,
    extra: (cc, G, lens) => { hangingCord(cc, (s) => G(lens(s, 1, 0)), 1, false, dye(palettes.W7[3], 'silk')) }
  })
}

export const spectacleItems = {
  'alley-teardrop-lenses': { glass: true, draw: (c) => { frames(c, teardropLenses) } },
  'alley-bottle-specs': { glass: true, draw: (c) => { frames(c, bottleSpecs) } },
  'alley-chain-monocle': { glass: true, draw: chainMonocle },
  'neon-split-lenses': { glass: true, draw: (c) => { frames(c, splitLenses) } },
  'neon-trace-frames': { glass: true, draw: traceFrames },
  'school-soot-squares': { glass: true, draw: (c) => { frames(c, sootSquares) } },
  'school-quill-specs': { glass: true, draw: quillSpecs },
  'school-filter-discs': { glass: true, draw: (c) => { frames(c, filterDiscs) } },
  'school-tick-monocle': { glass: true, draw: (c) => { frames(c, tickMonocle) } },
  'school-ribbon-pince-nez': { glass: true, draw: ribbonPinceNez }
} satisfies ItemDrawers
