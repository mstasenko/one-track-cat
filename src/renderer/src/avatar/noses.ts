import { add, blend4, cos, PI, sin, sub, tau, type Mesh } from './mesh'
import { plumage } from './pets/kit'
import { bloom } from './pets/wisp'
import { palettes } from './palettes'
import { dye } from './tailoring'
import type { ItemContext, ItemDrawers, Transform3, Vec4 } from './types'

// Face pieces, worn in the glasses slot: a round nose over the cat's own and painted cheeks. Both
// sit on the face surface (mouth.ts: the nose leather spans x -30..30, y 426..466), so they follow every expression.

const [, red] = palettes.C1

function noseFrame(c: ItemContext, lift: number): Transform3 {
  const centre = c.surface(0, 444, lift)
  const origin = c.head([0, 0, 0])
  return (p) => add(centre, sub(c.head(p), origin))
}

/** A round ball of radius r turned and scaled with the head; a fixed grid keeps it round at any detail. */
function ball(m: Mesh, turn: Transform3, r: number, mat: Vec4): void {
  m.grid(20, 12, (u, v) => {
    const a = tau * u
    const t = PI * (v - 0.5)
    m.point(turn([r * sin(a) * cos(t), r * sin(t), r * cos(a) * cos(t)]), [u * 4, v * 2], mat)
  }, false, [20, 12])
}

/** The nose ball: it squeezes a little on a honk at 0 s and 5 s of the 10 s clock. */
function redNose(c: ItemContext): void {
  const squeeze = 1 - 0.06 * Math.max(0, cos(tau * c.q.time * 0.2)) ** 24
  // The leather's upper corners are 32 units from the centre, even at maximum squeeze.
  ball(c.m, noseFrame(c, 16), 35 * squeeze, dye(red, 'enamel'))
}

/** A round dab of face paint on the cheek at (x, y), following the face surface `lift` units out. */
function cheek(c: ItemContext, x: number, y: number, r: number, mat: Vec4, lift: number): void {
  c.m.grid(20, 3, (u, v) => {
    const a = tau * u
    c.m.point(c.surface(x + r * v * cos(a), y + r * v * sin(a), lift), [u * 8, v * 2], mat)
  }, true, [20, 3])
}

function noseCheeks(c: ItemContext): void {
  redNose(c)
  for (const s of [-1, 1]) cheek(c, s * 98, 424, 26, dye('#ee6a82', 'matte'), 9)
}

function reindeerNose(c: ItemContext): void {
  const at = noseFrame(c, 16)
  const k = 0.5 + 0.5 * cos(3 * tau * c.q.time / 10)
  const rim = dye('#9e0724', 'led')
  const cherry = blend4(dye('#ec1026', 'led'), dye('#ff5741', 'led'), k)
  // As wide and as low as the clown nose: a narrower or higher ball shows the leather's upper corners once the head turns.
  plumage(c.m, at, [0, 0, 0], [35, 35, 35], ([, y, z]) =>
    blend4(rim, cherry, Math.max(0, 0.94 * z - 0.28 * y)), 28, 16)
  c.m.oval([-10, -13, 30], [7, 4.5, 2], dye('#fff3dc', 'glow'), at, 10)
  bloom(c.m, at, [0, 0, -5], [54 + 6 * k, 49 + 6 * k, 42], dye('#ff3020', 'beam'))
  c.light(at, [0, 0, 0], 30, cherry, 0.4 + 0.3 * k)
}

export const noseItems = {
  'christmas-reindeer-nose': { draw: reindeerNose },
  'circus-red-nose': { draw: redNose },
  'circus-nose-cheeks': { draw: noseCheeks }
} satisfies ItemDrawers
