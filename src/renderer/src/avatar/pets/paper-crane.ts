import { add, blend4, cos, cross, norm, rotate, scale, sin, smooth, sub, tau } from '../mesh'
import { paint } from '../finishes'
import { palettes } from '../palettes'
import { dye, emitTri } from '../tailoring'
import type { ItemContext, Transform3, Vec2, Vec3, Vec4 } from '../types'
import { hover } from './kit'

// Paper Crane (Wizard School): an origami crane folded from a letter, at the companion anchor. theta turns once per
// 10 s, so every motion closes on the avatar clock.

const [, ink, parchment] = palettes.W7
/** Sheet coordinates of a rest point, so the letter's ruling stays put on the moving flaps. */
const sheetUv = ([x, y, z]: Vec3): Vec2 => [1.1 * y + 0.32 * z, 0.46 * x + 0.43 * z]

export function paperCrane(c: ItemContext): void {
  const { m } = c
  const { at, theta } = hover(c, 1.5, 5, rotate(0.55, 0.5, 0))
  const paper = paint('paper', parchment, { second: '#b09a76', kind: 'pin' })
  const light = dye('#f8ecce', 'paper')
  const shade = dye('#c4ad84', 'paper')
  const veil = dye('#f8ecce', 'glass')
  // Light comes through the single layer at free edges (e 1) and tips (v 1); each flap's root sits in the body's shadow.
  const thin = (e: number, v: number): Vec4 => blend4(blend4(paper.mat, shade, 0.5 * (1 - v) * (1 - e)), light, 0.65 * smooth(0.5, 1, Math.max(e, v)))
  const F: Vec3 = [-13, 0, 0]
  const B: Vec3 = [13, 0, 0]
  const A: Vec3 = [0, -3.5, 0]
  const K: Vec3 = [0, 6.5, 0]
  const L = scale(add(F, A), 0.5)
  const R = scale(add(B, A), 0.5)
  const crown: Vec3 = [-23, -25, 0]
  const chin: Vec3 = [-24.5, -21, 0]
  const tail: Vec3 = [27, -25, 0]
  // A flat facet with its exact face normal, so every crease it shares stays crisp.
  const fold = (a: Vec3, b: Vec3, p: Vec3, mat = paper.mat, flow?: Vec4): void =>
    emitTri(m, at(a), at(b), at(p), sheetUv(a), sheetUv(b), sheetUv(p), mat, undefined, flow)

  // Fold the head back along the shared crown–chin edge. Only the point takes ink.
  const bill: Vec3 = [-31.5, -18.5, 0]
  const dip = (p: Vec3): Vec3 => add(scale(p, 0.34), scale(bill, 0.66))
  fold(crown, chin, dip(chin), light)
  fold(crown, dip(chin), dip(crown), light)
  fold(dip(crown), dip(chin), bill, dye(ink, 'paper'))
  // Four lifts per loop. The wing tips lag behind the beat.
  const lift = 0.5 + 0.6 * sin(4 * theta)
  const flex = 0.18 * sin(4 * theta - 1)
  for (const s of [-1, 1]) {
    // Rotation about the hinge line F-B (the x axis): positive angles raise this side's wing.
    const hinge = (p: Vec3, phi: number): Vec3 => [p[0], p[1] * cos(phi) - s * p[2] * sin(phi), s * p[1] * sin(phi) + p[2] * cos(phi)]
    const M: Vec3 = [0, -0.8, s * 2.2]
    // One keel. The letter's double rule survives on the two lower panels.
    fold(F, M, K, paper.mat, paper.flow)
    fold(M, B, K, shade, paper.flow)
    fold(F, L, M, shade)
    fold(L, A, M, shade)
    fold(A, R, M, shade)
    fold(R, B, M, shade)

    // Both sides leave the same back edges and meet again along the high folds.
    const neckFold: Vec3 = [-13.5, -7, s * 0.85]
    fold(F, L, neckFold, shade)
    fold(L, crown, neckFold, light)
    fold(crown, chin, neckFold)
    fold(chin, F, neckFold)
    const tailFold: Vec3 = [14, -6, s * 0.85]
    fold(R, B, tailFold, shade)
    fold(B, tail, tailFold)
    fold(tail, R, tailFold, light)
    const tip: Vec3 = [5, -0.5, s * 38]
    // Each wing is two flat halves on its centre crease, from the fixed shoulder (M to F or B) to the tip, which swings on
    // the hinge; the bend grows towards the tip. A narrow strip along each free edge is one see-through layer of paper:
    // the glass mask's alpha ceiling falls with st.y, from about 0.56 inside to 0.27 at the edge.
    for (const root of [F, B]) {
      for (const lip of [false, true]) {
        const nx = lip ? 1 : 4
        m.grid(nx, 6, (u, v) => {
          const w = 0.998 * v
          const trim = 0.015 + 0.16 * smooth(0, 0.33, w)
          const e = lip ? 1 - trim * (1 - u) : u * (1 - trim)
          const base = add(scale(M, 1 - e), scale(root, e))
          const row = (end: Vec3): Vec3 => add(scale(base, 1 - w), scale(end, w))
          const p = at(row(hinge(tip, lift + flex * w * w)))
          if (lip) {
            m.point(p, [0, 0.7 - 0.18 * u], veil, [0, 0, 0, 0.56])
          } else {
            const tint = blend4(thin(u, w), root === F ? light : shade, 0.46 * (1 - 0.5 * w))
            m.point(p, sheetUv(row(tip)), tint)
          }
        }, false, [nx, 6])
      }
    }
    if (s === 1) {
      // A wine wax seal on the near flank: the letter this crane was folded from.
      const centre = add(scale(M, 0.6), scale(K, 0.4))
      const e1 = norm(sub(B, F))
      const n = norm(cross(e1, sub(K, M)))
      const e2 = cross(n, e1)
      const seal: Transform3 = (p) => at(add(centre, add(add(scale(e1, p[0]), scale(e2, p[1])), scale(n, p[2]))))
      const wax = dye('#8a2632', 'wax')
      m.oval([0, 0, 0.2], [2.2, 2.2, 0.7], wax, seal, 12)
      // The pressed rim of the stamp, a low ring on the disc.
      m.grid(16, 4, (u, v) => {
        const r = 1.4 + 0.3 * cos(tau * v)
        m.point(seal([r * cos(tau * u), r * sin(tau * u), 0.75 + 0.3 * sin(tau * v)]), [u, v], wax)
      }, false, [16, 4])
    }
  }
}
