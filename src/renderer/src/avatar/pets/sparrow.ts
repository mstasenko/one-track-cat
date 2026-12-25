import { abs, blend4, cos, mix, PI, profile, rotate, sin, smooth, tau } from '../mesh'
import { dye } from '../tailoring'
import type { ItemContext, Vec3, Vec4 } from '../types'
import { feather, hover, tract, type Inks } from './kit'

// Head and body as one skin from the bill base to the tail base, so the crown runs into the back and the throat
// into the breast without a seam: x, centre y, half height above and below the centre, half width above and below.
const sections = [
  [-30.5, -12.5, 1.5, 1.5, 1.5, 1.5],
  [-29, -13, 5.5, 5.5, 4.5, 5],
  [-26.5, -13.5, 9.5, 9.5, 8, 8.5],
  [-23, -13.5, 10.8, 13, 9.5, 10.5],
  [-18, -11.5, 11.5, 18, 10.5, 13],
  [-10, -5.5, 12.5, 18.5, 12, 15],
  [0, -2, 13.5, 16.5, 13.5, 14.5],
  [10, -2.5, 11.5, 12.5, 11, 11.5],
  [17, -4.5, 7, 6, 7, 6],
  [22, -5, 2, 2, 3, 2]
] as const

/** A point of the skin at x and angle f (0 on the back, PI / 2 on the near flank, PI under the belly), h above it. */
function skin(x: number, f: number, h = 0): Vec3 {
  const [cy = 0, rt = 0, rb = 0, wt = 0, wb = 0] = profile(sections, x)
  const k = (1 - cos(f)) / 2
  return [x, cy - (mix(rt, rb, k) + h) * cos(f), (mix(wt, wb, k) + h) * sin(f)]
}

const plume = (hex: string): Vec4 => dye(hex, 'velvet')
const ink = plume('#262120')
const chestnut = plume('#7d4a2d')
const dark = plume('#352920')
const crown = plume('#7b7c7c')
const cheek = plume('#d9d4c8')
const mantle = plume('#8d6646')
const buff = plume('#b08a60')
const breast = plume('#bab7ae')
const belly = plume('#d8d2c5')
const rump = plume('#7f7466')

/** Plumage of a male house sparrow by place on the skin, as feather inks [core, tip, margins]: grey crown, chestnut
 * band from behind the eye round the nape, pale cheek, black lores and bib, streaked brown mantle, grey-brown rump,
 * grey underparts. */
function inks(x: number, f: number): Inks {
  const c = cos(f)
  const head = smooth(-8, -14, x)
  const under = smooth(0.2, -0.5, c)
  const back = blend4(blend4(mantle, rump, smooth(6, 14, x)), blend4(breast, belly, smooth(-0.55, -0.95, c) * smooth(-12, 0, x)), under)
  // The band rises round the nape behind the crown; below it the pale cheek runs down the side of the neck.
  const band = smooth(-24, -21, x) * smooth(0.05, 0.2, c) * smooth(0.12, -0.05, c - 0.6 - 0.35 * smooth(-16, -10, x))
  const pale = smooth(0.25, 0.05, c) * smooth(-0.45, -0.3, c) * smooth(-27, -24, x) * smooth(-13, -17, x)
  const face = blend4(blend4(crown, cheek, pale), chestnut, band)
  const lores = smooth(-21.5, -23.5, x) * smooth(0.2, 0.1, abs(c - 0.32))
  const bib = smooth(-0.15, -0.3, c + 0.2 * smooth(-21, -15, x)) * smooth(-13, -16, x + 1.2 * sin(9 * f))
  const fringe = blend4(blend4(back, face, head), ink, Math.max(lores, bib))
  // Mantle feathers are black down the shaft with buff and brown fringes: the streaks. Elsewhere a slightly darker
  // core shows each feather, least on the plain belly.
  const streak = (1 - head) * (1 - under) * smooth(9, 5, x)
  return [blend4(fringe, ink, Math.max(0.8 * streak, 0.16 - 0.1 * under)), blend4(fringe, buff, 0.35 * streak), fringe]
}

// A scruffy city house sparrow in dusty natural browns, one skin under overlapping contour feathers; layered wings
// with one clean pale bar; a fanned, notched tail.
export function sparrow(c: ItemContext): void {
  const { m } = c
  const { at, theta } = hover(c, 1.3, 4, rotate(0.2, 0.1, 0))
  // The skin, its seam under the far flank; fixed counts keep the outline and the pattern at every detail.
  m.grid(22, 20, (u, v) => {
    const x = mix(-30, 22, v)
    const f = 1.5 * PI - tau * u
    m.point(at(skin(x, f)), [1 + u, 0.7 * v], inks(x, f)[2] ?? ink)
  }, false, [22, 20])
  // Contour feathers in rows, each over the roots of the next and pointing to the tail; their tips lift unevenly,
  // a little ruffled. f0..f1 is the band of angles a row covers on the near side.
  const shingles = (x0: number, x1: number, rows: number, f0: number, f1: number, per: number, len: number): void => {
    for (let k = 0; k < rows; k += 1) {
      const x = mix(x0, x1, k / (rows - 1))
      const half = 0.75 * (f1 - f0) / per
      for (let j = 0; j < per; j += 1) {
        const f = f0 + (j + 0.25 + 0.5 * (k % 2)) * (f1 - f0) / per
        const ruffle = 0.6 + 0.9 * sin(5.3 * j + 2.9 * k + x) ** 2
        feather(m, (w, t) => at(skin(x + len * t, f + half * w, 0.25 + 0.02 * j + ruffle * t * t)), inks(x + len / 2, f))
      }
    }
  }
  // Crown and forehead; cheek and chin; nape, neck sides and throat over the joint of head and body; mantle; breast
  // and belly.
  shingles(-27, -16, 3, 0.05, 1.05, 4, 5.5)
  shingles(-26, -16, 4, 1.25, 2.75, 6, 4.6)
  shingles(-17, -6, 4, 0.05, 2.95, 7, 7)
  shingles(-5, 9, 4, 0.05, 1.0, 4, 7.5)
  shingles(-8, 10, 4, 1.85, 3.05, 4, 7.5)
  // A crown feather that will not lie flat.
  feather(m, (w, t) => at(skin(-20 + 6 * t, 0.3 + 0.12 * w, 0.4 + 3 * t * t)), inks(-17, 0.3))
  // The eye, with a catch-light; it blinks once a loop.
  const blink = 1 - 0.85 * smooth(0.985, 1, cos(theta - 1.3))
  const eye = skin(-23, 1.15, 0.4)
  m.oval(eye, [2, 2 * blink, 1.4], dye('#1a1412', 'enamel'), at, 5)
  m.oval([eye[0] - 0.4, eye[1] - 0.8 * blink, eye[2] + 1.2], [0.6, 0.6 * blink, 0.4], dye('#ffffff', 'enamel'), at, 3)
  // A stout, dull conical bill: a grid through `at`, since tube radii are output units and would not grow with the
  // roaming sprite.
  m.grid(6, 2, (u, v) => {
    const r = 4 * (1 - v) + 0.1
    m.point(at([-29 - 6.4 * v, -12.6 + v * v + r * cos(tau * u), r * sin(tau * u)]), [u, v], dye('#3d3530', 'rubber'))
  }, false, [6, 2])
  // The wings beat in short bursts, four per loop: each lifts 6 units and swings out a radian about its lower edge, and
  // its primaries fan out as it opens.
  const beat = 0.5 + 0.5 * sin(8 * theta)
  const ca = cos(0.47 - beat)
  const sa = sin(0.47 - beat)
  for (const s of [-1, 1]) {
    // Folded, the wing hugs the upper flank, curved to the body, y from its lower edge (0) up to its top (-14); h lifts
    // off its outer side, so the coverts lie over the flight feathers, and the shoulder tucks under the breast feathers.
    const wingAt = (x: number, y: number, h: number): Vec3 => {
      const k = h - (y + 7) ** 2 / 30 - 0.6 * Math.max(0, 3 - x)
      return at([x - 4, 1.5 + y * ca - k * sa - beat * 6, s * (16.4 + y * sa + k * ca)])
    }
    // A folded wing in its tracts, each row over the one below: primaries reaching over the tail base (the outer one
    // lowest, fanning as the wing opens), secondaries, black-centred tertials with broad buff edges; then rows along
    // the wing, pointing back and down: greater coverts, black median coverts whose pale tips make one clean bar (a
    // strip), and chestnut lesser coverts at the shoulder.
    tract(m, wingAt, 5, (k) => [mix(11, 9, k), mix(-1, -4, k), mix(22, 18, k), mix(-0.06, 0.03, k) * (1 + 1.5 * beat), 2, 0.12 * k],
      [dark, plume('#8c6e52')], 3)
    tract(m, wingAt, 4, (k) => [mix(4, 7, k), mix(-2, -5, k), 12, -0.1, 2.4, 0.2], [dark, plume('#9b7a56')])
    tract(m, wingAt, 3, (k) => [mix(9, 11, k), mix(-6, -9.5, k), mix(16, 9, k), -0.18, 2.55, 0.4], [ink, plume('#b89268')], 3)
    tract(m, wingAt, 6, (k) => [mix(0, 9, k), -9.5, 5.5, -0.75, 1.9, 0.55], [dark, plume('#a7825a')])
    tract(m, wingAt, 6, (k) => [mix(-1, 8, k), -11.8, 3.3, -0.8, 1.7, 0.7], [ink, ink])
    // The bar narrows to its ends, as the white tips there are shorter.
    m.grid(4, 1, (u, v) => {
      m.point(wingAt(mix(0.5, 11, u), -9.4 + 1.85 * v * (0.5 + 0.5 * sin(PI * u)) - 0.55 * u, 1.25), [2 + v, 0.5 * u], plume('#f3ecdb'))
    }, false, [4, 1])
    tract(m, wingAt, 5, (k) => [mix(-1, 6, k), mix(-11, -13.6, k), 4.5, -0.87, 2, 0.95], [chestnut, plume('#9a6440')])
  }
  // Six tail feathers, fanned and rolled so their upper side faces the viewer, cocked a little up; the outer ones are
  // longer (a notched tip). The tail flicks up as the wings beat.
  const cock = 0.12 + 0.08 * beat
  tract(m, (x, y, h) => at([17 + x, -5 - cock * x + 0.55 * y - h, y]), 6,
    (k) => [0, mix(-4, 4, k), 21 + 3 * (2 * k - 1) ** 2, mix(0.26, -0.26, k), 3.2, 0], [plume('#3a2d23'), plume('#75604a')], 3)
}
