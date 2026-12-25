import { abs, cos, max, mix, PI, profile, rgb, sin, smooth, sub, tau, type Mesh } from './mesh'
import { hangingP, hatFrame, neckFit, patchFrame } from './fit'
import { drawClubCrest, type ClubCrest } from './insignia'
import { materials } from './finishes'
import { skull } from './profiles'
import { cream, cushion, dye, effectiveSegs } from './tailoring'
import { puff } from './wigs'
import type { AvatarHat, AvatarNeckwear } from '@shared/avatar-types'
import type { AvatarPose, BodyTransform, ItemDraw, ItemDrawers, SurfaceFn, Transform3, Vec3, Vec4 } from './types'

export type ClubColour = 'redGold' | 'greenSilver' | 'blueBronze' | 'yellowBlack'

export interface ClubRecord {
  id: ClubColour
  base: Vec3
  trim: Vec3
  metal: Vec4
  mode: number
  offset: number
  crest: ClubCrest
  beanie: AvatarHat
  scarf: AvatarNeckwear
  tie: AvatarNeckwear
}

export const clubs: Record<ClubColour, ClubRecord> = {
  redGold: {
    id: 'redGold', base: rgb('#981936'), trim: rgb('#f1b638'), metal: dye('#d99d36', 7),
    mode: 1, offset: 0, crest: 'lion',
    beanie: 'wizard-club-beanie-red', scarf: 'wizard-club-scarf-red', tie: 'wizard-club-tie-red'
  },
  greenSilver: {
    id: 'greenSilver', base: rgb('#10543d'), trim: rgb('#c7d2d4'), metal: dye('#adbcc1', 7),
    mode: 2, offset: 1.5, crest: 'serpent',
    beanie: 'wizard-club-beanie-green', scarf: 'wizard-club-scarf-green', tie: 'wizard-club-tie-green'
  },
  blueBronze: {
    id: 'blueBronze', base: rgb('#193f82'), trim: rgb('#be824a'), metal: dye('#ac703e', 7),
    mode: 3, offset: 3, crest: 'eagle',
    beanie: 'wizard-club-beanie-blue', scarf: 'wizard-club-scarf-blue', tie: 'wizard-club-tie-blue'
  },
  yellowBlack: {
    id: 'yellowBlack', base: rgb('#e9b926'), trim: rgb('#26252b'), metal: dye('#978155', 7),
    mode: 4, offset: 4.5, crest: 'badger',
    beanie: 'wizard-club-beanie-yellow', scarf: 'wizard-club-scarf-yellow', tie: 'wizard-club-tie-yellow'
  }
}

const warmCream = dye('#f1e9d6', 19)
const topstitch = dye('#d6c9b4', 19)

/** Narrow ribbed club beanie with rolled striped cuff, compact pom, and crest shield. */
export function clubBeanie(m: Mesh, hat: Transform3, club: ClubRecord): void {
  const domeMat: Vec4 = [...club.base, 6]
  const cuffMat: Vec4 = [...club.base, 15]
  const cuffFlow: Vec4 = [...club.trim, club.mode]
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
    const chevronV = club.mode === 3 ? 3 * max(0, 1 - abs(sin(a)) * 2) * smooth(0, 0.7, cos(a)) : 0
    m.point(
      hat([(78 * k + bump) * sin(a), 128 + 126 * v, 25 + (122 * k + bump) * cos(a)]),
      [30 * f + club.offset + chevronV, 12 * u],
      cuffMat,
      cuffFlow
    )
  })
  // A fleecy pom wound from cream and both club yarns, which show in patches round its lumps.
  const yarns: Vec4[] = [cream, [...club.base, materials.fleece], [...club.trim, materials.fleece]]
  puff(m, hat, [-10, 114, 20], [20, 20, 20], 1, (u, v) => yarns[(Math.floor(12 * u) + Math.floor(6 * v)) % 3] ?? cream, 18, 10)
  const baseSolid: Vec4 = [...club.base, 6]
  const trimSolid: Vec4 = [...club.trim, 6]
  const crestXf: Transform3 = ([x, y, z]) => hat([x, 231 + y, 151.5 + z])
  drawClubCrest(m, crestXf, 15, club.crest, baseSolid, trimSolid, club.metal, false)
}

const diademSilver = dye('#cdd6de', 7)
const diademGold = dye('#bf802c', 'metal')
const diademSapphire = dye('#1e65cc', 'gem')
const diademPad = dye('#242736', 17)

/** Slim open winged diadem with brow-seated velvet pads, swept wings, eagle head, and sapphire pear. */
export function wingedDiadem(m: Mesh, hat: Transform3, surface: SurfaceFn): void {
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
      253 - 54 * t + 26 * sin(PI * t) * v,
      151 - 53 * t * t - 3 * sin(PI * t) * v
    ]
    m.grid(24, 5, (t, v) => m.point(hat(wingPt(t, v)), [t * 4, v], diademSilver), s < 0)
    for (const tStart of [0.18, 0.33, 0.48, 0.63]) {
      m.tube((u) => hat(wingPt(mix(tStart, tStart + 0.23, u), u)), (u) => mix(3.4, 1.8, u), diademGold, 5, 4)
    }
  }
  m.oval([0, 243, 154], [7, 10, 5], diademSilver, hat, 6)
  m.tube((u) => hat([0, mix(253, 260, u), mix(157, 165, u)]), 2.2, diademSilver, 4, 4)
  // Match the bezel to the sapphire facets at every mesh detail.
  const gemXf: Transform3 = ([x, y, z]) => hat([x, 266 + y, 168 + z])
  const gemRing = (a: number, s: number): [number, number] => [12.5 * s * sin(a) * (1 - 0.4 * cos(a)), -15 * s * cos(a)]
  m.grid(24, 2, (u, v) => {
    const a = u * tau
    const s = v === 0 ? 1 : v < 0.6 ? 0.74 : 0.02
    const z = v === 0 ? 0 : v < 0.6 ? 4 : 6
    const [gx, gy] = gemRing(a, s)
    m.point(gemXf([gx, gy, z]), [u, v], diademSapphire)
  }, true)
  m.tube((u) => {
    const [gx, gy] = gemRing(u * tau, 1.04)
    return gemXf([gx, gy, 0])
  }, 2.3, diademGold, 24, 5)
}

/** Knitted club scarf with unique mode-based stripe geometry, chevron tail, two-tone fringes, and crest. */
export function clubScarf(m: Mesh, q: AvatarPose, head: Transform3, body: BodyTransform, club: ClubRecord): void {
  const { J, W, P: chest, Y, band } = neckFit(q, head, body)
  // The tail and its fringe hang from the wrap and swing with clothSway.
  const P = hangingP(q, chest, 78, J, 706 - J)
  const knitMat: Vec4 = [...club.base, 15]
  const knitFlow: Vec4 = [...club.trim, club.mode]
  const baseSolid: Vec4 = [...club.base, 19]
  const trimSolid: Vec4 = [...club.trim, 19]
  m.grid(96, 14, (u, f) => {
    m.point(band(tau * (u - 0.5), f, false), [150 * u, 16 * f], knitMat, knitFlow)
  })
  m.tube((u) => band(tau * (u - 0.5), 0, false), 2, trimSolid, 64, 4)
  m.tube((u) => band(tau * (u - 0.5), 1, false), 2, trimSolid, 64, 4)
  // Front-right folded tail.
  const tail = (u: number, t: number): Vec3 => {
    const x = 2 * u - 1
    return P(78 + 31 * x + 13 * t, J + (706 - J) * t + 5 * x, 38 + 7 * sin(PI * t))
  }
  // 28 segments give an even count at all three product details, keeping a vertex on the chevron peak.
  const chevron = club.mode === 3
  m.grid(chevron ? 28 : 22, 24, (u, t) => {
    const x = 2 * u - 1
    // Centre two wider bronze bands and their narrow companion stripes between the wrap and fringe.
    const stitch = chevron ? 25 * t + 5 - 3 * abs(x) : 30 * t + club.offset
    m.point(tail(u, t), [stitch, 10 * u], knitMat, knitFlow)
  })
  for (const edge of [0, 1]) m.tube((t) => tail(edge, t), 1.8, trimSolid, 18, 4)
  for (let i = 0; i < 10; i += 1) {
    const x = -0.9 + 0.2 * i
    const root = P(91 + 31 * x, 706 + 5 * x, 38)
    const tip = P(94 + 30 * x, 723 + 5 * x, 39)
    const solid = i % 4 === 3 ? trimSolid : baseSolid
    m.tube((t) => [mix(root[0], tip[0], t), mix(root[1], tip[1], t), mix(root[2], tip[2], t)], (t) => mix(1.7, 1.1, t), solid, 4, 4)
  }
  const angle = -0.31
  const y = Y(angle, 0.47, false)
  const c = W(angle, y, 47)
  const tx = sub(W(angle + 0.01, y, 47), W(angle - 0.01, y, 47))
  const ty = sub(W(angle, y + 1, 47), W(angle, y - 1, 47))
  const post = W(angle, y, 31)
  m.tube((t) => [mix(post[0], c[0], t), mix(post[1], c[1], t), mix(post[2], c[2], t)], 5, baseSolid, 2, 4)
  drawClubCrest(m, patchFrame(c, tx, ty, body([0, y, -24])), 15, club.crest, baseSolid, trimSolid, club.metal, false)
}

/** Ivory collared club tie with diagonal twill stripes, tapered knot, welt, and metallic crest tie pin. */
export function clubTie(m: Mesh, q: AvatarPose, head: Transform3, body: BodyTransform, club: ClubRecord): void {
  const { D, L, P, band } = neckFit(q, head, body)
  // The blade and its pin hang from the knot and swing with clothSway; the collar and knot stay put.
  const length = 725 - L - 18
  const H = hangingP(q, P, 0, L + 18, length)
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
  const primarySilk: Vec4 = [...club.base, 18]
  const trimSilk: Vec4 = [...club.trim, 18]
  cushion(m, knotXf, [0, 0, 0], [18, 17, 11], primarySilk, 0.42, 6)
  m.tube((t) => knotXf([mix(-14, 12, t), mix(-9, 5, t), mix(10, 12, t)]), 1.6, trimSilk, 6, 4)
  const bladePt = (u: number, t: number): Vec3 => {
    const x = 2 * u - 1
    const w = max(0, 15 + 14 * t - 29 * smooth(0.81, 1, t))
    return H(x * w, L + 18 + length * t, 31 + 6 * (1 - x * x))
  }
  const twillMat: Vec4 = [...club.base, 24]
  const twillFlow: Vec4 = [...club.trim, club.mode]
  m.grid(16, 26, (u, t) => m.point(bladePt(u, t), [u, 4 * t], twillMat, twillFlow))
  for (const edge of [0, 1]) m.tube((t) => bladePt(edge, t), 1.4, primarySilk, 18, 4)
  // A deep chin drop shortens the blade. Keep the compact pin until it clears the knot.
  const pinSize = mix(9, 12.5, smooth(50, 68, length))
  const pinY = L + 18 + 0.4 * length
  const pinC = H(0, pinY, 43)
  const pinXf = patchFrame(pinC, sub(H(1, pinY, 43), H(-1, pinY, 43)), sub(H(0, pinY + 1, 43), H(0, pinY - 1, 43)), body([0, pinY, -24]))
  drawClubCrest(m, pinXf, pinSize, club.crest, [...club.base, 23], trimSilk, club.metal, true)
}

const beanie = (club: ClubRecord): ItemDraw => ({ draw: (c) => { clubBeanie(c.m, hatFrame(c), club) } })
const scarf = (club: ClubRecord): ItemDraw => ({ draw: (c) => { clubScarf(c.m, c.q, c.head, c.body, club) } })
const tie = (club: ClubRecord): ItemDraw => ({ draw: (c) => { clubTie(c.m, c.q, c.head, c.body, club) } })

export const clubItems = {
  'wizard-club-beanie-red': beanie(clubs.redGold),
  'wizard-club-beanie-green': beanie(clubs.greenSilver),
  'wizard-club-beanie-blue': beanie(clubs.blueBronze),
  'wizard-club-beanie-yellow': beanie(clubs.yellowBlack),
  'wizard-diadem': { draw: (c) => { wingedDiadem(c.m, hatFrame(c), c.surface) } },
  'wizard-club-scarf-red': scarf(clubs.redGold),
  'wizard-club-tie-red': tie(clubs.redGold),
  'wizard-club-scarf-green': scarf(clubs.greenSilver),
  'wizard-club-tie-green': tie(clubs.greenSilver),
  'wizard-club-scarf-blue': scarf(clubs.blueBronze),
  'wizard-club-tie-blue': tie(clubs.blueBronze),
  'wizard-club-scarf-yellow': scarf(clubs.yellowBlack),
  'wizard-club-tie-yellow': tie(clubs.yellowBlack)
} satisfies ItemDrawers
