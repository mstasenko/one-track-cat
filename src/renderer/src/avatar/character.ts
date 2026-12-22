import { paws, peripherals } from './desk'
import { sin, cos, sqrt, abs, max, min, pow, PI, tau, rad, mix, sat, smooth, bell, rgb, add, scale, rotate, profile, num, type Mesh } from './mesh'
import { coverReaction } from './direction'
import { mandible } from './articulation'
import { comb } from './groom'
import { outfit, sculptSoloDrone } from './outfit'
import { isFloating, isPack } from './fit'
import { sculptMouthAndNose } from './mouth'
import { coatX, earCollar, earTuft, sampleMarking, sculptEars, sculptWhiskersAndFurnishings } from './furnishings'
import { chest, lip, lipFadeAt, muzzle, muzzleShade, neutralPose, pad, sagittal, skull } from './profiles'
import { eyeW, eyeX, lip180, skinRegionRows, skinSteps, skinTablesFor, skinTintsFor, type SkinColumnTable, type SkinInvariant } from './skin-cache'
import type { AvatarPose, BodyTransform, CatProfile, Transform3, Vec2, Vec3, Vec4 } from './types'

export { neutralPose } from './profiles'

const col = (s: string, type = 1): Vec4 => [...rgb(s), type]

type FurFn = (p: Vec3, u: number, v: number, len: number, dir: Vec3, shade?: number, tint?: Vec3, material?: number) => void
type LidFn = (s: number, t: number, lower: boolean, rest?: boolean) => number
type FaceFn = (s: number, a: number, y: number, lower: boolean, l?: number, socket?: number, section?: number[]) => Vec3
type BreastSample = [Vec3, number, number, number, Vec3, number, Vec3]
type BreastFn = (a: number, y: number, inset?: number) => BreastSample

export interface RigContext {
  m: Mesh
  cat: CatProfile
  q: AvatarPose
  width: number
  lift: number
  turn: number
  yaw: number
  shoulderYaw: number
  pitch: number
  spin: Transform3
  head: Transform3
  body: BodyTransform
  fur: FurFn
  breast: BreastFn
  jaw: (x: number, y: number, z: number, l: number, lower: boolean) => Vec2
  lid: LidFn
  eyeZ: (x: number, y: number) => number
  face: FaceFn
  coat: Vec3
  cheek: Vec3
  earTint: Vec3
  white: Vec3
  eh: number
  es: number
  hatOn: boolean
}

function createBreastSampler(
  cat: CatProfile, q: AvatarPose, body: BodyTransform,
  jaw: RigContext['jaw'], spin: Transform3, coat: Vec3, white: Vec3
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
    const [w = 0, d = 0, c = 0] = chestSection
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
      const [jy, jz] = jaw(abs(x), y, z - 53, 50, true)
      const offset = spin([0, jy - y, jz - z + 53])
      throat[0] += weight * offset[0]
      throat[1] += weight * offset[1]
      throat[2] += weight * offset[2]
    }
    const tint: Vec3 = [mix(coat[0], white[0], patch), mix(coat[1], white[1], patch), mix(coat[2], white[2], patch)]
    return [throat, X, 560 + abs(Y - 560), 9 + 6 * mane * collar, [sin(a) * (0.48 + 0.08 * mane), 1, 0.05], shade, tint]
  }
}

function sculptTorsoAndArms(ctx: RigContext): [number, number][] {
  const { m, q, body, fur, head, breast } = ctx
  m.grid(112, 60, (u, v) => {
    const y = mix(588, 909, v)
    fur(...breast((u - 0.5) * tau, y, 1.1 * smooth(624, 588, y)))
  })
  const palm = paws(m, q, body, fur, head)
  return palm ? [palm] : []
}

interface SkinFrameState {
  dressed: boolean
  straps: boolean
  temple: number
  lipFadeFactor: number
  mane: number
  waistTurn: number
  droopOpen: number
  sideTabby: boolean
}

function emitSkinPoint(
  ctx: RigContext, st: SkinFrameState, s: number, A: number, sn: number,
  h: number, start: number, side: number, t: number, blend: number, y: number, V: number,
  point: Vec3, dir: Vec3, tint: Vec3, X: number, length: number, shade: number
): void {
  const { yaw, shoulderYaw, spin, fur, breast, hatOn } = ctx
  // Both cached and animated patches reach this point in rest coordinates.
  // Sweep layered locks below the cheekbone, clear of the eyes and lips.
  const fringe = st.mane * smooth(0.61, 1.28, A) * smooth(2.7, 1.6, A) * bell((h - 438) / 96)
  if (fringe > 0) {
    const lock = sin(0.135 * h + 4.8 * A + s) + 0.5 * sin(0.26 * h - 9 * A)
    const flow = spin([s * (0.57 + 0.17 * lock), 0.87 - 0.17 * lock, -0.47])
    for (let k = 0; k < 3; k++) dir[k] = mix(num(dir, k), num(flow, k), fringe)
    length += fringe * (8 + 2 * lock)
  }
  if (!hatOn && h < 332) {
    const cuff = earCollar(A, h, st.temple)
    if (cuff) {
      const flow = earTuft(spin, s, A)
      for (let k = 0; k < 3; k += 1) dir[k] = mix(num(dir, k), num(flow, k), cuff)
      fur(point, X, V, length + 3.5 * cuff, dir, shade + 0.14 * cuff, tint)
      return
    }
  }
  if (h <= start) {
    fur(point, X, V, length, dir, shade, tint)
    return
  }
  const [root, bx, by, len, grow, tone, baseCoat] = breast(
    s * A + yaw - shoulderYaw, h, 1.1 * smooth(588, 624, h) + (st.straps ? 15 * bell((h - 493) / 47) : 0)
  )
  const loose = 4 * blend * (1 - blend)
  const transition = smooth(0, 1, t)
  const waist = st.waistTurn * sn * bell((h - 525) / 46) * smooth(0, 0.52, t) * (1 - transition)
  const droop = spin([-s * waist, (h - y) * side * (1 - blend), -st.droopOpen * loose * (1 - side)])
  const ruff = smooth(0, 0.44, t) * (st.dressed ? smooth(561, st.straps ? 439 : 494, h) : smooth(609, 526, h))
  const flow = spin([s * (0.12 + 0.26 * st.mane) * sn, 1, -0.22 - 0.43 * sn])
  for (let k = 0; k < 3; k += 1) {
    point[k] = mix(point[k] ?? 0, root[k] ?? 0, blend) + (droop[k] ?? 0)
    dir[k] = mix(mix(dir[k] ?? 0, grow[k] ?? 0, transition), flow[k] ?? 0, ruff)
    tint[k] = mix(tint[k] ?? 0, baseCoat[k] ?? 0, transition)
  }
  fur(point, mix(X, bx, transition), mix(V, h, transition) + transition * (by - h) * smooth(560, 594, h),
    mix(length, len, transition) + ruff * (8 + 3 * st.mane), dir, mix(shade, tone, transition) + loose * 0.09, tint)
}

function emitCachedSkinVertex(
  ctx: RigContext, st: SkinFrameState, tbl: SkinColumnTable, inv: SkinInvariant,
  tints: Float64Array, s: number, lower: boolean, i: number, idx: number
): void {
  const A = num(tbl.baseA, i)
  const sn = num(tbl.sinA, i)
  const cs = num(tbl.cosA, i)
  const h = num(inv.h, idx)
  const y = num(inv.y, idx)
  const t = num(st.dressed ? inv.t0 : inv.t1, idx)
  const blend = num(st.dressed ? inv.blend0 : inv.blend1, idx)
  const sweep = num(inv.sweep, idx)
  const length = num(inv.lenNoLip, idx) * (1 - st.lipFadeFactor * num(inv.lipFadeBase, idx))
  const dir: Vec3 = ctx.spin([s * sweep * cs, num(inv.dirY, idx), -0.24 - sweep * sn])
  const tint: Vec3 = [num(tints, idx * 3), num(tints, idx * 3 + 1), num(tints, idx * 3 + 2)]
  const point = ctx.face(s, A, y, lower, h - num(tbl.seam, i), num(inv.socket, idx), inv.sections[idx] as number[])
  emitSkinPoint(ctx, st, s, A, sn, h, num(tbl.start, i), num(tbl.side, i), t, blend, y, y, point, dir, tint, 512 + s * num(inv.U, idx) + num(inv.X, idx), length, num(inv.shade, idx))
}

function sculptDynamicSkinVertex(
  ctx: RigContext, st: SkinFrameState, tbl: SkinColumnTable, s: number,
  part: number, region: number, i: number, j: number, rawV: number
): void {
  const lower = region === 2
  const ends = st.dressed ? tbl.endDressed : tbl.endUndressed
  const v = lower ? j / tbl.jawRows : rawV
  const back = num(tbl.a, i) > PI / 2
  const eyeT = num(tbl.eyeT, i)
  let A = num(tbl.baseA, i)
  let sn = num(tbl.sinA, i)
  let cs = num(tbl.cosA, i)
  let xx = num(tbl.baseX, i)
  let side = num(tbl.side, i)
  let start = num(tbl.start, i)
  let span = num(tbl.span, i)
  let end = num(ends, i)
  let seam = num(tbl.seam, i)
  let rear = num(tbl.rear, i)
  if (part < 2 && region > 0) {
    const rMix = tbl.rowMix[region]
    const edgeX = part === 0 ? ctx.width * num(tbl.mouthSin, i) : xx + (ctx.width - 46) * num(tbl.edgeShift, i)
    A = Math.asin(mix(xx, edgeX, rMix ? num(rMix, j) : 0) / 180)
    sn = sin(A)
    cs = cos(A)
    xx = 180 * sn
    side = smooth(0.42, 1.26, A)
    const nape = smooth(1.03, 2.55, A)
    start = 541 - 106 * side - 103 * nape
    span = 12 + 59 * side
    end = mix(st.dressed ? 589 : 613, st.dressed ? 574 : 604, side)
    seam = back ? mix(lip180, 479, smooth(0, -0.75, cs)) : lip(xx)
    rear = smooth(0.74, -0.58, cs)
  }
  const edge = part === 1 ? ctx.lid(s, eyeT, region > 0) : part === 0 ? 370.6 : 359.4
  const base = part === 1 ? ctx.lid(s, eyeT, region > 0, true) : edge
  const h = region === 0 ? mix(232, edge, v) : !lower ? mix(edge, seam, v)
    : j <= tbl.jawRows ? mix(seam, 555, v) : mix(555, 624, (j - tbl.jawRows) / (tbl.neckRows - tbl.jawRows))
  const t = sat((h - start) / (end - start))
  const blend = smooth(0, 1, t + t * (1 - t) * (1 - side))
  const y = h <= start ? h : start + span * 0.5 * (1 - (1 - sat((h - start) / span)) ** 2)
  const V = region === 0 ? y + v * (base - edge) : lower ? y : y + mix(base - edge, 0, v)
  const section = profile(skull, V)
  const U = coatX(A, V, section)
  const socket = back ? 100 : Math.hypot(max(0, abs(xx - eyeX) - eyeW), y - edge)
  const nose = bell(xx / 38) * bell((V - 440) / 27)
  const lipFade = back ? 1 : 1 - st.lipFadeFactor * lipFadeAt(xx, y - seam)
  const length = (5.2 + 1.1 * bell((V - 426) / 50) + 1.95 * smooth(0.68, 0.26, cs)) * mix(0.11, 1, smooth(1, 13, socket)) * (1 - 0.98 * nose) * lipFade
  const sweep = 0.32 + 0.67 * bell((V - 409) / 72)
  const dir: Vec3 = ctx.spin([s * sweep * cs, 0.69 * Math.tanh((V - 350) / 48) + 0.34 * smooth(0.6, -0.7, cs), -0.24 - sweep * sn])
  const mark = sampleMarking(ctx.cat, s, U, V)
  const cheekMix = bell((V - 413) / 59)
  const markBlend = 0.67 * (1 - rear)
  const tint: Vec3 = [
    mix(mix(ctx.coat[0], ctx.cheek[0], cheekMix), num(mark, 0) / 255, markBlend),
    mix(mix(ctx.coat[1], ctx.cheek[1], cheekMix), num(mark, 1) / 255, markBlend),
    mix(mix(ctx.coat[2], ctx.cheek[2], cheekMix), num(mark, 2) / 255, markBlend)
  ]
  if (st.sideTabby) {
    const fall = smooth(0.54, 0.93, A) * smooth(1.95, 1.06, A)
    const dy = V - 386 + 50 * (A - 1)
    const bar = bell(dy / 11) + 0.82 * bell((dy - 41 - 8 * sin(5 * A)) / 12)
    const bib = smooth(410, 506, V) * smooth(1.37, 0.27, A)
    const bibRgb: Vec3 = [0.89, 0.76, 0.66]
    for (let k = 0; k < 3; k += 1) tint[k] = mix(num(tint, k) * (1 - 0.38 * fall * bar), num(bibRgb, k), bib)
  }
  const point = ctx.face(s, A, y, lower, h - seam, socket, y === V ? section : undefined)
  const X = 512 + s * U + 3 * bell(U / 130)
  const shade = mix(muzzleShade(U, V), 0.86, rear)
  emitSkinPoint(ctx, st, s, A, sn, h, start, side, t, blend, y, V, point, dir, tint, X, length, shade)
}

function sculptFaceSkin(ctx: RigContext, extra: [number, number][]): void {
  const { m, cat, q, turn, coat, cheek } = ctx
  const st: SkinFrameState = {
    dressed: q.neckwear !== 'none',
    straps: isPack(q.neckwear),
    temple: 1.5 + 0.28 * turn,
    lipFadeFactor: 0.92 - 0.82 * turn * (1 - q.open),
    mane: (cat.coat?.shagginess ?? 0) * (q.neckwear === 'none' ? 1 : 0.32),
    waistTurn: 21 - 17 * turn,
    droopOpen: 24 - 17 * q.open,
    sideTabby: Boolean(cat.side) && coat[0] > coat[2] * 1.5
  }
  const tables = skinTablesFor(m.detail)
  for (const s of [-1, 1]) {
    for (let part = 0; part < 4; part += 1) {
      const tbl = tables[part]
      if (!tbl) continue
      const stride = tbl.a.length
      for (let region = 0; region < 3; region += 1) {
        const lower = region === 2
        const inv = tbl.inv[region] ?? null
        const tints = inv ? skinTintsFor(cat, coat, cheek, m.detail, part, region, tbl, inv)[s < 0 ? 0 : 1] : null
        const first = m.count
        if (inv && tints) {
          m.grid(num(skinSteps, part), num(skinRegionRows, region), (_u, _rawV, i, j) => {
            emitCachedSkinVertex(ctx, st, tbl, inv, tints, s, lower, i, j * stride + i)
          }, s < 0)
        } else {
          m.grid(num(skinSteps, part), num(skinRegionRows, region), (_u, rawV, i, j) => {
            sculptDynamicSkinVertex(ctx, st, tbl, s, part, region, i, j, rawV)
          }, s < 0)
        }
        if (lower) extra.push([first + 6 * (stride - 1) * tbl.jawRows, m.count])
      }
    }
  }
}

function sculptEyes(ctx: RigContext): void {
  const { m, cat, q, head, lid, eyeZ, turn, yaw, pitch } = ctx
  const iris = rgb(cat.iris)
  for (const s of [-1, 1]) {
    const cornea = (t: number, v: number): Vec3 => {
      const x = eyeX + eyeW * t
      const y = mix(lid(s, t, false), lid(s, t, true), v)
      const rise = 7 * turn * (1 - t * t) * 4 * v * (1 - v) * (1 - sat(q.blink + (s < 0 ? q.blinkL : q.blinkR)))
      return [s * x, y, eyeZ(x, y) + 1.4 + rise]
    }
    if (q.blink + (s < 0 ? q.blinkL : q.blinkR) < 0.997) {
      m.grid(40, 24, (u, v) => {
        const [x, y, z] = cornea(-cos(PI * u), v)
        m.point(head([x, y, z]), [(x - s * eyeX + 4 * s) / 35, (y - 365) / 30], [...iris, 2],
          [q.gazeX - 0.31 * sin(yaw), q.gazeY - 0.28 * sin(pitch), 0.98 + q.pupil + 0.26 * q.hype + 0.15 * q.wow - 0.1 * q.sass, v])
      }, s < 0)
    }
    for (const low of [0, 1]) {
      m.tube((u) => {
        const [x, y, z] = cornea(-cos(PI * u), low)
        return head([x, y, z + 1])
      }, (u) => (low ? 1.65 : 3.45) * (0.45 + 0.55 * sin(PI * u)), col(low ? '#241e22' : '#0c0a10'), 40, 7)
    }
  }
}

export function sculpt(m: Mesh, cat: CatProfile, pose: Partial<AvatarPose>): Mesh {
  m.clear()
  const q: AvatarPose = { ...neutralPose, ...pose }
  if (q.soloDrone) return sculptSoloDrone(m, q)
  coverReaction(q)
  const { hype, wow, sass, open, round, spread } = q
  const shy = q.shy ?? 0
  const yawn = q.yawn ?? 0
  const fluffScale = min(1.5, max(0, q.fluffScale ?? 1))
  const S = cat.shape
  // Keep the nasal plane and pad roots on their original span.
  const padSpan = 43 + 5 * spread - 12 * round
  const width = 28 + 3 * spread - 7 * round + 4 * yawn
  const jaw = mandible(open, width, padSpan)
  const lift = 4.4 * open + 4 * hype + 1.2 * spread
  const { plushness = 0, shagginess = 0, bare = 0, sheen = 0 } = cat.coat ?? {}
  // The photographed outline includes the ruff. Allocate some of it to
  // hair, leaving an independently shaped skull beneath the groom.
  const breadth = min(24, max(-23, 39 * (cat.faceWidth / max(1, cat.eyeSpan) - 2.36))) - 11 * shagginess
  const cheekLift = 34 * ((S.cheekFullness ?? 0.5) - 0.5)
  const jowl = 38 * (0.5 - (S.taper ?? 0.5))
  const openness = min(1.12, max(0.8, S.eyeOpenness ?? 1))
  const hatOn = q.hat !== 'none' && !isFloating(q.hat)
  const mh = min(1.15, max(0.84, S.muzzleWidth / 1.055))
  const eh = hatOn ? 1 : min(1.48, max(0.58, S.earHeight / 0.61))
  const es = hatOn ? 1 : min(1.26, max(0.8, S.earSpread / 2.075))
  const yaw = q.yaw * rad
  const pitch = q.pitch * rad
  const roll = q.roll * rad
  const turn = smooth(0, 45, abs(q.yaw))
  const spin = rotate(yaw, pitch, roll)
  const move: Vec3 = [512 + q.follow * 1.45 + sin(yaw) * (35 + 57 * sin(yaw) ** 2), 392 - 33 * yawn - 14 * q.bounce - 6 * q.breath + 14 * wow - 8 * hype, 53 + 24 * hype + 32 * q.crane]
  const zoom = 1 + 0.042 * q.crane + 0.055 * hype - 0.035 * wow
  // Keep the worker layout intact. Rotation uses xyz, leaving w for
  // signed loft (negative for skin), shagginess and sheen respectively.
  m.frame = new Float32Array([
    ...spin([1, 0, 0]), plushness - bare, ...spin([0, 1, 0]), shagginess, ...spin([0, 0, 1]), sheen,
    ...move, zoom, 512, 512, 1, 0
  ])
  const head: Transform3 = ([x, y, z]) => add(move, scale(spin([x, y - 392, z]), zoom))
  const shoulderYaw = q.turn === undefined ? yaw * 0.23 + q.follow * rad * (isPack(q.neckwear) ? 0.62 : 0) : q.turn * rad
  const body: BodyTransform = ([x, y, z], mount = y, hover = false) => {
    const w = smooth(863, 462, mount)
    const k = w * (1 + 0.25 * q.breath)
    const hollow = turn * bell((mount - 537) / 78) * smooth(680, 605, mount)
    const v = rotate((hover ? yaw * 0.23 : shoulderYaw) * w, pitch * w * 0.23, roll * w * 0.24)([x * (1 - 0.12 * hollow), y - 616, z])
    return [512 + v[0] * (1 + k * 0.021 * q.breath) + k * (q.follow * 1.25 + sin(yaw) * 48) - sin(yaw) * hollow * 32,
      616 + v[1] - k * (14 * q.bounce + 8 * q.breath + 5 * hype + 12 * q.exclaim), v[2] + k * (hype * 26 + 7 * q.breath + q.crane * 31)]
  }
  const coat = rgb(cat.fur)
  const cheek = rgb(cat.cheek)
  const earTint = rgb(cat.innerEar)
  const white = rgb(cat.chest.color)
  const coatScale = cat.lengthScale * fluffScale * (1 - smooth(0.35, 0.8, bare))
  const fur: FurFn = (p, u, v, len, dir, shade = 1, tint = coat, material = 0) => {
    const length = len * coatScale
    m.point(p, [u, v], [tint[0], tint[1], tint[2], material], [dir[0] * length, dir[1] * length, dir[2] * length, shade])
  }
  const lid: LidFn = (s, t, lower, rest = false) => {
    const curve = pow(max(0, 1 - t * t), 0.58 + 0.45 * (1 - openness))
    const mid = 365 - 5.6 * t
    const blink = rest ? 0 : sat(q.blink + (s < 0 ? q.blinkL : q.blinkR))
    const extent = rest ? 1 : 1 + 0.29 * q.exclaim + 0.08 * hype + 0.3 * wow - 0.46 * sass + (s < 0 ? 0.07 : -0.06) * sass
    const angle = rest ? 0 : 4.5 * sass * (s + t) - q.brow * 4 - (lower ? 0 : 3.6 * shy)
    return mid + curve * mix((lower ? 28 : -28) * openness * extent + angle - (lower ? lift * (0.42 + 0.82 * hype) : 0), 6, blink)
  }
  const eyeZ = (x: number, y: number): number =>
    117 - 0.29 * (x - eyeX) - 0.12 * (y - 365) + sqrt(max(36, 53 ** 2 - (x - eyeX) ** 2 - (y - 365) ** 2)) + turn * (-7 - 0.20 * (x - eyeX) + 0.085 * (y - 365))
  const relief = (x: number, y: number, z: number, socket: number): number => {
    const cushion = pad(x, y)
    const line = lip(x)
    const brow = bell((x - 83) / 63) * bell((y - 321) / 27)
    z += 31 * brow + 23 * bell((x - 106) / 59) * bell((y - 412) / 33)
    z += 31 * bell(x / 50) * bell((y - 340) / 48) + 31 * bell(x / 45) * bell((y - 401) / 55)
    z += 44 * cushion + 22 * bell(x / 89) * bell((y - 480) / 46)
    if (y > 376 && x < 105) {
      const [depth = 0, curve = 0] = profile(muzzle, y)
      const front = depth - curve * x * x / (1 + 0.00022 * x * x) + 14 * cushion - 8 * bell(x / 9) * bell((y - 471) / 19) - 6 * bell((y - line) / 5)
      z = mix(z, front, smooth(376, 412, y) * smooth(105, 47, x))
    }
    if (turn && x < 118) {
      const [depth = 0, curve = 0] = profile(sagittal, y)
      const bridge = depth - curve * x * x / (1 + 0.00012 * x * x) + 9 * cushion - 3 * bell(x / 10) * bell((y - 470) / 14)
      z = mix(z, bridge, turn * smooth(118, 42, x) * smooth(232, 268, y))
    }
    const underPad = smooth(468, 485, y)
    const padFold = (38 + turn * 42) * smooth(0.25, 1, x / padSpan) * smooth(111, 60, x)
    // Draw the corner back along the mandible independently of the lip span.
    const recess = 18 + turn * (97 - 26 * open + 10 * smooth(26, 52, x))
    // Keep the arch forward around the canines, with the same endpoint at the corner.
    const fold = x / width
    const corner = recess * smooth(0.42, 1.05, fold - 0.55 * turn * fold * max(0, 1 - fold)) * smooth(121, 61, x)
    z -= open * mix(padFold, corner, underPad) * bell((y - line - 2) / 23)
    if (socket >= 22) return z
    return mix(z, eyeZ(x, y) + 1.4 + 4.3 * sin(PI * sat(socket / 16)), smooth(22, 3, socket))
  }
  const face: FaceFn = (s, a, y, lower, l = y - lip(180 * sin(a)), socket = 100, section = profile(skull, y)) => {
    const [w = 0, d = 0, rear = 0, nape = 0] = section
    const sn = sin(a)
    const cs = cos(a)
    const x = w * sn + (cs > 0 ? (180 - w) * sn * smooth(0.92, 0.66, sn) * smooth(258, 307, y) * smooth(549, 513, y) : 0)
    let z = (cs > 0 ? d : mix(rear, nape, turn)) * cs
    if (cs > 0) z = mix(z, relief(x, y, z, socket), smooth(0.02, 0.35, cs))
    const influence = smooth(0, 18, socket) * smooth(98, 45, x) * bell((y - 480) / 42) * max(0, cs)
    // Hold the sockets and nasal bridge still. Fade to the fitted crown and
    // the lower jaw before joining the neck. Work in head space before yaw.
    const lowerFace = smooth(370, 490, y)
    const lateral = smooth(116 - 70 * lowerFace, 189 - 30 * lowerFace, x)
    const crown = smooth(hatOn ? 300 : 236, 373, y)
    const temple = q.glasses === 'none' ? 1 : 1 - 0.86 * bell((y - 354) / 51)
    const arch = 8 * bare * bell((y - 385) / 38)
    const fullness = breadth + arch + cheekLift * bell((y - 415) / 66) + jowl * lowerFace
    const contour = lateral * crown * temple
    const chin = smooth(395, 505, y) * smooth(45, 135, x) * max(0, cs)
    let X = x * (1 + influence * (mh - 1 + 0.028 * spread - 0.066 * round)) + contour * fullness
    z -= chin * (5 * bare + max(0, -jowl))
    z += (0.36 * cheekLift + 0.23 * jowl) * bell((y - 439) / 51) * smooth(72, 131, x) * max(0, cs)
    z += influence * (round * 8 + open * 2) * smooth(506, 481, y)
    const by = bell((y - 322) / 22) * bell((x - 87) / 54) * smooth(0, 22, socket)
    let Y = y + by * (sass * (s * 8 - (x - 86) * 0.24) - wow * 10 - hype * 5 - q.brow * 7)
    Y += (contour * lowerFace * 0.5 + 0.64 * chin) * jowl
    Y -= smooth(465, 555, y) * smooth(183, -21, z) * 16
    Y += turn * smooth(468, 555, y) * (27 * smooth(106, -109, z) - 13 * bell((z - 83) / 68) - 10 * smooth(25, 145, z))
    if (cs > 0) {
      const up = lift * smooth(0, 22, socket) * smooth(506, 481, y) * (0.95 * pad(x, y) + 0.48 * bell((x - 77) / 46) * bell((y - 442) / 39))
      Y -= up
      z += up * 0.57
      const bow = 4 * smooth(15, 32, x) * smooth(71, 35, x) + 2 * yawn * bell((x - 16) / 12)
      Y -= bow * smooth(-20, 0, l) * smooth(28, 0, l)
      // Round the whisker beds forward, rolling their outer halves past the
      // corners. Leave the tooth row clear as the jaw opens or turns.
      const padRoll = smooth(-59, -17, l) * smooth(86, 42, x)
      const dome = smooth(4, 34, x) * padRoll
      const scallop = 8 * smooth(2, 26, x) * smooth(62, 29, x)
      const flank = 17 * smooth(width * (0.72 + 0.28 * turn), width + 12, x)
      const drop = mix(scallop, flank, open + turn * (1 - open)) * smooth(26, 0, l)
      Y += mix(drop * padRoll, (16 - 6 * turn) * dome, smooth(0, -22, l))
      const swell = dome * smooth(0, -14, l)
      X += 6 * swell
      z += (20 - 12 * turn) * swell
      // Contract across the jaw, keeping the sagittal curve and hinge depth.
      const taper = 0.10 * smooth(-18, 0, l) + 0.31 * smooth(0, 33, l)
      X *= 1 - mix(taper, 0.12 * smooth(0, 42, l), turn) * smooth(151, 58, x) * smooth(0.1, 0.52, cs)
      if (lower) z -= 10 * turn * open * smooth(width, 15, x) * smooth(15, 0, l)
      if (open && l > -62) [Y, z] = jaw(x, Y, z, l, lower)
    }
    return head([s * X, Y, z])
  }
  const breast = createBreastSampler(cat, q, body, jaw, spin, coat, white)
  const ctx: RigContext = {
    m, cat, q, width, lift, turn, yaw, shoulderYaw, pitch, spin, head, body, fur, breast, jaw, lid, eyeZ, face,
    coat, cheek, earTint, white, eh, es, hatOn
  }
  const extra = sculptTorsoAndArms(ctx)
  const earStart = sculptEars(ctx)
  sculptFaceSkin(ctx, extra)
  m.fur = m.count
  if (q.desk === 'gaming') peripherals(m, q)
  sculptEyes(ctx)
  const surface = sculptMouthAndNose(ctx)
  outfit(m, q, head, body, surface, false)
  m.opaque = m.count
  comb(m, cat.density * fluffScale, extra, cat.coat)
  outfit(m, q, head, body, surface, true)
  sculptWhiskersAndFurnishings(ctx, earStart, cat.lengthScale * fluffScale)
  return m
}
