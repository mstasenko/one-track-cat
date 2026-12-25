import { add, blend4, cos, PI, rotate, sin, smooth, tau, type Mesh } from '../mesh'
import { softGlow } from '../finishes'
import { palettes } from '../palettes'
import { dye, emitTri } from '../tailoring'
import type { ItemContext, Transform3, Vec3, Vec4 } from '../types'
import { glowOf, hover } from './kit'

function quad(m: Mesh, a: Vec3, b: Vec3, c: Vec3, d: Vec3, mat: Vec4): void {
  emitTri(m, a, b, c, [0, 0], [1, 0], [1, 1], mat)
  emitTri(m, a, c, d, [0, 0], [1, 1], [0, 1], mat)
}

/** A point whose components x, y, z go to axes a, a + 1 and a + 2. */
const onAxis = (a: number, x: number, y: number, z: number): Vec3 => {
  const p: Vec3 = [0, 0, 0]
  p[a] = x
  p[(a + 1) % 3] = y
  p[(a + 2) % 3] = z
  return p
}

/** A machined cube of half-size h with flat faces, chamfers of width c, and an LED panel set into every face. */
function ledCube(m: Mesh, xf: Transform3, h: number, c: number, housing: Vec4, steel: Vec4, led: Vec4): void {
  const k = h - c
  const P = (a: number, x: number, y: number, z: number): Vec3 => xf(onAxis(a, x, y, z))
  for (let a = 0; a < 3; a += 1) {
    for (const s of [-1, 1]) {
      quad(m, P(a, s * h, -k, -k), P(a, s * h, k, -k), P(a, s * h, k, k), P(a, s * h, -k, k), housing)
      // One panel a hair proud of the face inside a dark frame (a 2 x 2 pixel grid read as a puzzle cube), brightest
      // in its middle third and dimmer towards its corners.
      const [d, e] = [s * (h + 0.08), k - 1.6]
      m.grid(3, 3, (u, v) => {
        const [x, y] = [2 * u - 1, 2 * v - 1]
        const g = 1.3 - 0.27 * (x * x + y * y)
        m.point(P(a, d, e * x, e * y), [u, v], [g * led[0], g * led[1], g * led[2], led[3]])
      })
      // The chamfer between this face and the next axis's: bare steel where the paint wore off.
      for (const t of [-1, 1]) quad(m, P(a, s * h, t * k, -k), P(a, s * h, t * k, k), P(a, s * k, t * h, k), P(a, s * k, t * h, -k), steel)
    }
  }
  for (const x of [-1, 1]) {
    for (const y of [-1, 1]) {
      for (const z of [-1, 1]) emitTri(m, xf([x * h, y * k, z * k]), xf([x * k, y * h, z * k]), xf([x * k, y * k, z * h]), [0, 0], [1, 0], [0, 1], steel)
    }
  }
}

export function cubeSwarm(c: ItemContext): void {
  const { m } = c
  const { at, theta } = hover(c, 1.2, 3)
  const [, night, , lime, teal] = palettes.N3
  const orbit = (a: number): Vec3 => [30 * cos(a), 8 * sin(3 * a), 30 * sin(a)]
  // Six cubes on one orbit pass a packet of light round the ring, one hop per sixth of the loop: it rests in a cube, which
  // lights up, then flies along the orbit to the next, which lights as it lands while the last one keeps an afterglow.
  const step = theta / tau * 6
  const lit = Math.floor(step) % 6
  const f = step - Math.floor(step)
  const fly = smooth(0.6, 1, f)
  // Dark housings with worn steel edges; resting panels glow a cool teal well above the housing, dimmer on the far side
  // of the ring so its two ranks part.
  const housing = dye(night, 'enamel')
  const steel = dye('#728689', 'brushed')
  const [near, far] = [dye('#058697', 'led'), dye('#075360', 'led')]
  for (let i = 0; i < 6; i += 1) {
    const a = theta + i * tau / 6
    // The half-turn tumble goes about the cube's own axis (pitch, then yaw): at the loop's wrap it turns the cube onto
    // itself, so it closes without a jump in pose or spin.
    const [yaw, pitch] = [rotate(a, 0, 0), rotate(0, a * 0.5, 0)]
    const d = (lit - i + 6) % 6
    const k = d === 0 ? 1 - 0.7 * fly : d === 1 ? 0.3 - 0.15 * smooth(0, 0.3, f) : d === 5 ? 0.15 + 0.85 * smooth(0.85, 1, f) : 0.15
    // Sizes differ a little, as in a swarm, and a cube swells as it lights.
    const h = 7 * (1 + 0.1 * sin(2.4 * i)) * (1 + 0.16 * (k - 0.15))
    const idle = blend4(far, near, 0.5 + 0.5 * sin(a))
    ledCube(m, (v) => at(add(orbit(a), yaw(pitch(v)))), h, 0.16 * h, housing, steel, blend4(idle, dye(lime, 'led'), k))
  }
  // The packet: a hot spark with a tail that stretches as it flies, inside a soft halo; at rest both sit in the lit cube.
  // Its lime light goes with it (radius 28: about the ring's) and lights the far cubes and the cat as it flies round.
  const a = theta + (lit + fly) * tau / 6
  c.light(at, orbit(a), 28, glowOf(lime, 1), 1.8)
  const tail = 0.45 * sin(PI * fly)
  m.oval(orbit(a), [2.8, 2.8, 2.8], glowOf(lime, 1), at, 5)
  m.tube((t) => at(orbit(a - tail * t)), (t) => 2 * (1 - t) + 0.2, glowOf(teal, 1), 6, 4)
  m.oval(orbit(a), [15, 15, 15], dye(lime, 'beam'), at, 16, softGlow)
}
