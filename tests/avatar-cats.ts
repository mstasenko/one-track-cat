import { analyzeCatPhoto } from '../src/renderer/src/avatar/photo'
import type { CatProfile } from '../src/renderer/src/avatar/types'

/** The cat analyzed from an opaque square portrait of one colour: the shared synthetic cat of the avatar unit suites. */
export function flatCat(rgb: readonly [number, number, number] = [160, 120, 90], size = 96): CatProfile {
  const data = new Uint8ClampedArray(size * size * 4)
  for (let i = 0; i < data.length; i += 4) data.set([...rgb, 255], i)
  return analyzeCatPhoto({ width: size, height: size, data })
}
