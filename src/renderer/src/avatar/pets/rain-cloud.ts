import { add, min, mix, scale, sin, sub, tau } from '../mesh'
import { dye } from '../tailoring'
import type { ItemContext, Vec3 } from '../types'
import { flash } from './firefly-trio'
import { glowOf, hover } from './kit'

// The puffs, pale blue-grey at the sunlit crown and dark at the flat, rain-heavy underside, set back behind the low billow:
// [x, y, z, radius x, radius y, grey, how much of a flash lights it].
const puffs = [
  [2, -9, 0, 17, 15, '#bbc7dc', 0.62], [-9, -13, 0, 10, 9, '#d2dce9', 0.24], [-19, 0, 0, 12, 10, '#94a6c3', 0.16],
  [19, -1, 0, 13, 11, '#abbad2', 0.38], [5, 5, 3, 13, 8, '#8296b5', 1], [0, 7, -6, 27, 6, '#6b7b98', 0.65]
] as const
// The bolt's zigzag, from its root inside the underside down.
const boltRoot: Vec3 = [4, 6, 2]
const boltPath: readonly Vec3[] = [boltRoot, [-3, 20, 4], [4, 27, 4], [-1, 40, 5]]

/** A small storm cloud: soft puffs over a flat, dark underside, rain, and lightning that flickers inside it and forks
 * out below. */
export function rainCloud(c: ItemContext): void {
  const { m } = c
  const { at, theta } = hover(c, 1.3, 4)
  // Lightning flickers twice and then once a loop, lighting the puffs nearest the strike most.
  const bolt = flash(10 * theta / tau, 10, [2.2, 2.5, 7.2], 0.05)
  for (const [i, [x, y, z, rx, ry, grey, near]] of puffs.entries()) {
    const k = bolt * near
    // The flash brightens each puff's own velvet (the shader's tone() rolls off above 0.8), so it keeps its shading. Each
    // puff breathes a little, out of step with the others; a half turn about its own y axis puts the oval's seam, whose
    // two edges shade differently, at the back.
    const [red, green, blue, finish] = dye(grey, 'velvet')
    const r = 1 + 0.04 * sin(2 * theta + 2 * i)
    m.oval([0, 0, 0], [r * rx, r * ry, r * min(rx, 14)],
      [red + 0.58 * k, green + 0.7 * k, blue + 0.9 * k, finish],
      ([u, v, w]) => at([x - u, y + v, z - w]), rx > 14 ? 24 : 18)
  }
  // Each strike casts a brief cool flash from the underside. Between strikes (the flash's long tail) it casts nothing,
  // so the shader skips the light.
  c.light(at, [0, 6, 0], 30, glowOf('#dfe9ff', 1), bolt > 0.01 ? 2.5 * bolt : 0)
  // Between flashes the bolt shrinks to a tenth about its root, hidden in the underside. Its three segments land the
  // tube's rings on the corners at every detail.
  const reach = bolt > 0.2 ? 1 : 0.1
  m.tube((u) => {
    const s = 3 * u, i = min(Math.floor(s), 2), a = boltPath[i] ?? boltRoot, b = boltPath[i + 1] ?? boltRoot
    return at(add(boltRoot, scale(add(sub(a, boltRoot), scale(sub(b, a), s - i)), reach)))
  }, (u) => mix(3.1, 0.35, u * u), glowOf('#ffe98a', 1), 3, 6)
  // Five drops fall from the underside, three times a loop each and a fifth of a fall apart; each shrinks away at the
  // end of its fall.
  for (const [i, x] of [-18, -9, 6, 12, 18].entries()) {
    const k = (theta * 3 / tau + (2 * i % 5) / 5) % 1
    const r = min(1, 6 * (1 - k))
    m.oval([x, 14 + 42 * k, 0], [2.1 * r, 3.6 * r, 2.1 * r], dye('#a4e2ff', 'prism'), at, 8)
  }
}
