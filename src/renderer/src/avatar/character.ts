import { paws, peripherals } from './desk'
import { sin, cos, sqrt, abs, max, min, pow, PI, tau, rad, mix, sat, smooth, bell, rgb, rotate, profile, num, cell, type Mesh } from './mesh'
import { avatarItemFit } from '@shared/avatar-items'
import { coverReaction } from './direction'
import { jawFringe, mandible } from './articulation'
import { comb } from './groom'
import { outfit, sculptSoloDrone } from './outfit'
import { createBreastSampler, type BreastFn } from './breast'
import { browBare, hatFrame, isFloating, isPack, patchesEye, tucksEars } from './fit'
import { sculptMouthAndNose } from './mouth'
import { coatX, earCollar, earTuft, sampleMarking, sculptEars, sculptWhiskersAndFurnishings } from './furnishings'
import { lip, lipFadeAt, muzzleShade, neutralPose, skull } from './profiles'
import { eyeRest, eyeTurn, eyeW, eyeX, FACE_TERMS, faceAt, facePoint, faceRest, type FacePose } from './face'
import { lip180, skinRegionRows, skinSteps, skinTablesFor, skinTintsFor, type SkinColumnTable, type SkinInvariant } from './skin-cache'
import { finishComedyFrame } from './stage-view'
import type { AvatarPose, BodyTransform, CatProfile, Transform3, Vec2, Vec3, Vec4 } from './types'

export { neutralPose } from './profiles'

const col = (s: string, type = 1): Vec4 => [...rgb(s), type]

type FurFn = (p: Vec3, u: number, v: number, len: number, dir: Vec3, shade?: number, tint?: Vec3, material?: number) => void
type LidFn = (s: number, t: number, lower: boolean, rest?: boolean) => number
type FaceFn = (s: number, a: number, y: number, lower: boolean, l?: number, socket?: number, section?: number[], sn?: number, cs?: number) => Vec3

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
  /** The frame's inputs of face(), for the cached skin patches' terms (facePoint). */
  facePose: FacePose
  coat: Vec3
  cheek: Vec3
  earTint: Vec3
  white: Vec3
  eh: number
  es: number
  hatOn: boolean
  /** The worn hat folds the ears down. */
  tuck: boolean
  /** Fur length factor that fur() applies (coat length, fluff and bareness). */
  coatScale: number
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

// These closed crowns sit as low as brimmed hats but keep their own ear tuck and motion.
const lowCrowns = new Set<AvatarPose['hat']>([
  'santa', 'school-apprentice-hat', 'school-star-chart-hat', 'school-night-study-cap',
  'school-cloud-tip-hat', 'school-quill-beret', 'school-inkblot-beret'
])

interface SkinFrameState {
  dressed: boolean
  straps: boolean
  temple: number
  lipFadeFactor: number
  mane: number
  waistTurn: number
  droopOpen: number
  sideTabby: boolean
  pressCrown: boolean
  /** The eye part's lid line per column, lid(s, eyeT, lower) and its rest, filled for the side and region being sculpted:
   * it is the same on every row. */
  lid: Float64Array
  restLid: Float64Array
}

function emitSkinPoint(
  ctx: RigContext, st: SkinFrameState, s: number, A: number, sn: number,
  h: number, start: number, side: number, t: number, blend: number, y: number, V: number,
  point: Vec3, dir: Vec3, tint: Vec3, X: number, length: number, shade: number
): void {
  const { yaw, shoulderYaw, spin, fur, breast, hatOn } = ctx
  // Fur pressed flat under the band eases back to full length by the temples and the brow.
  if (st.pressCrown) length *= mix(0.35, 1, smooth(244, 274, h))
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
  const sample = breast(s * A + yaw - shoulderYaw, h, 1.1 * smooth(588, 624, h) + (st.straps ? 15 * bell((h - 493) / 47) : 0))
  const root = sample[0]
  const bx = sample[1]
  const by = sample[2]
  const len = sample[3]
  const grow = sample[4]
  const tone = sample[5]
  const baseCoat = sample[6]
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
  const A = cell(tbl.baseA, i)
  const sn = cell(tbl.sinA, i)
  const cs = cell(tbl.cosA, i)
  const h = cell(inv.h, idx)
  const y = cell(inv.y, idx)
  const t = cell(st.dressed ? inv.t0 : inv.t1, idx)
  const blend = cell(st.dressed ? inv.blend0 : inv.blend1, idx)
  const sweep = cell(inv.sweep, idx)
  const length = cell(inv.lenNoLip, idx) * (1 - st.lipFadeFactor * cell(inv.lipFadeBase, idx))
  const dir: Vec3 = ctx.spin([s * sweep * cs, cell(inv.dirY, idx), -0.24 - sweep * sn])
  const tint: Vec3 = [cell(tints, idx * 3), cell(tints, idx * 3 + 1), cell(tints, idx * 3 + 2)]
  const point = facePoint(ctx.facePose, s, lower, inv.face, idx * FACE_TERMS)
  emitSkinPoint(ctx, st, s, A, sn, h, cell(tbl.start, i), cell(tbl.side, i), t, blend, y, y, point, dir, tint,
    512 + s * cell(inv.U, idx) + cell(inv.X, idx), length, cell(inv.shade, idx))
}

// Slots of an animated skin vertex's side-independent terms (dynamicRest), its faceRest() terms last.
const DA = 0, DSN = 1, DCS = 2, DH = 3, DSTART = 4, DSIDE = 5, DT = 6, DBLEND = 7, DY = 8, DV = 9, DU = 10, DLENGTH = 11,
  DSWEEP = 12, DDIR_Y = 13, DCHEEK = 14, DMARK = 15, DTABBY = 16, DBIB = 17, DX = 18, DSHADE = 19, DFACE = 20
const DYN_TERMS = DFACE + FACE_TERMS

/** The terms of an animated skin vertex that do not depend on the side: the left side writes them, and the right side
 * reads them back when its inputs (the frame's mouth width and lid line) are the same. */
function dynamicRest(
  ctx: RigContext, st: SkinFrameState, tbl: SkinColumnTable, part: number, region: number, i: number, j: number, rawV: number,
  out: Float64Array, o: number
): void {
  const lower = region === 2
  const ends = st.dressed ? tbl.endDressed : tbl.endUndressed
  const v = lower ? j / tbl.jawRows : rawV
  const back = cell(tbl.a, i) > PI / 2
  let A = cell(tbl.baseA, i)
  let sn = cell(tbl.sinA, i)
  let cs = cell(tbl.cosA, i)
  let xx = cell(tbl.baseX, i)
  let side = cell(tbl.side, i)
  let start = cell(tbl.start, i)
  let span = cell(tbl.span, i)
  let end = cell(ends, i)
  let seam = cell(tbl.seam, i)
  let rear = cell(tbl.rear, i)
  if (part < 2 && region > 0) {
    const rMix = tbl.rowMix[region]
    const edgeX = part === 0 ? ctx.width * cell(tbl.mouthSin, i) : xx + (ctx.width - 46) * cell(tbl.edgeShift, i)
    A = Math.asin(mix(xx, edgeX, rMix ? cell(rMix, j) : 0) / 180)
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
  const edge = part === 1 ? cell(st.lid, i) : part === 0 ? 370.6 : 359.4
  const base = part === 1 ? cell(st.restLid, i) : edge
  const h = region === 0 ? mix(232, edge, v) : !lower ? mix(edge, seam, v)
    : j <= tbl.jawRows ? mix(seam, 555, v) : mix(555, 624, (j - tbl.jawRows) / (tbl.neckRows - tbl.jawRows))
  const t = sat((h - start) / (end - start))
  const y = h <= start ? h : start + span * 0.5 * (1 - (1 - sat((h - start) / span)) ** 2)
  const V = region === 0 ? y + v * (base - edge) : lower ? y : y + mix(base - edge, 0, v)
  const section = profile(skull, V)
  const U = coatX(A, V, section)
  const socket = back ? 100 : Math.hypot(max(0, abs(xx - eyeX) - eyeW), y - edge)
  const nose = bell(xx / 38) * bell((V - 440) / 27)
  const lipFade = back ? 1 : 1 - st.lipFadeFactor * lipFadeAt(xx, y - seam)
  const length = (5.2 + 1.1 * bell((V - 426) / 50) + 1.95 * smooth(0.68, 0.26, cs)) * mix(0.11, 1, smooth(1, 13, socket)) * (1 - 0.98 * nose) * lipFade
  out[o + DA] = A
  out[o + DSN] = sn
  out[o + DCS] = cs
  out[o + DH] = h
  out[o + DSTART] = start
  out[o + DSIDE] = side
  out[o + DT] = t
  out[o + DBLEND] = smooth(0, 1, t + t * (1 - t) * (1 - side))
  out[o + DY] = y
  out[o + DV] = V
  out[o + DU] = U
  out[o + DLENGTH] = length
  out[o + DSWEEP] = 0.32 + 0.67 * bell((V - 409) / 72)
  out[o + DDIR_Y] = 0.69 * Math.tanh((V - 350) / 48) + 0.34 * smooth(0.6, -0.7, cs)
  out[o + DCHEEK] = bell((V - 413) / 59)
  out[o + DMARK] = 0.67 * (1 - rear)
  if (st.sideTabby) {
    const fall = smooth(0.54, 0.93, A) * smooth(1.95, 1.06, A)
    const dy = V - 386 + 50 * (A - 1)
    const bar = bell(dy / 11) + 0.82 * bell((dy - 41 - 8 * sin(5 * A)) / 12)
    out[o + DTABBY] = 1 - 0.38 * fall * bar
    out[o + DBIB] = smooth(410, 506, V) * smooth(1.37, 0.27, A)
  }
  faceRest(y, h - seam, socket, y === V ? section : profile(skull, y), sn, cs, out, o + DFACE)
  out[o + DX] = 3 * bell(U / 130)
  out[o + DSHADE] = mix(muzzleShade(U, V), 0.86, rear)
}

function emitDynamicSkinVertex(ctx: RigContext, st: SkinFrameState, s: number, lower: boolean, r: Float64Array, o: number): void {
  const A = cell(r, o + DA)
  const sn = cell(r, o + DSN)
  const cs = cell(r, o + DCS)
  const V = cell(r, o + DV)
  const U = cell(r, o + DU)
  const sweep = cell(r, o + DSWEEP)
  const dir: Vec3 = ctx.spin([s * sweep * cs, cell(r, o + DDIR_Y), -0.24 - sweep * sn])
  const mark = sampleMarking(ctx.cat, s, U, V)
  const cheekMix = cell(r, o + DCHEEK)
  const markBlend = cell(r, o + DMARK)
  const tint: Vec3 = [
    mix(mix(ctx.coat[0], ctx.cheek[0], cheekMix), num(mark, 0) / 255, markBlend),
    mix(mix(ctx.coat[1], ctx.cheek[1], cheekMix), num(mark, 1) / 255, markBlend),
    mix(mix(ctx.coat[2], ctx.cheek[2], cheekMix), num(mark, 2) / 255, markBlend)
  ]
  if (st.sideTabby) {
    const bibRgb: Vec3 = [0.89, 0.76, 0.66]
    for (let k = 0; k < 3; k += 1) tint[k] = mix(num(tint, k) * cell(r, o + DTABBY), num(bibRgb, k), cell(r, o + DBIB))
  }
  const point = facePoint(ctx.facePose, s, lower, r, o + DFACE)
  emitSkinPoint(ctx, st, s, A, sn, cell(r, o + DH), cell(r, o + DSTART), cell(r, o + DSIDE), cell(r, o + DT), cell(r, o + DBLEND),
    cell(r, o + DY), V, point, dir, tint, 512 + s * U + cell(r, o + DX), cell(r, o + DLENGTH), cell(r, o + DSHADE))
}

// The animated patches' side-independent terms, one buffer per patch, reused from frame to frame and grown with the
// detail: the left side of a frame writes every vertex before the right side reads any (sculptFaceSkin).
const dynamicTerms: Float64Array[] = []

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
    sideTabby: Boolean(cat.side) && coat[0] > coat[2] * 1.5,
    pressCrown: avatarItemFit(q.hat) === 'brim' || lowCrowns.has(q.hat),
    lid: new Float64Array(skinSteps[1] + 1),
    restLid: new Float64Array(skinSteps[1] + 1)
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
        const from = m.n
        // The right side reuses the left side's terms when its lid line is the same: the mouth width and the rest lid
        // are the same on both sides.
        let mirrored = s > 0
        if (part === 1) {
          for (let i = 0; i < stride; i += 1) {
            const lid = ctx.lid(s, cell(tbl.eyeT, i), region > 0)
            if (s > 0 && !Object.is(lid, ctx.lid(-s, cell(tbl.eyeT, i), region > 0))) mirrored = false
            st.lid[i] = lid
            st.restLid[i] = ctx.lid(s, cell(tbl.eyeT, i), region > 0, true)
          }
        }
        if (inv && tints) {
          m.grid(num(skinSteps, part), num(skinRegionRows, region), (_u, _rawV, i, j) => {
            emitCachedSkinVertex(ctx, st, tbl, inv, tints, s, lower, i, j * stride + i)
          }, s < 0)
        } else {
          const patch = part * 3 + region
          const size = stride * (tbl.rowMix[region]?.length ?? 1) * DYN_TERMS
          let terms = dynamicTerms[patch]
          if (!terms || terms.length < size) dynamicTerms[patch] = terms = new Float64Array(size)
          const r = terms
          m.grid(num(skinSteps, part), num(skinRegionRows, region), (_u, rawV, i, j) => {
            const o = (j * stride + i) * DYN_TERMS
            if (!mirrored) dynamicRest(ctx, st, tbl, part, region, i, j, rawV, r, o)
            emitDynamicSkinVertex(ctx, st, s, lower, r, o)
          }, s < 0)
        }
        if (lower) {
          extra.push([first + 6 * (stride - 1) * tbl.jawRows, m.count])
          jawFringe(m, from, s, ctx.spin, q.open, ctx.coatScale)
        }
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
  if (patchesEye(q.glasses)) q.blinkR = 1
  const { hype, wow, sass, open, round, spread } = q
  const shy = q.shy ?? 0
  // Lid slant and brow ridge follow brow up to +-0.6, past which the lid would leave the eyeball.
  const browLift = min(0.6, max(-0.6, q.brow))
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
  const tuck = tucksEars(q.hat)
  const eh = tuck ? 1 : min(1.48, max(0.58, S.earHeight / 0.61))
  const es = tuck ? 1 : min(1.26, max(0.8, S.earSpread / 2.075))
  const yaw = q.yaw * rad
  const pitch = q.pitch * rad
  const roll = q.roll * rad
  const turn = smooth(0, 45, abs(q.yaw))
  const spin = rotate(yaw, pitch, roll)
  const move: Vec3 = [
    512 + q.follow * 1.45 + sin(yaw) * (35 + 57 * sin(yaw) ** 2),
    392 - 33 * yawn - 14 * q.bounce - 6 * q.breath + 14 * wow - 8 * hype,
    53 + 24 * hype + 32 * q.crane
  ]
  const zoom = 1 + 0.042 * q.crane + 0.055 * hype - 0.035 * wow
  // Keep the worker layout intact. Rotation uses xyz, leaving w for
  // signed loft (negative for skin), shagginess and sheen respectively.
  m.frame = new Float32Array([
    ...spin([1, 0, 0]), plushness - bare, ...spin([0, 1, 0]), shagginess, ...spin([0, 0, 1]), sheen,
    ...move, zoom, 512, 512, 1, 0
  ])
  const head: Transform3 = (p) => {
    const r = spin([p[0], p[1] - 392, p[2]])
    return [move[0] + r[0] * zoom, move[1] + r[1] * zoom, move[2] + r[2] * zoom]
  }
  // Contact-shade proxies: the skull and jaw, and the band of any worn hat over the brow, which tilts and lifts with it.
  m.occlude(head([0, 300, -40]), head([0, 420, 30]), 140 * zoom)
  if (hatOn) {
    const hat = hatFrame({ q, head })
    m.occlude(hat([-120, 285, 160]), hat([120, 285, 160]), 34 * zoom, 0.8)
  }
  const shoulderYaw = q.turn === undefined ? yaw * 0.23 + q.follow * rad * (isPack(q.neckwear) ? 0.62 : 0) : q.turn * rad
  // The bend of the body depends on the mount height and hover alone: a run of calls at one height (a torso row) reuses it.
  let mounted = NaN
  let hovered = false
  let w = 0
  let k = 0
  let hollow = 0
  let bend: Transform3 = spin
  const body: BodyTransform = (p, mount = p[1], hover = false) => {
    if (mount !== mounted || hover !== hovered) {
      mounted = mount
      hovered = hover
      w = smooth(863, 462, mount)
      k = w * (1 + 0.25 * q.breath)
      hollow = turn * bell((mount - 537) / 78) * smooth(680, 605, mount)
      bend = rotate((hover ? yaw * 0.23 : shoulderYaw) * w, pitch * w * 0.23, roll * w * 0.24)
    }
    const v = bend([p[0] * (1 - 0.12 * hollow), p[1] - 616, p[2]])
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
    const angle = rest ? 0 : 4.5 * sass * (s + t) - (lower ? 0 : 3.6 * shy)
    const open = mid + curve * ((lower ? 28 : -28) * openness * extent + angle - (lower ? lift * (0.42 + 0.82 * hype) : 0))
    // brow slants the upper lid (inner corner t = -1 most): knitted it hoods the inner corner; raised it opens the eye
    // only up to the iris top (cornea st radius 0.95, sculptEyes), past which the cornea shows a dark band. What wow and
    // exclaim already opened is kept.
    const slant = rest ? 0 : (lower ? 4 : 22 - 12 * t) * browLift * curve
    const top = 365 - 28.5 * sqrt(max(0, 1 - ((eyeW * t + 4) / 33.25) ** 2))
    const y = lower || browLift <= 0 ? open - slant : max(min(open, top), open - slant)
    return mix(y, mid + 6 * curve, blink)
  }
  const eyeZ = (x: number, y: number): number => eyeRest(x, y) + turn * eyeTurn(x, y)
  const facePose: FacePose = {
    turn, sass, wow, hype, browLift, open, spread, round, yawn, lift, width, padSpan,
    bare, breadth, cheekLift, jowl, mh, hatOn, bareBrow: browBare(q.glasses), jaw, head
  }
  const face: FaceFn = (s, a, y, lower, l = y - lip(180 * sin(a)), socket = 100, section = profile(skull, y), sn = sin(a), cs = cos(a)) =>
    faceAt(facePose, s, y, lower, l, socket, section, sn, cs)
  const breast = createBreastSampler(cat, q, body, jaw, spin, coat, white)
  const ctx: RigContext = {
    m, cat, q, width, lift, turn, yaw, shoulderYaw, pitch, spin, head, body, fur, breast, jaw, lid, eyeZ, face, facePose,
    coat, cheek, earTint, white, eh, es, hatOn, tuck, coatScale
  }
  const headRanges: [number, number][] = []
  const extra = sculptTorsoAndArms(ctx)
  const earStart = sculptEars(ctx)
  sculptFaceSkin(ctx, extra)
  headRanges.push([earStart, m.n])
  m.fur = m.count
  peripherals(m, q)
  sculptEyes(ctx)
  const surface = sculptMouthAndNose(ctx)
  outfit(m, q, head, body, surface, false, headRanges)
  m.opaque = m.count
  const guardStart = m.n
  comb(m, cat.density * fluffScale, extra, cat.coat)
  const guardEnd = m.n
  outfit(m, q, head, body, surface, true, headRanges)
  sculptWhiskersAndFurnishings(ctx, earStart, cat.lengthScale * fluffScale)
  finishComedyFrame(ctx, headRanges, [guardStart, guardEnd])
  return m
}
