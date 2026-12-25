import { blend4, cos, mix, PI, sin } from '../mesh'
import { dye, polyFan } from '../tailoring'
import type { ItemContext, Vec2, Vec3 } from '../types'
import { unitOf } from './balloon'
import { hover, plumage } from './kit'

/** Each web stretches from the wrist to a scallop between two fingers. The long tips follow the wrist on the downstroke. */
export function bat(c: ItemContext): void {
  const { m } = c
  const { at, theta } = hover(c, 1.15, 6)
  const unit = unitOf(at)
  const beat = 20 * theta
  const dark = dye('#2c193c', 'matte')
  const russet = dye('#ee9549', 'matte')
  const web = dye('#8b548b', 'velvet')
  const rib = dye('#4e275e', 'velvet')
  const nose = dye('#251a2a', 'enamel')
  for (const s of [-1, 1]) {
    const fold = (x: number, y: number, z: number): Vec3 => {
      const a = 0.69 * sin(beat - x / 55)
      return at([s * x * cos(a), y + x * sin(a), z + x * 0.15 * cos(beat)])
    }
    const wrist = (t: number): Vec3 => fold(8 + 22 * t, -4 - 14 * t, 5 * sin(PI * t))
    m.tube(wrist, 2.1 * unit, dark, 16, 6)
    const tips = [[45, 10], [29, 16], [10, 13], [8, -4]] as const
    let left: readonly [number, number] = [57, -7]
    m.tube((t) => fold(30 + 27 * t, -18 + 11 * t, 5 * sin(PI * t)), (t) => unit * (1.8 - t), dark, 12, 5)
    for (const right of tips) {
      const point = (u: number, v: number): Vec3 => {
        const x = mix(left[0], right[0], u)
        const y = mix(left[1], right[1], u) - 6 * sin(PI * u)
        return fold(mix(30, x, v), mix(-18, y, v), 5 * sin(PI * v) - 4 * sin(PI * u) * v)
      }
      m.grid(8, 5, (u, v) => {
        m.point(point(u, v), [u, v], blend4(rib, web, sin(PI * u) * v))
      }, s > 0, [8, 5])
      m.tube((v) => point(1, v), (v) => unit * (1.5 - v), dark, 12, 5)
      left = right
    }

    const ear: Vec2[] = [[6 * s, -16], [17 * s, -29], [16 * s, -14], [12 * s, -7]]
    polyFan(m, at, ear, dark)
    polyFan(m, at, [[9 * s, -16], [15 * s, -24], [14 * s, -11]], russet, 1)
    m.oval([s * 5, 16, 0], [3, 4, 3], dark, at, 6)
  }
  plumage(m, at, [0, 5, 0], [12, 14, 10], ([, y]) => blend4(russet, dark, 0.3 + 0.3 * y), 16, 10)
  plumage(m, at, [0, -7, 5], [15, 13, 12], ([, y]) => blend4(dark, russet, Math.max(0, 0.76 * y + 0.24)), 20, 12)
  for (const s of [-1, 1]) {
    m.oval([s * 6.6, -8, 15], [3.4, 4, 2], nose, at, 12)
    m.oval([s * 6.6 - 0.8, -9, 17], [1.2, 1.4, 1], dye('#ffebbe', 'glow'), at, 6)
    m.oval([s * 2.6, -2, 16], [4.6, 3.8, 4], russet, at, 10)
  }
  m.oval([0, -4, 20], [3.8, 2.5, 2], nose, at, 12)
}
