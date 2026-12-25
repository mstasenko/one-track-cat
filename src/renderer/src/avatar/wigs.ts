import { add, cos, PI, sin, tau, type Mesh } from './mesh'
import { knitDome, low } from './caps'
import { hatItem } from './fit'
import { palettes } from './palettes'
import { dye } from './tailoring'
import type { ItemContext, ItemDrawers, Transform3, Vec3, Vec4 } from './types'

// Circus wigs and a bald cap. Hat coordinates as in caps.ts (y down, front at +z, cuff line near y 256). Curly hair is
// built from curly balls (puff) with staggered lumps (a product of two cosines puts a lump on every other cell), drawn
// at a fixed grid so the lumps stay round at product detail instead of aliasing away.

const [, red, , yellow, blue] = palettes.C1
const [, , green, orange, purple] = palettes.C2
/** Top to bottom, the order of the rainbow wig's curl colours. */
const rainbow = [red, orange, yellow, green, blue, purple] as const

/** Lump height at (around, along) for k lumps round and n lumps along; 0 in the valleys, 1 on a lump. */
const lump = (a: number, v: number, k: number, n: number): number => 0.5 + 0.5 * cos(k * a) * cos(PI * n * v)

/** A curly ball round `at` with radii r, `k` lumps round its side axis and `n` along it; ink(u, v) per vertex. */
export function puff(m: Mesh, xf: Transform3, at: Vec3, r: Vec3, side: number, ink: (u: number, v: number) => Vec4, cols = 24, rows = 14): void {
  m.grid(cols, rows, (u, v) => {
    // The grid seam (u = 0) runs round the back: at the front its shading broke into a hard light and dark line. The
    // lumps (cos 6a) do not move, and ink keeps its own u, with u = 0 at the front as before.
    const a = tau * u + PI
    const t = PI * v
    const k = 0.84 + 0.3 * lump(a, v, 6, 5)
    const x = side * r[0] * cos(t) * k
    m.point(xf(add(at, [x, r[1] * sin(t) * sin(a) * k, r[2] * sin(t) * cos(a) * k])), [u * 24, v * 14], ink((u + 0.5) % 1, v))
  }, side < 0, [cols, rows])
}

/**
 * Rainbow wig curls as [x, y, z, radius, colour], resting on the fur (its outline is near y 150 on top and z 136 at the
 * brow, as for the knit domes): a fringe pair over the brow, the crown, a pair below the ears, the back and the nape.
 * The colours run by height, red on the crown to purple on the lowest curls, so all six read from the front (front to
 * back, only red, orange and yellow showed). The ears stand free between the curls, and no curl reaches past x 194, inside the
 * head's own outline: one wide fleece shell hid the ears, read as a crochet beret 1.35 head widths across and tipped
 * like a lid.
 */
const curls: readonly (readonly [number, number, number, number, number])[] = [
  [-42, 238, 128, 46, 3], [42, 238, 128, 46, 3], [-120, 270, 88, 44, 4], [120, 270, 88, 44, 4], [0, 180, 76, 54, 1],
  [-60, 200, 70, 40, 2], [60, 200, 70, 40, 2],
  [0, 150, -12, 56, 0], [-146, 318, 10, 48, 5], [146, 318, 10, 48, 5], [-112, 238, -96, 52, 3], [112, 238, -96, 52, 3],
  [0, 198, -112, 54, 2], [0, 276, -158, 50, 4]
]

function rainbowWig({ m, q }: ItemContext, hat: Transform3): void {
  curls.forEach(([x, y, z, r, ink], i) => {
    // Each curl breathes on its own phase, 3 cycles per 10 s.
    const k = r * (1 + 0.02 * sin(tau * q.time * 0.3 + 1.3 * i))
    const fleece = dye(rainbow[ink] ?? red, 'fleece')
    puff(m, hat, [x, y, z], [k, k, k], x < 0 ? -1 : 1, () => fleece, 16, 10)
  })
}

function baldCap({ m }: ItemContext, hat: Transform3): void {
  // A smooth latex cap to the cuff line, two orange tufts over the ears and one springy hair on top.
  knitDome(m, hat, 150, dye('#f3e4d8', 'rubber'), undefined, low)
  for (const s of [-1, 1]) puff(m, hat, [s * 156, 268, -10], [66, 80, 88], s, () => dye(orange, 'fleece'))
  const spring = (t: number): Vec3 => [10 * sin(tau * 3 * t), 163 - 81 * t, 40 + 10 * cos(tau * 3 * t)]
  m.tube((t) => hat(spring(t)), 2.8, dye(orange, 'fleece'), 44, 6)
}

function puffWig({ m }: ItemContext, hat: Transform3): void {
  // Two-tone puffs below the free ears and a topknot between them: blue and yellow halves.
  const two = (u: number): Vec4 => dye(u < 0.5 ? blue : yellow, 'fleece')
  for (const s of [-1, 1]) puff(m, hat, [s * 158, 320, -14], [64, 74, 80], s, (u) => two(s < 0 ? u : 1 - u))
  puff(m, hat, [0, 216, 30], [36, 32, 36], 1, (u) => two(u), 16, 10)
}

export const wigItems = {
  'circus-rainbow-wig': hatItem(rainbowWig),
  'circus-bald-cap': hatItem(baldCap),
  'circus-puff-wig': hatItem(puffWig)
} satisfies ItemDrawers
