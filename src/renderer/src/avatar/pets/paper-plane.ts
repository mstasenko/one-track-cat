import { abs, add, cos, mix, rotate, scale, sin } from '../mesh'
import { paint } from '../finishes'
import { floatingFrame } from '../fit'
import { palettes } from '../palettes'
import { polyFan } from '../tailoring'
import type { ItemContext, Transform3, Vec2, Vec3, Vec4 } from '../types'

interface Look { mat: Vec4; flow: Vec4 }

/** A dart folded from a torn newspaper page, on a lazy figure-of-eight; its nose points at the cat. theta turns once
 * per 10 s; local x points away from the cat, y down, z to the camera. */
export function paperPlane(c: ItemContext): void {
  const { m, q, body } = c
  const { xf, theta } = floatingFrame(q, body)
  // Pitched so the top of the wings faces the camera a little: the dart reads as an arrowhead, not a side-on wedge. At
  // 1.3 its banked wing tip stays inside the frame when a loop flyby carries it to the right bound (fit.test.ts).
  const bank = rotate(0.25 * sin(theta), 0.45, 0.35 * sin(2 * theta))
  const plane: Transform3 = (p) => xf(add([14 * cos(theta), 6 * sin(2 * theta), 18 * sin(theta)], bank(scale(p, 1.3))))
  const [, sheet, ink, red] = palettes.A6
  const faded = '#a39a8a'
  const print = paint('paper', sheet, { second: faded, kind: 'pin' })
  // A flat facet given in (x along the dart, w across it). The page's faded text lines (pin pairs every 8 / k units)
  // run along the dart, straight over the folds.
  const facet = (map: (x: number, w: number) => Vec3, pts: readonly Vec2[], look: Look, k = 3.3): void => {
    polyFan(m, ([a, b]) => plane(map(b / k, a / k)), pts.map(([x, w]): Vec2 => [k * w, k * x]), look.mat, 0, undefined, look.flow)
  }
  const nose = -58
  const tail = 36
  const tip = 42
  const fold = 36
  const hinge = 29
  const lead = (w: number): number => mix(nose, tail, w / tip)
  const span = (x: number): number => tip * (x - nose) / (tail - nose)
  // The trailing edge is the torn bottom of the page: a few small jags.
  const torn = (w: number): Vec2 => [tail - 0.7 * abs(sin(1.9 * w)) * sin(0.37 * w + 1) ** 2, w]
  const edge = (w0: number, w1: number): Vec2[] => [0, 0.25, 0.5, 0.75, 1].map((k) => torn(mix(w0, w1, k)))
  // The wings flex a little in the turns.
  const dihedral = 0.22 + 0.04 * sin(2 * theta)
  // The keel halves part from the pinched nose to 1.3 apart at the tail, where the wings leave their top edges.
  const root = (x: number): number => 1.3 * (x - nose) / (tail - nose)
  const depth = (x: number): number => 15 * (x - nose) / (33 - nose)
  for (const s of [-1, 1]) {
    // Each wing runs out from the keel's top edge in a shallow V; its outer strip folds up into a winglet, and an
    // elevator tab cut into the trailing edge is bent up and flicks a little as the dart loops.
    const wing = (x: number, w: number): Vec3 => [x, -dihedral * w, s * (root(x) + w)]
    const winglet = (x: number, w: number): Vec3 => add(wing(x, fold), [0, -0.93 * (w - fold), 0.36 * s * (w - fold)])
    const flick = 0.35 + 0.1 * sin(4 * theta + s)
    const tab = (x: number, w: number): Vec3 => add(wing(hinge, w), [(x - hinge) * cos(flick), -(x - hinge) * sin(flick), 0])
    facet(wing, [[nose, 0], [hinge, 0], [hinge, fold], [lead(fold), fold]], print)
    facet(wing, [[hinge, 0], ...edge(0, 10), [hinge, 10]], print)
    facet(tab, [[hinge, 10], ...edge(10, 22), [hinge, 22]], paint('paper', '#b8b5aa', { second: '#918b80', kind: 'pin' }))
    facet(wing, [[hinge, 22], ...edge(22, fold), [hinge, fold]], print)
    facet(winglet, [[lead(fold), fold], ...edge(fold, tip).slice(0, -1), [tail, tip]], print)
    // The keel half hangs from the wing root to the centre fold (its lower edge, y = depth(x), on z = 0), in the shade
    // side of the sheet. The page's red banner (the A6 red, printed into newsprint) runs straight across both wings and
    // down the keel; the halftone photo sits on the far wing, whose broad face turns to the camera.
    const keel = (x: number, y: number): Vec3 => [x, y, s * (root(x) - root(33) * y / 15)]
    const shade = paint('paper', '#c9bea7', { second: faded, kind: 'pin' })
    facet(keel, [[nose, 0], [13, 0], [13, depth(13)]], shade)
    facet(keel, [[13, 0], [20, 0], [20, depth(20)], [13, depth(13)]], paint('paper', '#a44236'))
    facet(keel, [[20, 0], [tail, 0], [33, 15], [20, depth(20)]], shade)
    const printed = (x: number, w: number): Vec3 => add(wing(x, w), [0, -0.3, -0.07 * s])
    facet(printed, [[13, 0], [20, 0], [20, span(20)], [13, span(13)]], paint('paper', '#c2564a', { second: red, kind: 'pin' }))
    if (s < 0) facet(printed, [[-18, 7], [2, 7], [2, 16], [-18, 16]], paint('paper', '#bdb4a3', { second: ink, kind: 'dots' }), 3.6)
  }
}
