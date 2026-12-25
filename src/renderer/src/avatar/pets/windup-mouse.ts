import { abs, add, bell, blend4, cos, cross, max, mix, norm, PI, rotate, scale, sin, smooth, sqrt, tau, type Mesh } from '../mesh'
import { palettes } from '../palettes'
import { dye } from '../tailoring'
import type { ItemContext, Vec3 } from '../types'
import { hover } from './kit'

/** A count that Mesh.grid's detail scaling turns back into `n` at every detail: a small hard-surface prop facets below
 * its modelled count, and the product details (0.50, 0.42, 0.35) would otherwise halve it. */
const steady = (m: Mesh, n: number): number => Math.floor(n / Math.min(1, Math.max(0.01, m.detail)))

/** A pressed-tin toy mouse: two stamped halves crimped along the spine, lithographed and lacquered, wound by a brass
 * key. It heads towards the cat, turned so its face shows. */
export function windupMouse(c: ItemContext): void {
  const { m } = c
  const { at, theta } = hover(c, 1.3, 3, rotate(0.45, 0.12, 0))
  const k = (n: number): number => steady(m, n)
  const [, brick, oat, , mouse] = palettes.A1
  // The shell: a (0 snout .. 1 rump) along x, phi round the axis (-PI/2 the spine, 0 the near flank); a flat belly at
  // y 8 and a snout lifted 3 off it. `lift` moves a point out from the shell.
  const radius = (a: number): number => 14 * a ** 0.85 * sqrt(1 - a) / 0.41
  const shell = (a: number, phi: number, lift = 0): Vec3 => {
    const r = radius(a) + lift
    const s = sin(phi)
    const y = s < 0 ? 1.1 * s : 0.5 * s ** 0.4
    return [mix(-27, 22, a), 8 - 0.5 * radius(a) - 3 * (1 - a) ** 3 + r * y, r * cos(phi)]
  }
  // The print: a darker saddle over a pale belly and a faded brick band behind the ears. Rust blooms round the key
  // collar, where rain sits, and creeps up from the flange at the rump.
  const saddle = dye('#6b6f75', 'enamel')
  const back = dye(mouse, 'enamel')
  const belly = dye(oat, 'enamel')
  const band = dye(brick, 'enamel')
  const rust = dye(palettes.A3[2], 'enamel')
  const top = shell(0.62, -PI / 2)
  const wet = shell(0.86, 0.3)
  // Rows 6 to 9 pair up at the band's two edges, so the print keeps a crisp edge between vertex rows.
  const stripe = [0.4, 0.42, 0.52, 0.54]
  m.grid(k(22), k(16), (u, row, _i, j) => {
    const v = stripe[j - 6] ?? row
    const phi = tau * u - PI / 2
    const p = shell(v, phi)
    let coat = blend4(blend4(saddle, back, smooth(-0.97, -0.75, sin(phi))), belly, smooth(-0.45, 0.5, sin(phi)))
    coat = blend4(coat, band, 0.9 * smooth(0.07, 0.05, abs(v - 0.47)))
    const near = (q: Vec3, r: number): number => bell(Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) / r)
    coat = blend4(coat, rust, 0.7 * max(near(top, 7), near(wet, 6)))
    m.point(at(p), [u, v], coat)
  }, true)
  // Bare tin where the halves are crimped: the spine seam and the rolled flange round the base.
  const tin = dye('#a7a39a', 'metal')
  m.tube((t) => at(shell(mix(0.05, 0.97, t), -PI / 2, 0.4)), 1.1, tin, k(16), k(4))
  m.tube((t) => at(t < 0.5 ? shell(mix(0.02, 0.98, 2 * t), 0, 0.3) : shell(mix(0.98, 0.02, 2 * t - 1), PI, 0.3)), 1.1, tin, k(30), k(4))
  // Round stamped ears, cupped forward and out, pink inside a rolled tin rim.
  const pink = dye('#d39a8c', 'enamel')
  for (const s of [-1, 1]) {
    const n = norm([-0.6, -0.25, s * 0.9])
    const e1 = norm(cross(n, [0, -1, 0]))
    const e2 = cross(e1, n)
    const o = add(shell(0.33, -PI / 2 + s * 0.7), [0, -5.5, 0])
    const ear = (rho: number, a: number, dz: number): Vec3 =>
      add(o, add(add(scale(e1, 6.4 * rho * cos(a)), scale(e2, 7 * rho * sin(a))), scale(n, 2.2 * rho * rho + dz)))
    m.grid(k(16), k(3), (u, v) => { m.point(at(ear(v, tau * u, 0)), [u, v], pink) })
    m.grid(k(16), k(3), (u, v) => { m.point(at(ear(v, tau * u, -0.7)), [u, v], back) })
    m.tube((t) => at(ear(1, tau * t, -0.35)), 1.2, tin, k(16), k(4))
    // Glossy bead eyes on the snout, the near one with a printed highlight; whiskers of fine wire. Tube radii are frame
    // units (2 per pixel of the 512 px frame), not scaled with the pet.
    const bead = shell(0.22, s > 0 ? -0.45 : PI + 0.45, 0.8)
    m.oval(bead, [2.4, 2.7, 2.2], dye('#15110f', 'enamel'), at, k(5))
    if (s > 0) m.oval(add(bead, [-1.4, -1.1, 1.55]), [0.8, 0.8, 0.65], dye('#ffefcf', 'enamel'), at, k(3))
    for (const w of [-1, 1]) {
      const root = shell(0.07, s > 0 ? 0.2 : PI - 0.2, 0.2)
      m.tube((t) => at(add(root, [-8 * t, w * 3.3 * t + 0.65 * t * t, s * 5.5 * t])), 0.95, dye('#2a2420', 'metal'), k(4), 3)
    }
  }
  m.oval(add(shell(0, 0), [-1, 0, 0]), [2.2, 2, 2.2], dye('#b06a60', 'enamel'), at, k(5))
  // A black rubber tail trails from the rump and curls up; it swishes with the bob, twice a loop.
  const swish = 3 * sin(2 * theta)
  m.tube((t) => at([21 + 26 * t, 6 + 2 * sin(PI * t) - 11 * t ** 3, 6 * sin(1.7 * PI * t) + swish * t * t]),
    (t) => 2.1 - 1.2 * t, dye('#2b2422', 'rubber'), k(20), k(6))
  // The brass butterfly key turns about its own shaft once a loop, seated in a collar on the back.
  const brass = dye('#dc9939', 'metal')
  const hub = add(top, [0, -7.8, 0])
  m.oval(add(top, [0, -0.3, 0]), [3.4, 1.1, 3.4], brass, at, k(6))
  m.tube((t) => at(add(top, [0, 2 - 9.8 * t, 0])), 1.9, brass, 3, k(6))
  m.oval(hub, [2.3, 2.3, 2.3], brass, at, k(5))
  for (const s of [-1, 1]) {
    m.tube((t) => {
      const h = s * (5.6 + 4.6 * cos(tau * t))
      return at(add(hub, [h * cos(theta), -3.8 * sin(tau * t), h * sin(theta)]))
    }, 1.85, brass, k(20), k(5))
  }
}
