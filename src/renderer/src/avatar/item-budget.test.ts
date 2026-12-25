import { describe, expect, it } from 'vitest'
import { avatarItemFit, avatarItems, type AvatarItemSpec } from '@shared/avatar-items'
import { materials, patterns, translucentMaterials } from './finishes'
import { isFloating, tucksEars } from './fit'
import { avatarRenderDetail } from '../model/avatar-preview-cache'
import { Mesh } from './mesh'
import { outfit } from './outfit'
import { neutralPose } from './profiles'
import type { AvatarPose, Transform3, Vec3 } from './types'

// Triangle ceilings of one item at every detail the product draws, both passes: 0.50 in the live preview (webgl.ts) and
// 0.42 or 0.35 in exports (avatarRenderDetail). A back item (pack) gets more room than neckwear; pets keep the hat
// budget they had while they were worn in the hat slot.
const productDetails = [0.5, avatarRenderDetail(60), avatarRenderDetail(600)]
const defaultBudget = { hat: 3100, glasses: 3000, neckwear: 2900, pet: 3100, pack: 4800 } as const

const slotBudget = (item: AvatarItemSpec): number => defaultBudget[avatarItemFit(item.id) === 'pack' ? 'pack' : item.slot]

function sculptAlone(item: AvatarItemSpec, time: number, headX = 512, detail = 0.35): Mesh {
  const m = new Mesh()
  m.detail = detail
  const q: AvatarPose = { ...neutralPose, [item.slot]: item.id, time }
  const head: Transform3 = (p) => [headX + p[0], p[1], p[2]]
  const body = (p: Vec3): Vec3 => [512 + p[0], p[1], p[2]]
  // The face surface is sampled through the head transform (character.ts), so it moves with the head.
  const surface = (x: number, y: number, dz = 0): Vec3 => [headX + x, y, 160 + dz]
  outfit(m, q, head, body, surface, false)
  m.opaque = m.count
  outfit(m, q, head, body, surface, true)
  return m
}

describe('avatar item budgets and loops', () => {
  it.each(avatarItems.map((item): readonly [string, AvatarItemSpec] => [item.id, item]))('%s stays within its triangle budget', (_id, item) => {
    for (const detail of productDetails) {
      const tris = sculptAlone(item, 2.5, 512, detail).count / 3
      expect({ detail, drawn: tris > 0, withinBudget: tris <= (item.budget ?? slotBudget(item)) }).toEqual({ detail, drawn: true, withinBudget: true })
    }
    // A measured exception is that item's own ceiling, never spare room for new items.
    if (item.budget !== undefined) expect(item.budget).toBeGreaterThan(slotBudget(item))
  })

  // Preview and export sculpt frames out of order, so every item motion must repeat on the 10 s avatar clock.
  it.each(avatarItems.map((item): readonly [string, AvatarItemSpec] => [item.id, item]))('%s repeats every 10 s', (_id, item) => {
    const a = sculptAlone(item, 2.5)
    const b = sculptAlone(item, 12.5)
    expect(b.n).toBe(a.n)
    let drift = 0
    // Position and colour channels, so emissive pulses must close too.
    for (let i = 0; i < a.n * 16; i += 16) {
      for (const k of [0, 1, 2, 8, 9, 10]) drift = Math.max(drift, Math.abs((a.vertices[i + k] ?? 0) - (b.vertices[i + k] ?? 0)))
    }
    expect(drift).toBeLessThan(0.05)
  })

  // Glass, prism, HUD and beam finishes blend over what lies behind them: drawn in the opaque pass (no blending, depth
  // writes on) they write their own alpha and cut holes into the eyes and fur behind them.
  const see = new Set<number>(translucentMaterials)
  const rows = avatarItems.map((item): readonly [string, AvatarItemSpec] => [item.id, item])
  it.each(rows)('%s draws translucent finishes in the transparent pass', (_id, item) => {
    const m = sculptAlone(item, 2.5, 512, 0.5)
    const pass = (from: number, to: number): Set<number> => {
      const seen = new Set<number>()
      for (let k = from; k < to; k += 1) {
        const v = m.indices[k] ?? 0
        if (see.has(m.vertices[v * 16 + 11] ?? 0)) seen.add(v)
      }
      return seen
    }
    expect(pass(0, m.opaque).size).toBe(0)
    let drawn = 0
    for (let v = 0; v < m.n; v += 1) if (see.has(m.vertices[v * 16 + 11] ?? 0)) drawn += 1
    expect(pass(m.opaque, m.count).size).toBe(drawn)
  })

  // Hats and eyewear ride the head: moved far from the body, every vertex must follow it (a part drawn in head-local
  // coordinates without the head transform stays behind). Floating hats and pets live in the body frame.
  const onHead = avatarItems.filter((item) => item.slot === 'glasses' || (item.slot === 'hat' && !isFloating(item.id)))
  it.each(onHead.map((item): readonly [string, AvatarItemSpec] => [item.id, item]))('%s follows the head', (_id, item) => {
    const m = sculptAlone(item, 2.5, 5000)
    let far = 0
    for (let i = 0; i < m.n * 16; i += 16) far = Math.max(far, Math.abs((m.vertices[i] ?? 0) - 5000))
    expect(far).toBeLessThan(1000)
  })

  it('circus-rainbow-wig leaves the ears free and stays inside the head outline', () => {
    const wig = avatarItems.find((item) => item.id === 'circus-rainbow-wig')
    if (!wig) throw new Error('no rainbow wig')
    expect(tucksEars(wig.id)).toBe(false)
    const m = sculptAlone(wig, 2.5, 512, 0.42)
    let half = 0
    for (let i = 0; i < m.n; i += 1) half = Math.max(half, Math.abs((m.vertices[i * 16] ?? 512) - 512))
    // The head outline at the eyes is about 192 units each side (skull 183 plus fur); the wig may be 1.05 of it.
    expect(half).toBeGreaterThan(150)
    expect(half).toBeLessThanOrEqual(1.05 * 192)
  })

  // Theme items name their materials (finishes.ts) instead of writing shader ids; patterns ride in the detail channel.
  const themed = avatarItems.filter((item) => ['Alley Cat', 'Neon City', 'Wizard School', 'Circus'].includes(item.group))
  it.each(themed.map((item): readonly [string, AvatarItemSpec] => [item.id, item]))('%s draws with named materials', (_id, item) => {
    const m = sculptAlone(item, 2.5)
    const named = new Set<number>(Object.values(materials))
    const modes = new Set<number>()
    for (let i = 0; i < m.n * 16; i += 16) {
      expect(named.has(m.vertices[i + 11] ?? -1)).toBe(true)
      if ((m.vertices[i + 11] ?? 0) !== materials.glass) modes.add(m.vertices[i + 15] ?? 0)
    }
    const want = patternOf[item.id]
    if (want) expect(modes).toContain(patterns[want])
  })
})

const patternOf: Partial<Record<string, keyof typeof patterns>> = {
  'alley-watch-cap': 'check',
  'alley-paper-plane': 'pin',
  'school-paper-crane': 'pin',
  'neon-antenna-beanie': 'bars',
  'circus-mini-top-hat': 'dots',
  'circus-pompom-cone': 'diag'
}
