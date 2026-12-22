import { describe, expect, it } from 'vitest'
import {
  avatarGlasses,
  avatarGlassesOptions,
  avatarHatOptions,
  avatarHats,
  avatarLightingOptions,
  avatarLightings,
  avatarNeckwear,
  avatarNeckwearOptions,
  defaultAvatarSettings
} from '@shared/avatar-types'
import { validateAvatarSettings } from '../../../main/avatar-validation'
import { Mesh, num, rgb } from './mesh'
import { sculpt } from './character'
import { analyzeCatPhoto } from './photo'
import { lightCue } from './illumination'
import { housePattern } from './finishes'
import { fragment } from './shaders'
import { floatingFrame, isFittedHat, isFloating, isNewEyewear, isPack, neckFit, opticalTransform, packFrame } from './fit'
import { drawHouseCrest, drawPin, collectibleOrder, type HouseCrest } from './insignia'
import { houses } from './hogwarts'
import { neutralPose } from './profiles'
import { outfit } from './outfit'
import type { AvatarPose, Transform3, Vec3 } from './types'

function sampleCat() {
  const data = new Uint8ClampedArray(96 * 96 * 4)
  for (let y = 0; y < 96; y += 1) {
    for (let x = 0; x < 96; x += 1) {
      const i = (y * 96 + x) * 4
      data[i] = 160
      data[i + 1] = 120
      data[i + 2] = 90
      data[i + 3] = 255
    }
  }
  return analyzeCatPhoto({ width: 96, height: 96, data })
}

function assertMeshValid(m: Mesh): void {
  expect(m.fur).toBeGreaterThanOrEqual(0)
  expect(m.opaque).toBeGreaterThanOrEqual(m.fur)
  expect(m.count).toBeGreaterThanOrEqual(m.opaque)
  expect(m.count).toBeLessThanOrEqual(1_450_000)
  expect(m.fur % 3).toBe(0)
  expect(m.opaque % 3).toBe(0)
  expect(m.count % 3).toBe(0)
  expect(m.n).toBeLessThanOrEqual(285_000)
  let badIndex = false
  for (let i = 0; i < m.count; i += 1) {
    const idx = m.indices[i] ?? -1
    if (idx < 0 || idx >= m.n) { badIndex = true; break }
  }
  expect(badIndex).toBe(false)
  let nonFinite = false
  for (let i = 0; i < m.n * 16; i += 1) {
    if (!Number.isFinite(m.vertices[i])) { nonFinite = true; break }
  }
  expect(nonFinite).toBe(false)
}

function isolateOutfitTris(pose: Partial<AvatarPose>, detail: number): { tris: number; verts: number; m: Mesh; opaqueEnd: number } {
  const m = new Mesh()
  m.detail = detail
  const q: AvatarPose = { ...neutralPose, ...pose }
  const id: Transform3 = (p) => [512 + p[0], p[1], p[2]]
  const body = (p: Vec3): Vec3 => [512 + p[0], p[1], p[2]]
  const surface = (x: number, y: number, dz = 0): Vec3 => [512 + x, y, 160 + dz]
  outfit(m, q, id, body, surface, false)
  const opaqueEnd = m.count
  outfit(m, q, id, body, surface, true)
  return { tris: m.count / 3, verts: m.n, m, opaqueEnd }
}

describe('Avatar wardrobe specification', () => {
  it('registers exact option counts, unique IDs, updated labels, and validates legacy & new IDs', () => {
    expect(avatarHats).toHaveLength(21)
    expect(avatarGlasses).toHaveLength(10)
    expect(avatarNeckwear).toHaveLength(22)
    expect(avatarLightings).toHaveLength(7)

    expect(avatarHatOptions.map((o) => o.value)).toEqual([...avatarHats])
    expect(avatarGlassesOptions.map((o) => o.value)).toEqual([...avatarGlasses])
    expect(avatarNeckwearOptions.map((o) => o.value)).toEqual([...avatarNeckwear])
    expect(avatarLightingOptions.map((o) => o.value)).toEqual([...avatarLightings])

    expect(new Set(avatarHats).size).toBe(avatarHats.length)
    expect(new Set(avatarGlasses).size).toBe(avatarGlasses.length)
    expect(new Set(avatarNeckwear).size).toBe(avatarNeckwear.length)
    expect(new Set(avatarLightings).size).toBe(avatarLightings.length)

    const labelOf = <T extends string>(opts: readonly { value: T; label: string }[], id: T) => opts.find((o) => o.value === id)?.label
    expect(labelOf(avatarGlassesOptions, 'stray-visor')).toBe('Stray-Inspired Neon Visor')
    expect(labelOf(avatarNeckwearOptions, 'stray-harness')).toBe('Stray B-12 Harness & Backpack')
    expect(labelOf(avatarNeckwearOptions, 'wizard-scarf')).toBe('Gryffindor Scarf')
    expect(labelOf(avatarNeckwearOptions, 'wizard-tie')).toBe('Gryffindor Tie')
    expect(labelOf(avatarLightingOptions, 'stray-slums')).toBe('Stray Slums · Alley Lights')

    expect(labelOf(avatarHatOptions, 'angel-halo')).toBe('Angel Halo')
    expect(labelOf(avatarHatOptions, 'demon-horns')).toBe('Demon Horns')
    expect(labelOf(avatarNeckwearOptions, 'angel-wings')).toBe('Angel Wings')
    expect(labelOf(avatarNeckwearOptions, 'angel-light-wings')).toBe('Light Wings')
    expect(labelOf(avatarNeckwearOptions, 'demon-wings')).toBe('Demon Wings')
    expect(labelOf(avatarNeckwearOptions, 'demon-collar')).toBe('Demon Collar')
    expect(labelOf(avatarLightingOptions, 'angel-glow')).toBe('Heavenly Glow')
    expect(labelOf(avatarLightingOptions, 'demon-glow')).toBe('Hellfire Glow')

    // All combinations pass validation without migration or alias mutation.
    for (const hat of avatarHats) validateAvatarSettings({ ...defaultAvatarSettings, hat })
    for (const glasses of avatarGlasses) validateAvatarSettings({ ...defaultAvatarSettings, glasses })
    for (const neckwear of avatarNeckwear) validateAvatarSettings({ ...defaultAvatarSettings, neckwear })
    for (const lighting of avatarLightings) validateAvatarSettings({ ...defaultAvatarSettings, lighting })
  })

  it('keeps fit predicates, uncovered-root flag, lighting mode 4, and shader integration accurate', () => {
    expect(isFloating('stray-b12')).toBe(true)
    expect(isFloating('stray-sentinel')).toBe(true)
    expect(isFloating('wizard-snitch')).toBe(true)
    expect(isFloating('stray-paperbag')).toBe(false)
    expect(isFloating('angel-halo')).toBe(true)
    expect(isFittedHat('demon-horns')).toBe(true)
    expect(isPack('angel-wings')).toBe(true)
    expect(isPack('angel-light-wings')).toBe(true)
    expect(isPack('demon-wings')).toBe(true)
    expect(isPack('demon-wings-collar')).toBe(true)
    expect(isPack('demon-collar')).toBe(false)
    expect(isPack('stray-harness')).toBe(true)
    expect(isPack('stray-defluxor')).toBe(true)
    expect(isPack('stray-outsider-scarf')).toBe(false)
    expect(isFittedHat('stray-momo-hat')).toBe(true)
    expect(isFittedHat('wizard-diadem')).toBe(true)
    expect(isNewEyewear('stray-doc-goggles')).toBe(true)
    expect(isNewEyewear('round')).toBe(false)

    const cat = sampleCat()
    const m = new Mesh()
    m.detail = 0.35
    for (const hat of ['stray-b12', 'stray-sentinel', 'wizard-snitch', 'angel-halo'] as const) {
      sculpt(m, cat, { hat, desk: 'none' })
      expect(m.frame[19]).toBe(1)
    }
    for (const hat of ['stray-paperbag', 'stray-momo-hat', 'wizard-beanie-ravenclaw', 'wizard-diadem', 'demon-horns'] as const) {
      sculpt(m, cat, { hat, desk: 'none' })
      expect(m.frame[19]).toBe(0)
    }

    const q0 = lightCue({ lighting: 'studio', time: 1 })
    expect(q0[0]).toBe(0)
    const s0 = lightCue({ lighting: 'stray-slums', time: 0 })
    const s10 = lightCue({ lighting: 'stray-slums', time: 10 })
    expect(s0[0]).toBe(4)
    expect(s10[0]).toBe(4)
    for (let i = 0; i < 24; i += 1) expect(s0[i]).toBeCloseTo(s10[i] ?? 0, 5)
    expect(lightCue({ lighting: 'angel-glow' })[0]).toBe(5)
    expect(lightCue({ lighting: 'demon-glow' })[0]).toBe(6)
    expect(fragment).toContain(housePattern)
  })

  it('separates the scanner and nimbus from their opaque mounts', () => {
    for (const hat of ['stray-sentinel', 'angel-halo'] as const) {
      const { m, opaqueEnd } = isolateOutfitTris({ hat }, 0.35)
      expect(opaqueEnd).toBeGreaterThan(0)
      expect(m.count).toBeGreaterThan(opaqueEnd)
      const pass = (start: number, end: number) => new Set(
        Array.from(m.indices.subarray(start, end), (i) => m.vertices[i * 16 + 11] ?? -1)
      )
      expect(pass(0, opaqueEnd).has(29)).toBe(false)
      expect(pass(opaqueEnd, m.count)).toEqual(new Set([29]))
    }
  })

  it('matches the moving scanner to the patrol and alert LEDs', () => {
    const beamX = new Set<number>()
    for (const [time, hex] of [[0, '#28d7ff'], [2.5, '#ff9428']] as const) {
      const { m, opaqueEnd } = isolateOutfitTris({ hat: 'stray-sentinel', time }, 0.35)
      const first = 16 * (m.indices[opaqueEnd] ?? -1)
      const light = m.vertices.slice(first + 8, first + 11)
      expect(light).toEqual(new Float32Array(rgb(hex)))
      const matches = (v: number) => m.vertices[v + 11] === 22 && light.every((c, i) => c === m.vertices[v + i + 8])
      let led = false
      for (let v = 0; v < first; v += 16) led ||= matches(v)
      expect(led).toBe(true)
      beamX.add(m.vertices[first] ?? 0)
    }
    expect(beamX.size).toBe(2)
  })

  it('mounts moving wings behind the shoulders and combines both demon accessories', () => {
    for (const neckwear of ['angel-wings', 'demon-wings'] as const) {
      const a = isolateOutfitTris({ neckwear, time: 0 }, 0.35)
      const b = isolateOutfitTris({ neckwear, time: 0.5 }, 0.35)
      expect(a.verts).toBe(b.verts)
      expect(a.opaqueEnd).toBe(a.m.count)
      let moving = false
      let front = -Infinity
      for (let i = 0; i < a.verts * 16; i += 16) {
        front = Math.max(front, a.m.vertices[i + 2] ?? 0)
        if (Math.abs((a.m.vertices[i + 1] ?? 0) - (b.m.vertices[i + 1] ?? 0)) > 1) moving = true
      }
      expect(front).toBeLessThan(0)
      expect(moving).toBe(true)
    }
    const wings = isolateOutfitTris({ neckwear: 'demon-wings' }, 0.35)
    const collar = isolateOutfitTris({ neckwear: 'demon-collar' }, 0.35)
    const both = isolateOutfitTris({ neckwear: 'demon-wings-collar' }, 0.35)
    expect(both.tris).toBe(wings.tris + collar.tris)
  })

  it('fans eight moving rays from distinct fixed points along each dorsal arch', () => {
    const frame = (time: number) => isolateOutfitTris({ neckwear: 'angel-light-wings', time }, 1)
    const { m, opaqueEnd } = frame(0)
    const later = frame(0.5).m
    const solid = m.indices.subarray(0, opaqueEnd)
    const veils = m.indices.subarray(opaqueEnd, m.count)
    expect(solid.length).toBeGreaterThan(0)
    expect(solid.every((i) => m.vertices[i * 16 + 11] === 22)).toBe(true)
    expect(veils.every((i) => m.vertices[i * 16 + 15] === 1)).toBe(true)
    expect(veils.every((i) => m.vertices[i * 16 + 11] === 29)).toBe(true)

    const tips: number[] = []
    const roots: [number[], number[]] = [[], []]
    for (const index of new Set(veils)) {
      const k = index * 16
      // Sample the centerline so a change in veil width cannot move the anchors.
      if (m.vertices[k + 15] !== 1 || m.vertices[k + 6] !== 0) continue
      const xyz = m.vertices.subarray(k, k + 3)
      const moved = later.vertices.subarray(k, k + 3)
      if (m.vertices[k + 7] === 0) {
        roots[num(xyz, 0) < 512 ? 0 : 1].push(num(xyz, 1))
        expect(moved).toEqual(xyz)
      }
      if (m.vertices[k + 7] === 1) {
        tips.push(num(xyz, 0))
        expect(moved).not.toEqual(xyz)
      }
    }
    for (const heights of roots) {
      expect(heights).toHaveLength(8)
      heights.sort((a, b) => a - b)
      for (let i = 1; i < heights.length; i++) {
        expect(num(heights, i) - num(heights, i - 1)).toBeGreaterThan(25)
      }
    }
    expect(tips.filter((x) => x < 512)).toHaveLength(8)
    expect(tips.filter((x) => x > 512)).toHaveLength(8)
    expect(Math.min(...tips)).toBeLessThan(-100)
    expect(Math.max(...tips)).toBeGreaterThan(1124)

    // Even at full profile turn, centerline tips stay inside the expanded virtual canvas.
    const profileFrame = isolateOutfitTris({ neckwear: 'angel-light-wings', yaw: 75, time: 0.625 }, 1).m
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
    for (const index of new Set(profileFrame.indices)) {
      const k = index * 16
      if (profileFrame.vertices[k + 15] !== 1 || profileFrame.vertices[k + 6] !== 0) continue
      minX = Math.min(minX, num(profileFrame.vertices, k))
      maxX = Math.max(maxX, num(profileFrame.vertices, k))
      minY = Math.min(minY, num(profileFrame.vertices, k + 1))
      maxY = Math.max(maxY, num(profileFrame.vertices, k + 1))
    }
    expect(minX).toBeGreaterThan(-430)
    expect(maxX).toBeLessThan(1454)
    expect(minY).toBeGreaterThan(-163)
    expect(maxY).toBeLessThan(1024)
  })

  it('keeps broad veils around solid filaments behind the shoulders', () => {
    const { m, opaqueEnd } = isolateOutfitTris({ neckwear: 'angel-light-wings', time: 1.25 }, 1)
    const widthsAt = (indices: Uint32Array, t: number): number[] => {
      const widths = []
      for (const index of new Set(indices)) {
        const k = index * 16
        if (m.vertices[k + 6] === 0 && m.vertices[k + 7] === t && m.vertices[k + 15] === 1) {
          widths.push(2 * num(m.vertices, k + 14))
        }
      }
      return widths
    }
    const cores = widthsAt(m.indices.subarray(0, opaqueEnd), 0)
    const veils = widthsAt(m.indices.subarray(opaqueEnd, m.count), 0.5)
    expect(cores).toHaveLength(16)
    expect(veils).toHaveLength(16)
    expect(Math.min(...cores)).toBeGreaterThan(3.5)
    expect(Math.min(...veils)).toBeGreaterThan(140)
    let front = -Infinity
    for (let k = 2; k < m.n * 16; k += 16) front = Math.max(front, num(m.vertices, k))
    expect(front).toBeLessThan(-175)
  })

  it.each([0.35, 0.5, 1])('fits Light Wings and a halo in the worker buffers at detail %s', (detail) => {
    const m = new Mesh()
    m.detail = detail
    sculpt(m, sampleCat(), {
      hat: 'angel-halo', neckwear: 'angel-light-wings', lighting: 'angel-glow', desk: 'gaming',
      yaw: 75, open: 0.8, glasses: 'stray-doc-goggles', fluffScale: 1.5, time: 0.625
    })
    assertMeshValid(m)
  })

  it('fits both collections inside the worker buffers in a raised-ear turn', () => {
    const m = new Mesh()
    const cat = sampleCat()
    for (const [hat, neckwear] of [['angel-halo', 'angel-wings'], ['demon-horns', 'demon-wings-collar']] as const) {
      sculpt(m, cat, {
        hat, neckwear, desk: 'gaming', yaw: 75, pitch: 15, roll: -12, earL: 1, earR: -1,
        hype: 1, open: 0.8, glasses: 'stray-doc-goggles', fluffScale: 1.5, time: 0.625
      })
      assertMeshValid(m)
    }
  })

  it('emits exact house dyes, modes, stripe materials, crest budgets, and keeps winter scarf on id 14', () => {
    for (const rec of Object.values(houses)) {
      const scarf = isolateOutfitTris({ neckwear: rec.scarf }, 0.5)
      const tie = isolateOutfitTris({ neckwear: rec.tie }, 0.5)
      const beanie = isolateOutfitTris({ hat: rec.beanie }, 0.5)
      const checkStripe = (m: Mesh, matId: number) => {
        let found = false
        for (let i = 0; i < m.n; i += 1) {
          const k = i * 16
          if (m.vertices[k + 11] === matId && m.vertices[k + 15] === rec.mode) {
            expect(m.vertices[k + 8]).toBeCloseTo(rec.base[0], 3)
            expect(m.vertices[k + 9]).toBeCloseTo(rec.base[1], 3)
            expect(m.vertices[k + 10]).toBeCloseTo(rec.base[2], 3)
            expect(m.vertices[k + 12]).toBeCloseTo(rec.trim[0], 3)
            expect(m.vertices[k + 13]).toBeCloseTo(rec.trim[1], 3)
            expect(m.vertices[k + 14]).toBeCloseTo(rec.trim[2], 3)
            found = true
            break
          }
        }
        expect(found).toBe(true)
      }
      checkStripe(scarf.m, 15)
      checkStripe(beanie.m, 15)
      checkStripe(tie.m, 24)
    }

    const winter = isolateOutfitTris({ neckwear: 'scarf' }, 0.5)
    let foundWinter = false
    for (let i = 0; i < winter.m.n; i += 1) {
      if (winter.m.vertices[i * 16 + 11] === 14) { foundWinter = true; break }
    }
    expect(foundWinter).toBe(true)

    const crests: readonly HouseCrest[] = ['lion', 'serpent', 'eagle', 'badger']
    const base = rgb('#193f82')
    const trim = rgb('#be824a')
    for (const crest of crests) {
      for (const detail of [0.35, 1]) {
        const m = new Mesh()
        m.detail = detail
        drawHouseCrest(m, (p) => p, 15, crest, [...base, 19], [...trim, 19], [...trim, 7], detail === 1)
        expect(m.count / 3).toBeLessThanOrEqual(180)
      }
    }
    for (const id of collectibleOrder) {
      const m = new Mesh()
      drawPin(m, (p) => p, 12, id)
      expect(m.count).toBeGreaterThan(0)
    }
  })

  it('keeps optical passes strictly separated, drives Snitch flutter deterministically, and stays within .35 budgets', () => {
    for (const glasses of ['stray-visor', 'stray-doc-goggles', 'wizard-spectrespecs', 'wizard-goggles'] as const) {
      const { m, opaqueEnd } = isolateOutfitTris({ glasses }, 0.35)
      let opaqueGlass = 0
      let lensGlass = 0
      let visorFlag = 0
      for (let i = 0; i < opaqueEnd; i += 1) {
        const vi = (m.indices[i] ?? 0) * 16
        if (m.vertices[vi + 11] === 5) opaqueGlass += 1
      }
      for (let i = opaqueEnd; i < m.count; i += 1) {
        const vi = (m.indices[i] ?? 0) * 16
        if (m.vertices[vi + 11] === 5) {
          lensGlass += 1
          expect(m.vertices[vi + 15]).toBeGreaterThan(0)
          if (m.vertices[vi + 14] === 1) visorFlag += 1
        }
      }
      expect(opaqueGlass).toBe(0)
      expect(lensGlass).toBeGreaterThan(0)
      expect(visorFlag > 0).toBe(glasses === 'stray-visor')
    }

    // Companion bounds & absolute-time flutter determinism.
    const a = isolateOutfitTris({ hat: 'wizard-snitch', time: 0 }, 0.35)
    const b = isolateOutfitTris({ hat: 'wizard-snitch', time: 0.04 }, 0.35)
    const aAgain = isolateOutfitTris({ hat: 'wizard-snitch', time: 0 }, 0.35)
    expect(a.m.vertices[0]).toBe(aAgain.m.vertices[0])
    let moved = false
    for (let i = 0; i < Math.min(a.m.n, b.m.n) * 16; i += 16) {
      if (Math.abs((a.m.vertices[i + 1] ?? 0) - (b.m.vertices[i + 1] ?? 0)) > 0.5) { moved = true; break }
    }
    expect(moved).toBe(true)

    const idBody = (p: Vec3): Vec3 => p
    const ff = floatingFrame({ ...neutralPose, droneX: 99, droneY: -99, droneZ: 99, yaw: 90, time: Number.NaN }, idBody)
    expect(ff.center[0]).toBeGreaterThanOrEqual(892)
    expect(ff.center[0]).toBeLessThanOrEqual(937)
    expect(ff.center[1]).toBeGreaterThanOrEqual(125)
    expect(ff.center[1]).toBeLessThanOrEqual(212)
    expect(Number.isFinite(ff.theta)).toBe(true)
    const gXf = opticalTransform({ ...neutralPose, yaw: 60, coverMouth: 1 }, (p) => p)
    expect(gXf([150, 350, 170]).every(Number.isFinite)).toBe(true)
    const nf = neckFit({ ...neutralPose, open: 1 }, (p) => p, idBody)
    expect(nf.J).toBeLessThanOrEqual(681)
    expect(packFrame(idBody)([0, 0, 0]).every(Number.isFinite)).toBe(true)

    // Incremental .35 triangle ceilings from §9.
    expect(isolateOutfitTris({ hat: 'stray-b12' }, 0.35).tris).toBeLessThanOrEqual(2400)
    expect(isolateOutfitTris({ hat: 'stray-sentinel' }, 0.35).tris).toBeLessThanOrEqual(2400)
    expect(isolateOutfitTris({ hat: 'wizard-snitch' }, 0.35).tris).toBeLessThanOrEqual(2400)
    expect(isolateOutfitTris({ hat: 'stray-paperbag' }, 0.35).tris).toBeLessThanOrEqual(2400)
    expect(isolateOutfitTris({ hat: 'stray-momo-hat' }, 0.35).tris).toBeLessThanOrEqual(2400)
    expect(isolateOutfitTris({ hat: 'wizard-diadem' }, 0.35).tris).toBeLessThanOrEqual(2400)
    expect(isolateOutfitTris({ hat: 'wizard-beanie-gryffindor' }, 0.35).tris).toBeLessThanOrEqual(2400)
    expect(isolateOutfitTris({ glasses: 'stray-visor' }, 0.35).tris).toBeLessThanOrEqual(2200)
    expect(isolateOutfitTris({ glasses: 'stray-doc-goggles' }, 0.35).tris).toBeLessThanOrEqual(2200)
    expect(isolateOutfitTris({ glasses: 'wizard-spectrespecs' }, 0.35).tris).toBeLessThanOrEqual(2200)
    expect(isolateOutfitTris({ glasses: 'wizard-goggles' }, 0.35).tris).toBeLessThanOrEqual(2200)
    expect(isolateOutfitTris({ neckwear: 'stray-outsider-scarf' }, 0.35).tris).toBeLessThanOrEqual(2500)
    expect(isolateOutfitTris({ neckwear: 'wizard-scarf-ravenclaw' }, 0.35).tris).toBeLessThanOrEqual(2500)
    expect(isolateOutfitTris({ neckwear: 'wizard-tie-hufflepuff' }, 0.35).tris).toBeLessThanOrEqual(2500)
    expect(isolateOutfitTris({ neckwear: 'stray-harness' }, 0.35).tris).toBeLessThanOrEqual(3900)
    expect(isolateOutfitTris({ neckwear: 'stray-defluxor' }, 0.35).tris).toBeLessThanOrEqual(4900)

    const combo = isolateOutfitTris({ hat: 'stray-sentinel', glasses: 'wizard-spectrespecs', neckwear: 'stray-defluxor' }, 0.35)
    expect(combo.tris).toBeLessThanOrEqual(9500)
    expect(combo.verts).toBeLessThanOrEqual(9000)

    const cat = sampleCat()
    const full = new Mesh()
    for (const detail of [0.15, 0.35, 0.42, 0.5, 1]) {
      full.detail = detail
      sculpt(full, cat, {
        hat: detail === 1 ? 'stray-momo-hat' : 'stray-sentinel',
        glasses: detail === 1 ? 'stray-doc-goggles' : 'wizard-spectrespecs',
        neckwear: detail === 1 ? 'stray-defluxor' : 'stray-outsider-scarf',
        desk: 'gaming', open: 0.9, yawn: detail === 0.5 ? 1 : 0, coverMouth: detail === 0.42 ? 1 : 0, yaw: 35, time: 2.5
      })
      assertMeshValid(full)
    }
  }, 20_000)
})
