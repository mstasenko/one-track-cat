import { blend4, cos, PI, sin, smooth, tau } from '../mesh'
import { dye } from '../tailoring'
import type { ItemContext } from '../types'
import { hover, plumage } from './kit'
import { bloom } from './wisp'

export function littleGhost(c: ItemContext): void {
  const { m } = c
  const { at, theta } = hover(c, 1.24, 7)
  const k = 0.5 + 0.5 * sin(2 * theta)
  const ice = blend4(dye('#89c9fa', 'glow'), dye('#ccfcff', 'glow'), k)
  const pearl = dye('#fbfbff', 'glow')
  const shadow = dye('#716cbd', 'glow')
  // A smooth hood above the eyes. From the shoulders down, the cloth drifts sideways and gathers in folds.
  m.grid(48, 18, (u, v) => {
    const a = tau * (u - 0.5)
    const hood = PI * Math.min(v, 0.5)
    const fall = Math.max(0, 2 * v - 1)
    const fold = cos(7 * a + 0.85 * sin(3 * theta - 2 * fall))
    const r = 21 * sin(hood) + fall ** 2 * (5 + 3 * fold)
    const x = r * sin(a) + fall ** 2 * (8 + 4 * sin(3 * theta))
    const y = -7 - 21 * cos(hood) + 31 * fall + fall ** 4 * (4.3 * fold - 6 * sin(a))
    const shade = 0.21 + 0.55 * smooth(0.3, 1, v) + 0.2 * sin(a)
    const hem = blend4(ice, shadow, 0.35 + 0.32 * fold)
    m.point(at([x, y, r * cos(a)]), [u, v], blend4(pearl, hem, shade))
  }, false, [48, 18])
  const ink = dye('#211d49', 'matte')
  for (const s of [-1, 1]) {
    plumage(m, at, [s * 8, -7, 19.3], [3.9, 6, 2], () => ink, 12, 6)
    m.oval([s * 8 - 1, -9, 21], [1.25, 1.5, 0.7], pearl, at, 5)
  }
  m.oval([0, 3, 21], [2.9, 3.6 + k, 1.3], ink, at, 14)
  bloom(m, at, [0, -3, -32], [38, 42, 30], dye('#8bd5ff', 'beam'), 12)
  c.light(at, [0, 0, 0], 34, ice, 0.45 + 0.25 * k)
}
