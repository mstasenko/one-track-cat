import { abs, add, bell, blend4, cos, max, mix, PI, rotate, sat, scale, sin, smooth, sqrt, tau } from '../mesh'
import { floatingFrame } from '../fit'
import { dye, polyFan } from '../tailoring'
import type { ItemContext, Transform3, Vec2, Vec3 } from '../types'

/** A hand-carved pumpkin with a candle inside: its face glows and flickers. It sits by the cat and rocks a little. */
export function jackOLantern(c: ItemContext): void {
  const { m } = c
  const { xf, theta } = floatingFrame(c.q, c.body)
  // No bob: it rocks about its base twice a loop, the face turned a little towards the cat.
  const rock = rotate(-0.08, 0.1, 0.05 * sin(2 * theta))
  const at: Transform3 = (p) => xf(add([0, 26, 0], rock(add(scale(p, 1.3), [0, -26, 0]))))
  // Nine squat lobes of uneven fullness, creased where the half-lobe cosine is zero, one centred on the face (angle
  // PI / 2), dimpled at the stem and the base. `out` lifts a point off the rind along its own ray (the face follows it).
  const lobe = (a: number): number => sqrt(abs(cos(4.5 * (a - PI / 2))))
  const skin = (a: number, v: number, out = 1): Vec3 => {
    const s = sin(PI * v)
    const r = 26 * out * (0.9 + 0.1 * lobe(a)) * (1 + 0.03 * sin(2 * a + 0.7)) * s ** 0.75
    return [r * cos(a), -20 * out * cos(PI * v) * (1 - 0.3 * (1 - s) ** 2), r * sin(a)]
  }
  // The candle flickers irregularly: unrelated whole harmonics of the loop, so it still closes every 10 s.
  const k = 0.62 + 0.18 * sin(7 * theta) + 0.12 * sin(17 * theta + 1.3) + 0.08 * sin(41 * theta + 0.4)
  // The rind: golden on the lobe crests, deep in the creases, dusky round the stem and towards the base; round the face
  // the thin wall glows a little with the candle.
  const crease = dye('#802909', 'wax')
  const rind = dye('#f17b20', 'wax')
  const glowing = dye('#ff9a40', 'wax')
  m.grid(72, 18, (u, v) => {
    const a = tau * (u - 0.25) // Seam at the back, a column on every crest and crease at product detail.
    const tone = lobe(a) ** 1.5 * (0.8 + 0.2 * sin(3 * a + 2)) * smooth(-0.1, 0.3, v) * (1 - 0.3 * smooth(0.7, 1, v))
    const bleed = 0.3 * k * bell((a - PI / 2) / 0.6) * bell((v - 0.55) / 0.2)
    m.point(at(skin(a, v)), [u * 16, v * 4], blend4(blend4(crease, rind, tone), glowing, bleed))
  }, false, [54, 18])
  const lip = dye('#5a2410', 'led')
  const wall = blend4(dye('#b84e13', 'led'), dye('#ff9b28', 'led'), k)
  const flesh = blend4(dye('#ffcf6a', 'led'), dye('#fff3c4', 'led'), k)
  // The candle's amber glow reaches the cat from inside the pumpkin (its body), flickering and warming with it.
  c.light(at, [0, 6, 0], 26, blend4(wall, flesh, 0.5), 2.5 * k)
  const face = (x: number, y: number, out: number): Vec3 => at(skin(PI / 2 - x / 26, 0.5 + y / (PI * 20), out))
  // Each carved opening is a band between a top and a bottom edge (face units, y down) set just proud of the rind: a
  // dark lip of cut rind outside it, broader on top, then the wall in shadow above and a bright shelf of flesh low down,
  // lit from the candle below, hottest near the flame. A column falls on every unit, so the corners and teeth stay sharp.
  const cut = (x0: number, x1: number, edge: (x: number) => Vec2): void => {
    m.grid(x1 - x0, 6, (u, v, _i, j) => {
      const x = mix(x0, x1, u)
      const [top, bottom] = edge(x)
      const t = sat(1.5 * v - 0.25)
      const y = mix(top, bottom, t) + (j === 0 ? -0.75 : j === 6 ? 0.4 : 0)
      const core = smooth(0, 0.6, t) * sat(4 - 4 * t)
      const lit = core * (0.8 + 0.2 * bell((x + 4) / 9) * smooth(-14, 10, y))
      m.point(face(x, y, 1.05), [u, v], j === 0 || j === 6 ? lip : blend4(wall, flesh, lit))
    }, false, [x1 - x0, 6])
  }
  // Cut by hand: the eyes differ in size and slant, the nose sits off centre, the grin is lopsided with uneven teeth.
  for (const [cx, w, apex, slant] of [[-10, 6, -13.5, -0.1], [11, 5, -12.5, 0.14]] as const) {
    cut(cx - w, cx + w, (x) => [mix(apex, -6 + slant * (x - cx), abs(x - cx) / w), -6 + slant * (x - cx)])
  }
  cut(-2, 4, (x) => [mix(-4, 0.3, abs(x - 1) / 3), 0.3])
  const tooth = (x: number, tip: number, depth: number): number => depth * max(0, 1 - abs(x - tip) / 3)
  cut(-17, 16, (x) => {
    const q = 1 - ((x + 0.5) / 16.5) ** 2
    const teeth = tooth(x, -8, 3.2) + tooth(x, 1, 2.6) + tooth(x, 8, 3)
    return [2 + 3 * q + teeth + 0.3 * sin(2 * x + 1) - 0.05 * x, 2.8 + 8.9 * q + 0.22 * sin(0.7 * x) - 0.05 * x]
  })
  // The flame shows through the wide gap left of the middle tooth; it stretches and leans as it flickers.
  const h = 3.1 + 1.45 * k
  const lean = 0.7 * sin(11 * theta)
  polyFan(m, ([x, y]) => face(x, y, 1.06), [[-4 + lean, 11.2 - h], [-2.6, 9.5], [-3.2, 10.7], [-4.6, 10.7], [-5.3, 9.5]], dye('#fff8e2', 'led'), 0, [-4, 9.6])
  // Light leaks through the lid's cut round the stem: amber inside, the cut rind dark outside.
  m.grid(54, 1, (u, v) => {
    const a = tau * (u - 0.25)
    const seam = 0.075 + 0.008 * sin(5 * a)
    m.point(at(skin(a, seam + 0.024 * (v - 0.5), 1.01)), [u, v], v ? lip : blend4(wall, flesh, 0.25 * k))
  }, false, [54, 1])
  // A weathered woody stem, ridged, flared at its root and cut flat, and a dried tendril curling off it that sways.
  const [stalk, dry] = [dye('#5e5a2e', 'wood'), dye('#9a8a5e', 'wood')]
  m.grid(20, 6, (u, t) => {
    const a = tau * u
    const r = (2.9 + 2.6 * (1 - t) ** 3) * (0.85 + 0.15 * abs(cos(3.5 * a)))
    m.point(at([3 * t * t + r * cos(a), -14 - 8.5 * t, -t + r * sin(a)]), [u * 8, t * 4], blend4(stalk, dry, t * (0.6 + 0.4 * abs(cos(3.5 * a)))))
  }, false, [14, 5])
  m.oval([3, -22.5, -1], [2.9, 0.8, 2.9], dye('#a09066', 'wood'), at, 6)
  const sway = 1.5 * sin(2 * theta + 0.5)
  m.tube((t) => {
    const a = tau * t
    const r = 7 - 5.4 * t
    return at([-9 + r * cos(a) - sway * t, -17.7 - 4.3 * t - r * sin(a), 0.5 + 2 * t])
  }, (t) => 1.85 - 0.6 * t, dye('#a18a43', 'matte'), 40, 3)
}
