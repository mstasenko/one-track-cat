import { sin, cos, sqrt, abs, max, min, mix, sat, smooth, bell, profile } from './mesh'
import { chest } from './profiles'
import type { AvatarPose, BodyTransform, CatProfile, Transform3, Vec2, Vec3 } from './types'

export type BreastSample = [Vec3, number, number, number, Vec3, number, Vec3]
export type BreastFn = (a: number, y: number, inset?: number) => BreastSample
type JawFn = (x: number, y: number, z: number, l: number, lower: boolean) => Vec2

export function createBreastSampler(
  cat: CatProfile, q: AvatarPose, body: BodyTransform,
  jaw: JawFn, spin: Transform3, coat: Vec3, white: Vec3
): BreastFn {
  const patchSize = min(1.5, sqrt(cat.chest.coverage / 0.106))
  const patchX = cat.chest.offset[0] * 140 + 15
  const patchY = 670 + (cat.chest.offset[1] - 2) * 84
  const mane = (cat.coat?.shagginess ?? 0) * sat(q.fluffScale ?? 1)
  const lean = sat(2.37 - cat.faceWidth / max(1, cat.eyeSpan))
  const volume = q.neckwear === 'none' ? 27 * mane - 82 * lean : 0
  let previous = Number.NaN
  let chestSection: number[] = []
  return (a, y, inset = 0) => {
    const sample = y < 562 ? 514 + max(0, y - 466) ** 2 / 192 : y
    if (sample !== previous) {
      chestSection = profile(chest, sample)
      previous = sample
    }
    const w = chestSection[0] ?? 0
    const d = chestSection[1] ?? 0
    const c = chestSection[2] ?? 0
    // Leave the torso, wardrobe mounts and atlas coordinates at their rest sizes.
    // Folded forelegs begin at 624. Restore the shoulder before their
    // top rings emerge through a narrow neck.
    const collar = bell((y - 524) / 151) * (volume < 0 ? smooth(710, 540, y) : 1)
    const x = sin(a) * (w - inset)
    const z = c + (d - inset) * cos(a)
    let X = x + 512
    let Y = y
    if (patchSize > 0.23 && abs(x - patchX) < 125 && abs(y - patchY) < 130) {
      const f = smooth(127, 83, Math.hypot(x - patchX, y - patchY))
      X = mix(X, 544 + (x - patchX) / max(0.42, patchSize), f)
      Y = mix(y, 671 + (y - patchY) / max(0.42, patchSize), f)
    }
    const patch = cos(a) > 0 && patchSize > 0.23 ? smooth(1.57, 0.58, abs((x - patchX) / 65) + abs((y - patchY) / 67)) : 0
    const shade = (0.58 + 0.42 * smooth(480, 589, y)) * (1 - 0.2 * smooth(780, 885, y))
    const throat = body([x + sin(a) * volume * collar, y, z + 0.28 * cos(a) * volume * collar])
    if (q.open && y < 660 && cos(a) > 0.15) {
      const weight = smooth(660, 504, y) * smooth(0.15, 0.95, cos(a))
      const lowered = jaw(abs(x), y, z - 53, 50, true)
      // Soft tissue: the upper throat is pulled down with the chin (gone by 604, so the torso rows barely move), so the
      // chin does not slide over a still neck; a yawn lifts the whole head instead.
      const follow = 46 * q.open * (1 - (q.yawn ?? 0)) * smooth(500, 541, y) * smooth(604, 541, y)
      const offset = spin([0, lowered[0] - y + follow, lowered[1] - z + 53])
      throat[0] += weight * offset[0]
      throat[1] += weight * offset[1]
      throat[2] += weight * offset[2]
    }
    const tint: Vec3 = [mix(coat[0], white[0], patch), mix(coat[1], white[1], patch), mix(coat[2], white[2], patch)]
    return [throat, X, 560 + abs(Y - 560), 9 + 6 * mane * collar, [sin(a) * (0.48 + 0.08 * mane), 1, 0.05], shade, tint]
  }
}
