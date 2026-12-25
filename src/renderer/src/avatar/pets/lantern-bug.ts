import { add, blend4, cos, cross, max, mix, norm, PI, rotate, scale, sin, smooth, sqrt, sub, tau } from '../mesh'
import { materials, paint, softGlow } from '../finishes'
import { palettes } from '../palettes'
import { dye, effectiveSegs, polyFan } from '../tailoring'
import type { ItemContext, Transform3, Vec2, Vec3, Vec4 } from '../types'
import { glowOf, hover } from './kit'

/** A firefly built from scrap: enamel wing cases lifted in flight over beating membrane wings, a lit seam, one lens
 * under its head shield, and a caged glass lantern for a belly; it bobs and the lantern breathes, twice a loop. Local x
 * runs from the head (towards the cat) to the tail, y down, z towards the camera. */
export function lanternBug(c: ItemContext): void {
  const { m } = c
  const { at, theta } = hover(c, 1.3, 5, rotate(-0.35, 0.1, 0))
  const [, night, violet, amber, lilac] = palettes.N4
  const k = 0.5 + 0.5 * sin(2 * theta)
  const graphite = dye('#2a2d36', 'brushed')
  m.oval([2, -4, 0], [30, 13, 22], dye(night, 'enamel'), at, effectiveSegs(m, 8, 5))
  // Wing cases: an ellipsoid shell (x -27..35) halved at the suture, each half turned up about it in flight, more
  // towards the tip; pale margins as on a firefly, fine flecks of chipped paint.
  const enamel = paint('enamel', violet, { second: '#9aa0a8', kind: 'speckle' })
  const margin = dye('#c9bde2', 'enamel')
  const radius = (x: number): number => sqrt(max(0, 1 - ((x - 4) / 31) ** 2))
  for (const s of [-1, 1]) {
    m.grid(10, 18, (u, v) => {
      const x = mix(-24, 35, v)
      const r = radius(x)
      const a = 1.75 * u
      const lift = 0.35 * v
      const dy = 20 * r * (1 - cos(a))
      const dz = 30 * r * sin(a)
      const p: Vec3 = [x, -6 - 20 * r + dy * cos(lift) - dz * sin(lift), s * (dz * cos(lift) + dy * sin(lift))]
      m.point(at(p), [u * 44, v * 64], blend4(enamel.mat, margin, smooth(0.7, 0.9, u)), enamel.flow)
    }, false, [10, 18])
  }
  m.tube((t) => at([mix(-24, 35, t), -6.6 - 20 * radius(mix(-24, 35, t)), 0]), 1.4, glowOf(lilac, 0.7 + 0.3 * k), 20, 4)
  // Head shield with its dark spot over a graphite head.
  m.oval([-28, -12, 0], [12, 9, 18], dye('#e09a5c', 'enamel'), at, effectiveSegs(m, 10, 7))
  m.oval([-29, -20.2, 0], [5, 1.4, 5], dye(night, 'enamel'), at, 6)
  m.oval([-37, -2, 0], [9, 9, 11], dye('#262833', 'enamel'), at, effectiveSegs(m, 8, 6))
  // One camera lens on the near cheek, looking at the cat: brushed ring, dark glass, an amber pupil and a glint that
  // brighten with the lantern.
  const d = norm([-0.35, 0.1, 0.93])
  const e1 = norm([d[2], 0, -d[0]])
  const e2 = cross(d, e1)
  const o: Vec3 = [-40.4, -1.1, 10.4]
  const eye: Transform3 = ([x, y, z]) => at(add(o, add(add(scale(e1, x), scale(e2, y)), scale(d, z))))
  m.tube((t) => eye([6.5 * cos(tau * t), 6.5 * sin(tau * t), 1]), 1.8, dye('#8a8f96', 'brushed'), 24, 6)
  m.oval([0, 0, 0.5], [6, 6, 3], dye('#0c1020', 'enamel'), eye, 8)
  m.oval([0, 0, 3.2], [2.8, 2.8, 0.8], glowOf(amber, 0.3 + 0.7 * k), eye, 8)
  m.oval([-2.4, -2.4, 3.4], [1.3, 1.3, 0.5], glowOf('#fff6e0', 0.6 + 0.4 * k), eye, 4)
  // The belly is the lantern: four glass segments, hotter towards the tip, in a dark wire cage.
  const belly = (v: number): number => 13 * sin(PI * mix(0.1, 1, v)) ** 0.7 * (1 - 0.08 * sin(PI * 5 * v) ** 2)
  m.grid(16, 12, (u, v) => {
    const r = belly(v)
    const warm = smooth(0.25, 0.95, v)
    const glass: Vec4 = [1, mix(0.42, 0.84, warm) * mix(0.6, 1, k), mix(0.08, 0.36, warm) * mix(0.6, 1, k), materials.glow]
    m.point(at([mix(-8, 38, v), 6 + 0.85 * r * cos(tau * u), r * sin(tau * u)]), [u, v], glass)
  }, false, [16, 12])
  for (const v of [0.2, 0.4, 0.6, 0.8]) {
    const r = belly(v) + 0.5
    m.tube((t) => at([mix(-8, 38, v), 6 + 0.85 * r * cos(tau * t), r * sin(tau * t)]), 1.2, graphite, 20, 3)
  }
  // The lantern casts its warm light on the cat as it breathes, from the belly; the radius holds the whole bug, so it
  // does not light itself. A soft halo swells with it.
  c.light(at, [4, 8, 0], 48, glowOf(amber, 1), 0.7 + 0.6 * k)
  m.oval([18, 9, 0], [24 + 3 * k, 18 + 3 * k, 20], dye(amber, 'beam'), at, 10, softGlow)
  for (const s of [-1, 1]) {
    // Wire antennae trail the bob; their amber tips blink a quarter loop ahead of the lantern.
    const antenna = (t: number): Vec3 => [-41 - 22 * t, -8 - 14 * t + 6 * t * t - 2.5 * t * t * cos(2 * theta), s * (4 + 9 * t)]
    m.tube((t) => at(antenna(t)), 1.65, graphite, 8, 3)
    m.oval(antenna(1), [2.2, 2.2, 2.2], glowOf(amber, 0.35 + 0.65 * (0.5 + 0.5 * cos(2 * theta))), at, 4)
    // Membrane hind wings beat four times a second from under the lifted cases, swept back. The leading vein fades
    // edge-on with the membrane, so a wing seen side-on leaves no stick behind.
    const beat = 0.6 + 0.7 * sin(40 * theta)
    const span: Vec3 = [0.42, -0.9 * sin(beat), s * 0.9 * cos(beat)]
    const vane: Transform3 = ([a, b]) => at(add([-14 + 0.4 * a, -10, s * 14], add(scale(span, a), [-b, 0, 0])))
    const outline: Vec2[] = []
    for (let i = 0; i <= 8; i += 1) outline.push([40 * i / 8, 9 * sin(PI * i / 8)])
    for (let i = 8; i >= 0; i -= 1) outline.push([40 * i / 8, -5 * sin(PI * i / 8) ** 0.6])
    polyFan(m, vane, outline, dye('#d8d4f4', 'beam'), 0, [20, 0], softGlow)
    m.tube((t) => vane([40 * t, 8 * sin(PI * t), 0]), 0.9, dye('#3a3450', 'beam'), 6, 3, () => softGlow)
    // Six jointed legs hang from the thorax and trail the bob, brass at the knees.
    for (const [x, kx, fx] of [[-20, -6, -10], [-12, -2, -3], [-4, 4, 8]] as const) {
      const lag = -2 * cos(2 * theta - 0.05 * x)
      const hip: Vec3 = [x, 4, s * 7]
      const knee: Vec3 = [x + kx, 14 + 0.4 * lag, s * 15]
      const foot: Vec3 = [x + fx, 26 + lag, s * 17]
      m.tube((t) => at(add(hip, scale(sub(knee, hip), t))), 1.7, graphite, 2, 4)
      m.tube((t) => at(add(knee, scale(sub(foot, knee), t))), 1.65, graphite, 2, 4)
      m.oval(knee, [1.9, 1.9, 1.9], dye('#dc9939', 'metal'), at, 3)
      m.oval(foot, [1.5, 1.5, 1.5], graphite, at, 3)
    }
  }
}
