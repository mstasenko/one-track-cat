import { bell, blend4, max, min, mix, PI, rotate, sin, smooth, tau, type Mesh } from '../mesh'
import { paint } from '../finishes'
import { palettes } from '../palettes'
import { cushion, dye, rounded } from '../tailoring'
import type { ItemContext, Vec3, Vec4 } from '../types'
import { glowOf, hover } from './kit'

/** A count that Mesh.grid's detail scaling turns back into `n` at every detail: a small hard-surface prop facets below
 * its modelled count, and the product details (0.50, 0.42, 0.35) would otherwise halve it. */
const steady = (m: Mesh, n: number): number => Math.floor(n / Math.min(1, Math.max(0.01, m.detail)))

/** A street vending machine shrunk to a pet: a red steel cabinet whose backlit window shows two shelves of cans, a lit
 * sign on top, a small screen with two blinking pixel eyes, a coin slot and a rubber-flapped pickup bin. */
export function vendingCube(c: ItemContext): void {
  const { m } = c
  const { at, theta } = hover(c, 1.4, 4, rotate(-0.4, 0, 0))
  const k = (n: number): number => steady(m, n)
  const [, ash, graphite, signal, amber] = palettes.N2
  const [, , , rose, cyan] = palettes.N5
  const [, , , mint] = palettes.N6
  // A flat panel on the front (z towards the viewer), x0..x1 by y0..y1.
  const panel = (x0: number, y0: number, x1: number, y1: number, z: number, mat: Vec4): void => {
    m.grid(1, 1, (u, v) => { m.point(at([mix(x0, x1, u), mix(y0, y1, v), z]), [u, v], mat) }, false, [1, 1])
  }
  // The cabinet: painted steel, grimy along its foot and rusting at the bottom corners.
  const red = dye('#a8312a', 'enamel')
  const grime = dye('#3a2420', 'enamel')
  const rust = dye(palettes.A3[2], 'enamel')
  m.grid(20, 10, (u, v) => {
    const [x, y] = rounded(u * tau, 0.16)
    const [s, z] = rounded((v - 0.5) * PI, 0.16)
    const p: Vec3 = [16 * s * x, 22 * s * y, 13 * z]
    const foot = smooth(13, 22, p[1])
    m.point(at(p), [u * 19, v * 8], blend4(blend4(red, rust, 0.7 * foot * smooth(9, 16, Math.abs(p[0]))), grime, 0.45 * foot))
  }, false, [20, 10])
  // The sign's tube stutters once a loop.
  const stutter = 1 - 0.6 * max(bell((theta - 1.3) / 0.05), bell((theta - 1.55) / 0.04))
  // The sign: two neon bars and three leaning strokes, the middle one peach, in a plum box.
  cushion(m, at, [0, -18, 13], [13, 2.6, 1], dye('#451e30', 'enamel'), 0.3, k(6))
  const neon = glowOf(rose, stutter)
  panel(-11.5, -19, -5, -17, 14.05, neon)
  panel(5, -19, 11.5, -17, 14.05, neon)
  for (const i of [-1, 0, 1]) {
    const ink = i === 0 ? glowOf('#ffbd86', stutter) : neon
    m.grid(1, 1, (u, v) => { m.point(at([2.8 * i + 1.65 * (u - 0.5) + 1.3 * (0.5 - v), -19.7 + 3.4 * v, 14.05]), [u, v], ink) }, false, [1, 1])
  }
  // The window: two shelves of cans, three to a shelf; the selected column's backlight is warm, the others stand by.
  const lit = Math.floor((theta / tau) * 3) % 3
  // Its light: the warm window with some of the sign's rose, from inside the cabinet, dipping with the sign's stutter.
  c.light(at, [-3, -6, 4], 26, blend4(neon, dye('#fff1d8', 'led'), 0.6), 1.3 + 0.4 * stutter)
  const cols = [-9.5, -3, 3.5]
  const lid = dye('#d8dde2', 'metal')
  const cans = [[signal, mint, amber], [cyan, rose, '#b6ff3a']]
  for (let i = 0; i < 3; i += 1) {
    const x = cols[i] ?? 0
    // Kept inside the bezel's inner edge (x -12.5 .. 6.5), so no light shows past it in the turned view.
    panel(max(-12.5, x - 3.25), -13.5, min(6.5, x + 3.25), 3, 13.3, dye(i === lit ? '#fff1d8' : '#9fb8c2', 'led'))
    for (let row = 0; row < 2; row += 1) {
      const top = row ? -3.6 : -11.8
      const body = dye(cans[row]?.[i] ?? amber, 'enamel')
      // Lid, shoulder, a pale label band, base; stations repeat at every ink edge, since a triangle between two finishes
      // would shade with the ones between their ids. Only the front half of each can shows through the glass.
      const label = blend4(body, dye('#f4f1e8', 'enamel'), 0.8)
      const ys = [0, 0.6, 0.6, 0.9, 2.7, 2.7, 3.7, 3.7, 5.6, 6.4]
      const rs = [1.8, 2.15, 2.15, 2.3, 2.3, 2.3, 2.3, 2.3, 2.3, 1.9]
      m.grid(8, 9, (u, _v, _i, j) => {
        const r = rs[j] ?? 2.3
        const ink = j < 2 ? lid : j === 5 || j === 6 ? label : body
        m.point(at([x - r * Math.cos(PI * u), top + (ys[j] ?? 0), 13.5 + r * sin(PI * u)]), [u, j], ink)
      }, false, [8, 9])
    }
    // Selection buttons under the columns light one after another, a third of the loop each.
    m.oval([x, 6, 13.4], [2.1, 1.3, 0.8], i === lit ? dye(i % 2 ? amber : signal, 'led') : dye(graphite, 'enamel'), at, k(5))
  }
  panel(-12.75, -5.4, 6.75, -4.7, 16, dye(graphite, 'enamel'))
  // Bezel and glass over the window; the pane keeps a soft tint and the studio windows' reflection.
  m.tube((t) => {
    const [x, y] = rounded(tau * t, 0.12)
    return at([-3 + 10.2 * x, -5.25 + 8.7 * y, 16.2])
  }, 1.5, dye(ash, 'enamel'), k(28), k(4))
  m.grid(2, 2, (u, v) => {
    m.point(at([mix(-12.8, 6.8, u), mix(-13.7, 3.2, v), 16.4]), [1.2 * u - 0.6, 1.2 * v - 0.6], dye('#cfe8f6', 'glass'), [0, 0, 0, 0.1])
  }, false, [2, 2])
  // The screen beside the window: two mint pixel eyes that blink twice a loop.
  const blink = 1 - 0.85 * max(bell((theta - 2.2) / 0.07), bell((theta - 4.9) / 0.07))
  cushion(m, at, [11, -9.5, 13], [2.9, 3.6, 0.7], dye('#0c1517', 'enamel'), 0.3, k(6))
  for (const s of [-1, 1]) m.oval([11 + 1.25 * s, -10, 13.8], [0.8, 1.3 * blink, 0.3], dye(mint, 'led'), at, k(4))
  // Coin slot (a rubber slit) in an amber-lit bezel, change cup below.
  m.oval([11, -1.5, 13.3], [1.6, 2.4, 0.5], dye(amber, 'led'), at, k(5))
  panel(10.3, -3.1, 11.7, 0.1, 13.85, dye('#211920', 'rubber'))
  m.oval([11, 4, 13.2], [1.9, 1.3, 0.5], dye('#14161a', 'enamel'), at, k(5))
  // The pickup bin: a dark mouth behind a hanging rubber flap with a worn bottom edge.
  cushion(m, at, [0, 13.5, 12.8], [12, 4.6, 0.8], dye(ash, 'enamel'), 0.25, k(6))
  panel(-10.5, 10, 10.5, 17, 13.7, dye('#0e0f12', 'enamel'))
  m.grid(1, 1, (u, v) => { m.point(at([mix(-10, 10, u), mix(10.2, 15, v), mix(14.6, 14, v)]), [u, v], dye('#414651', 'rubber')) }, false, [1, 1])
  panel(-10, 15, 10, 15.8, 14, dye('#74777a', 'rubber'))
  // Vent slits low on the near side, and a crooked notice sticker above them.
  for (let i = 0; i < 3; i += 1) {
    m.grid(1, 1, (u, v) => { m.point(at([16.2, 11 + 2.2 * i + 0.8 * v, mix(-6, 6, u)]), [u, v], dye('#16181c', 'enamel')) }, false, [1, 1])
  }
  const notice = paint('paper', '#e6dfcc', { second: '#3a3d44', kind: 'pin' })
  m.grid(1, 1, (u, v) => {
    const [y, z] = [mix(-3, 3, v), mix(-3.5, 3.5, u)]
    m.point(at([16.25, -4 + y + 0.18 * z, 2 + z - 0.18 * y]), [4 * y, 4 * z], notice.mat, notice.flow)
  }, false, [1, 1])
}
