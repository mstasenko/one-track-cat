import { add, blend4, cos, norm, PI, sin, sub, tau } from '../mesh'
import { dye, polyFan } from '../tailoring'
import type { ItemContext, Vec2, Vec3 } from '../types'
import { revolve } from './balloon'
import { hover, lathe } from './kit'

export function snowGlobe(c: ItemContext): void {
  const { m } = c
  const { at, theta } = hover(c, 1.27, 0)
  const snow = dye('#ecfaff', 'matte')
  const walnut = dye('#914529', 'wood')
  const gold = dye('#e9aa49', 'metal')
  const fir = dye('#119360', 'matte')
  lathe(m, at, (v) => [28 - 3 * sin(PI * v), 15 + 12 * v], walnut)
  for (const y of [15, 26]) lathe(m, at, (v) => [28 + sin(PI * v), y + 2 * v], gold)
  m.oval([0, 14, 0], [26, 6, 26], snow, at, 14)

  // Overlapping skirts of fir, with a cap of snow on each.
  for (let i = 0; i < 3; i += 1) {
    const r = 16 - 3 * i
    const top = -6 - i * 8
    lathe(m, at, (v) => [r * (1 - v) ** 1.4, top + 17 * (1 - v)], fir)
    lathe(m, at, (v) => [1 + 0.65 * r * (1 - v) ** 1.4, top + 12 * (1 - v)], snow)
  }
  const k = 0.5 + 0.5 * cos(2 * theta)
  const warm = blend4(dye('#ffab27', 'glow'), dye('#ffeb8e', 'glow'), k)
  const star: Vec3 = [0, -23, 4]
  const points: Vec2[] = []
  for (let i = 0; i < 10; i += 1) {
    const r = i % 2 ? 3.3 : 7.5
    points.push([r * sin(i * PI / 5), -r * cos(i * PI / 5)])
  }
  polyFan(m, (p) => at(add(star, p)), points, warm)
  c.light(at, star, 32, warm, 0.5 + 0.3 * k)

  // Flakes shrink to a point at both ends of their fall, so the reset stays invisible.
  for (let i = 0; i < 22; i += 1) {
    const t = ((2 + i % 2) * theta / tau + i / 22) % 1
    const a = 2.4 * i + 2 * theta + 0.5 * sin(3 * theta + i)
    const r = (19 + 6 * sin(7 * i)) * sin(PI * (0.13 + 0.71 * t))
    const size = (1.4 + 0.45 * cos(5 * i)) * Math.min(1, 10 * t, 10 * (1 - t))
    m.oval([r * cos(a), -32 + 45 * t, r * sin(a)], [size, size, size], snow, at, 6)
  }
  // Project the globe normal into the glass UVs to keep the bright rim off the scene.
  const glass = dye('#a4dbff', 'glass')
  const centre = at([0, -6, 0])
  revolve(m, (v) => [32 * sin(2.3 * v), -6 - 32 * cos(2.3 * v)], (p) => {
    const pos = at(p)
    const n = norm(sub(pos, centre))
    m.point(pos, [1.08 * n[0], 1.08 * n[1]], glass, [0, 0, 0, 0.05])
  }, 32, 14)
}
