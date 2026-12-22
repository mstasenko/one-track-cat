import { abs, cos, max, mix, PI, profile, rgb, sin, smooth, sub, tau, type Mesh } from './mesh'
import { neckFit, patchFrame } from './fit'
import { drawHouseCrest, type HouseCrest } from './insignia'
import { skull } from './profiles'
import { cushion, dye, effectiveSegs } from './tailoring'
import type { AvatarHat, AvatarNeckwear } from '@shared/avatar-types'
import type { AvatarPose, BodyTransform, SurfaceFn, Transform3, Vec3, Vec4 } from './types'

export type HouseId = 'gryffindor' | 'slytherin' | 'ravenclaw' | 'hufflepuff'

export interface HouseRecord {
  id: HouseId
  base: Vec3
  trim: Vec3
  metal: Vec4
  mode: number
  offset: number
  crest: HouseCrest
  beanie: AvatarHat
  scarf: AvatarNeckwear
  tie: AvatarNeckwear
}

export const houses: Record<HouseId, HouseRecord> = {
  gryffindor: {
    id: 'gryffindor', base: rgb('#981936'), trim: rgb('#f1b638'), metal: dye('#d99d36', 7),
    mode: 1, offset: 0, crest: 'lion',
    beanie: 'wizard-beanie-gryffindor', scarf: 'wizard-scarf', tie: 'wizard-tie'
  },
  slytherin: {
    id: 'slytherin', base: rgb('#10543d'), trim: rgb('#c7d2d4'), metal: dye('#adbcc1', 7),
    mode: 2, offset: 1.5, crest: 'serpent',
    beanie: 'wizard-beanie-slytherin', scarf: 'wizard-scarf-slytherin', tie: 'wizard-tie-slytherin'
  },
  ravenclaw: {
    id: 'ravenclaw', base: rgb('#193f82'), trim: rgb('#be824a'), metal: dye('#ac703e', 7),
    mode: 3, offset: 3, crest: 'eagle',
    beanie: 'wizard-beanie-ravenclaw', scarf: 'wizard-scarf-ravenclaw', tie: 'wizard-tie-ravenclaw'
  },
  hufflepuff: {
    id: 'hufflepuff', base: rgb('#e9b926'), trim: rgb('#26252b'), metal: dye('#978155', 7),
    mode: 4, offset: 4.5, crest: 'badger',
    beanie: 'wizard-beanie-hufflepuff', scarf: 'wizard-scarf-hufflepuff', tie: 'wizard-tie-hufflepuff'
  }
}

export const beanieHouse: Partial<Record<AvatarHat, HouseId>> = {
  'wizard-beanie-gryffindor': 'gryffindor',
  'wizard-beanie-slytherin': 'slytherin',
  'wizard-beanie-ravenclaw': 'ravenclaw',
  'wizard-beanie-hufflepuff': 'hufflepuff'
}

export const scarfHouse: Partial<Record<AvatarNeckwear, HouseId>> = {
  'wizard-scarf': 'gryffindor',
  'wizard-scarf-slytherin': 'slytherin',
  'wizard-scarf-ravenclaw': 'ravenclaw',
  'wizard-scarf-hufflepuff': 'hufflepuff'
}

export const tieHouse: Partial<Record<AvatarNeckwear, HouseId>> = {
  'wizard-tie': 'gryffindor',
  'wizard-tie-slytherin': 'slytherin',
  'wizard-tie-ravenclaw': 'ravenclaw',
  'wizard-tie-hufflepuff': 'hufflepuff'
}

const warmCream = dye('#f1e9d6', 19)
const topstitch = dye('#d6c9b4', 19)

/** Narrow ribbed house Quidditch beanie with rolled striped cuff, compact pom, and crest shield. */
export function houseBeanie(m: Mesh, hat: Transform3, house: HouseRecord): void {
  const domeMat: Vec4 = [...house.base, 6]
  const cuffMat: Vec4 = [...house.base, 15]
  const cuffFlow: Vec4 = [...house.trim, house.mode]
  // Dome v = 0..0.72 and separate cuff v = 0.72..1 avoid coplanar flicker.
  m.grid(64, 13, (u, vNorm) => {
    const v = 0.72 * vNorm
    const k = sin((PI * v) / 2)
    const a = u * tau
    m.point(hat([78 * k * sin(a), 128 + 126 * v, 25 + 122 * k * cos(a)]), [48 * u, 17 * v], domeMat)
  })
  m.grid(64, 6, (u, f) => {
    const v = mix(0.72, 1, f)
    const k = sin((PI * v) / 2)
    const bump = 3.5 * sin(PI * f)
    const a = u * tau
    const ravenV = house.mode === 3 ? 3 * max(0, 1 - abs(sin(a)) * 2) * smooth(0, 0.7, cos(a)) : 0
    m.point(
      hat([(78 * k + bump) * sin(a), 128 + 126 * v, 25 + (122 * k + bump) * cos(a)]),
      [30 * f + house.offset + ravenV, 12 * u],
      cuffMat,
      cuffFlow
    )
  })
  m.oval([-10, 114, 20], [18, 18, 18], warmCream, hat, 7)
  const baseSolid: Vec4 = [...house.base, 6]
  const trimSolid: Vec4 = [...house.trim, 6]
  for (let i = 0; i < 10; i += 1) {
    const a = i * 2.39996
    const b = Math.asin(1 - (2 * (i + 0.5)) / 10)
    const r = 16
    m.oval([-10 + r * sin(a) * cos(b), 114 + r * sin(b), 20 + r * cos(a) * cos(b)], [3, 3, 3], i % 2 === 0 ? baseSolid : trimSolid, hat, 4)
  }
  const crestXf: Transform3 = ([x, y, z]) => hat([x, 231 + y, 151.5 + z])
  drawHouseCrest(m, crestXf, 15, house.crest, baseSolid, trimSolid, house.metal, false)
}

const diademSilver = dye('#cdd6de', 7)
const diademGold = dye('#9c773f', 7)
const diademSapphire = dye('#205db2', 20)
const diademPad = dye('#242736', 17)

/** Slim open Ravenclaw diadem with brow-seated velvet pads, swept wings, eagle head, and sapphire pear. */
export function ravenclawDiadem(m: Mesh, hat: Transform3, surface: SurfaceFn): void {
  const segs = effectiveSegs(m, 56, 20)
  const bandPt = (u: number): Vec3 => [129 * u, 265 - 14 * u * u, 150 - 72 * u * u]
  m.tube((t) => hat(bandPt(2 * t - 1)), 4, diademSilver, segs, 6)
  m.tube((t) => {
    const p = bandPt(2 * t - 1)
    return hat([p[0], p[1] - 2, p[2] - 2])
  }, 1.8, diademGold, segs, 5)
  // Seat two low-profile velvet pads directly onto the forehead skin surface.
  for (const s of [-1, 1]) {
    const localOuter = bandPt(0.42 * s)
    const outerW = hat(localOuter)
    const [skullW = 1] = profile(skull, localOuter[1])
    const anatX = Math.min(179, Math.max(-179, (180 * localOuter[0]) / max(1, skullW)))
    const skinW = surface(anatX, localOuter[1], -2)
    m.tube((t) => [mix(outerW[0], skinW[0], t), mix(outerW[1], skinW[1], t), mix(outerW[2], skinW[2], t)], (t) => mix(4.2, 2.8, t), diademPad, 5, 5)
  }
  for (const s of [-1, 1]) {
    const wingPt = (t: number, v: number): Vec3 => [
      105 * s * t,
      253 - 54 * t + 20 * sin(PI * t) * v,
      151 - 53 * t * t - 3 * sin(PI * t) * v
    ]
    m.grid(24, 5, (t, v) => m.point(hat(wingPt(t, v)), [t * 4, v], diademSilver), s < 0)
    for (const tStart of [0.18, 0.33, 0.48, 0.63]) {
      m.tube((u) => hat(wingPt(mix(tStart, tStart + 0.23, u), u)), (u) => mix(1.8, 0.9, u), diademGold, 5, 4)
    }
  }
  m.oval([0, 243, 154], [7, 10, 5], diademSilver, hat, 6)
  m.tube((u) => hat([0, mix(253, 260, u), mix(157, 165, u)]), 2.2, diademSilver, 4, 4)
  // Faceted 12-sided blue sapphire pear gem ending above y=284.
  const gemXf: Transform3 = ([x, y, z]) => hat([x, 266 + y, 168 + z])
  const gemRing = (a: number, s: number): [number, number] => [10 * s * sin(a) * (1 - 0.32 * cos(a)), -14 * s * cos(a)]
  m.grid(12, 2, (u, v) => {
    const a = u * tau
    const s = v === 0 ? 1 : v < 0.6 ? 0.74 : 0.02
    const z = v === 0 ? 0 : v < 0.6 ? 4 : 6
    const [gx, gy] = gemRing(a, s)
    m.point(gemXf([gx, gy, z]), [u, v], diademSapphire)
  }, true)
  m.tube((u) => {
    const [gx, gy] = gemRing(u * tau, 1.04)
    return gemXf([gx, gy, 0])
  }, 1.4, diademSilver, 16, 4)
}

/** Knitted house scarf with unique mode-based stripe geometry, chevron tail, two-tone fringes, and crest. */
export function houseScarf(m: Mesh, q: AvatarPose, head: Transform3, body: BodyTransform, house: HouseRecord): void {
  const { J, W, P, Y, band } = neckFit(q, head, body)
  const knitMat: Vec4 = [...house.base, 15]
  const knitFlow: Vec4 = [...house.trim, house.mode]
  const baseSolid: Vec4 = [...house.base, 19]
  const trimSolid: Vec4 = [...house.trim, 19]
  m.grid(96, 14, (u, f) => {
    m.point(band(tau * (u - 0.5), f, false), [150 * u, 16 * f], knitMat, knitFlow)
  })
  m.tube((u) => band(tau * (u - 0.5), 0, false), 2, trimSolid, 64, 4)
  m.tube((u) => band(tau * (u - 0.5), 1, false), 2, trimSolid, 64, 4)
  // Front-right folded tail with odd column count so x=0 hits the Ravenclaw chevron peak cleanly.
  const tail = (u: number, t: number): Vec3 => {
    const x = 2 * u - 1
    return P(78 + 31 * x + 13 * t, J + (706 - J) * t + 5 * x, 38 + 7 * sin(PI * t))
  }
  const tailCols = 22
  m.grid(tailCols, 24, (u, t) => {
    const x = 2 * u - 1
    const offset = house.mode === 3 ? 3 * (1 - abs(x)) : house.offset
    m.point(tail(u, t), [30 * t + offset, 10 * u], knitMat, knitFlow)
  })
  for (const edge of [0, 1]) m.tube((t) => tail(edge, t), 1.8, trimSolid, 18, 4)
  for (let i = 0; i < 10; i += 1) {
    const x = -0.9 + 0.2 * i
    const root = P(91 + 31 * x, 706 + 5 * x, 38)
    const tip = P(94 + 30 * x, 723 + 5 * x, 39)
    m.tube((t) => [mix(root[0], tip[0], t), mix(root[1], tip[1], t), mix(root[2], tip[2], t)], (t) => mix(1.7, 1.1, t), i % 4 === 3 ? trimSolid : baseSolid, 4, 4)
  }
  const angle = -0.31
  const y = Y(angle, 0.47, false)
  const c = W(angle, y, 47)
  const tx = sub(W(angle + 0.01, y, 47), W(angle - 0.01, y, 47))
  const ty = sub(W(angle, y + 1, 47), W(angle, y - 1, 47))
  const post = W(angle, y, 31)
  m.tube((t) => [mix(post[0], c[0], t), mix(post[1], c[1], t), mix(post[2], c[2], t)], 5, baseSolid, 2, 4)
  drawHouseCrest(m, patchFrame(c, tx, ty, body([0, y, -24])), 15, house.crest, baseSolid, trimSolid, house.metal, false)
}

/** Ivory collared house tie with diagonal twill stripes, tapered knot, welt, and metallic crest tie pin. */
export function houseTie(m: Mesh, q: AvatarPose, head: Transform3, body: BodyTransform, house: HouseRecord): void {
  const { D, L, P, band } = neckFit(q, head, body)
  m.grid(72, 6, (u, f) => m.point(band(tau * (u - 0.5), f, true), [u * 24, f * 4], warmCream))
  for (const s of [-1, 1]) {
    const wing = (u: number, v: number): Vec3 => P(s * mix(8 + 125 * u, 70, v), mix(L - 9, 651 + 0.58 * D, v), 22 + 9 * sin(PI * v))
    m.grid(16, 10, (u, v) => m.point(wing(u, v), [u * 10, v * 8], warmCream), s < 0)
    m.tube((u) => {
      const p = wing(u, 0.92)
      return [p[0], p[1] + 1.2, p[2] + 1.8]
    }, 0.9, topstitch, 12, 4)
  }
  const knotBase = P(0, L + 10, 39)
  const knotXf: Transform3 = ([x, y, z]) => [knotBase[0] + x * (1 - 0.013 * y), knotBase[1] + y, knotBase[2] + z]
  const primarySilk: Vec4 = [...house.base, 18]
  const trimSilk: Vec4 = [...house.trim, 18]
  cushion(m, knotXf, [0, 0, 0], [18, 17, 11], primarySilk, 0.42, 6)
  m.tube((t) => knotXf([mix(-14, 12, t), mix(-9, 5, t), mix(10, 12, t)]), 1.6, trimSilk, 6, 4)
  const bladePt = (u: number, t: number): Vec3 => {
    const x = 2 * u - 1
    const w = max(0, 15 + 14 * t - 29 * smooth(0.81, 1, t))
    return P(x * w, L + 18 + (725 - L - 18) * t, 31 + 6 * (1 - x * x))
  }
  const twillMat: Vec4 = [...house.base, 24]
  const twillFlow: Vec4 = [...house.trim, house.mode]
  m.grid(16, 26, (u, t) => m.point(bladePt(u, t), [u, 4 * t], twillMat, twillFlow))
  for (const edge of [0, 1]) m.tube((t) => bladePt(edge, t), 1.4, primarySilk, 18, 4)
  const pinY = L + 18 + 0.4 * (725 - L - 18)
  const pinC = P(0, pinY, 43)
  const pinXf = patchFrame(pinC, sub(P(1, pinY, 43), P(-1, pinY, 43)), sub(P(0, pinY + 1, 43), P(0, pinY - 1, 43)), body([0, pinY, -24]))
  drawHouseCrest(m, pinXf, 9, house.crest, [...house.base, 23], trimSilk, house.metal, true)
}
