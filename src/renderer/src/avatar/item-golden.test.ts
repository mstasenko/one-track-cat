import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  avatarExpandedSize,
  avatarGlasses,
  avatarGlassesOptions,
  avatarHatOptions,
  avatarHats,
  avatarNeckwear,
  avatarNeckwearOptions,
  avatarPetOptions,
  avatarPets
} from '@shared/avatar-types'
import { sculpt } from './character'
import { isFittedHat, isFloating, isPack } from './fit'
import { Mesh } from './mesh'
import { outfit, sculptSoloDrone } from './outfit'
import { analyzeCatPhoto } from './photo'
import { neutralPose } from './profiles'
import type { AvatarPose, Transform3, Vec3 } from './types'

// Golden record of every shipped item: geometry, materials and the item's effect on the cat. The item registry
// refactor must leave this file byte-identical; a deliberate look change regenerates it with `vitest -u`.

const poseA: Partial<AvatarPose> = {
  yaw: 15, pitch: 4, roll: 6, bounce: 0.4, follow: 3, time: 2.5, open: 0.3, hype: 0.3, droneX: 4, droneY: -3, droneZ: 5
}
const poseB: Partial<AvatarPose> = { yaw: -38, roll: -9, bounce: -0.5, time: 7.25, coverMouth: 1, breath: 0.5 }

function flatCat() {
  const data = new Uint8ClampedArray(96 * 96 * 4)
  for (let i = 0; i < data.length; i += 4) data.set([160, 120, 90, 255], i)
  return analyzeCatPhoto({ width: 96, height: 96, data })
}

function digest(m: Mesh): string {
  const h = createHash('sha256')
  h.update(new Uint8Array(m.vertices.buffer, 0, m.n * 16 * 4))
  h.update(new Uint8Array(m.indices.buffer, 0, m.count * 4))
  h.update(new Uint8Array(m.frame.buffer))
  h.update(`${m.fur}/${m.opaque}/${m.count}`)
  return h.digest('hex').slice(0, 24)
}

function materials(m: Mesh): number[] {
  const ids = new Set<number>()
  for (let i = 0; i < m.n; i += 1) ids.add(m.vertices[i * 16 + 11] ?? -1)
  return [...ids].sort((a, b) => a - b)
}

// One mesh per role, cleared before each use as the renderer reuses its mesh: a fresh 24 MB mesh for each of the 982
// calls doubled this test's time. isolated() zeroes the frame of a fresh mesh, as a celestial hat writes into it.
const full = new Mesh()
const part = new Mesh()
const solo = new Mesh()

function isolated(pose: Partial<AvatarPose>, detail: number): string {
  const m = part.clear()
  m.frame.fill(0)
  m.detail = detail
  const q: AvatarPose = { ...neutralPose, ...pose }
  const head: Transform3 = (p) => [512 + p[0], p[1], p[2]]
  const body = (p: Vec3): Vec3 => [512 + p[0], p[1], p[2]]
  const surface = (x: number, y: number, dz = 0): Vec3 => [512 + x, y, 160 + dz]
  outfit(m, q, head, body, surface, false)
  const opaque = m.count
  outfit(m, q, head, body, surface, true)
  return `${m.n} v ${m.count / 3} t ${opaque / 3} opaque [${materials(m).join(',')}] ${digest(m)}`
}

function record(slot: 'hat' | 'glasses' | 'neckwear' | 'pet', id: string, label: string, cat: ReturnType<typeof flatCat>) {
  const item = { [slot]: id }
  full.detail = 0.35
  sculpt(full, cat, { ...poseA, ...item, desk: 'none' })
  const flags = [
    slot === 'hat' && isFloating(id as AvatarPose['hat']) ? 'floating' : '',
    slot === 'hat' && isFittedHat(id as AvatarPose['hat']) ? 'fitted' : '',
    slot === 'neckwear' && isPack(id as AvatarPose['neckwear']) ? 'pack' : ''
  ].filter(Boolean)
  const size = slot === 'neckwear' ? avatarExpandedSize(id as AvatarPose['neckwear']) : undefined
  const pet = slot === 'pet'
  if (pet) {
    solo.clear().detail = 0.42
    sculptSoloDrone(solo, { ...neutralPose, ...poseA, pet: id as AvatarPose['pet'], soloDrone: true, droneDetached: true })
  }
  return {
    id, slot, label, flags, size: size ? `${size.width}x${size.height}` : undefined,
    a: isolated({ ...poseA, ...item }, 0.42),
    b: isolated({ ...poseB, ...item }, 0.35),
    detached: pet ? isolated({ ...poseA, ...item, droneDetached: true }, 0.42) : undefined,
    solo: pet && solo.n > 0 ? `${solo.n} v ${solo.opaque / 3}/${solo.count / 3} t ${digest(solo)}` : undefined,
    cat: `${full.n} v ${full.count / 3} t ${digest(full)}`
  }
}

describe('shipped avatar items', () => {
  it('keep their geometry, materials, labels and fit', async () => {
    const cat = flatCat()
    const labels = new Map<string, string>(
      [...avatarHatOptions, ...avatarGlassesOptions, ...avatarNeckwearOptions, ...avatarPetOptions].map((o) => [o.value, o.label])
    )
    const rows = [
      ...avatarHats.map((id) => ['hat', id] as const),
      ...avatarGlasses.map((id) => ['glasses', id] as const),
      ...avatarNeckwear.map((id) => ['neckwear', id] as const),
      ...avatarPets.map((id) => ['pet', id] as const)
    ].map(([slot, id]) => record(slot, id, labels.get(id) ?? '?', cat))
    // Order-independent: the picker order is checked by the inspector test. One JSON line per item keeps diffs small.
    rows.sort((a, b) => `${a.slot}/${a.id}`.localeCompare(`${b.slot}/${b.id}`))
    const text = `[\n${rows.map((row) => ` ${JSON.stringify(row)}`).join(',\n')}\n]\n`
    await expect(text).toMatchFileSnapshot('./item-golden.json')
  }, 120_000) // The limit only catches hangs: the full sculpt of every item grows with the catalogue.
})
