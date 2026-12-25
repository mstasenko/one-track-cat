import { abs, add, bell, cell, cos, elem, gridCount, max, mix, num, PI, profile, sat, sin, smooth, tau, type Mesh } from './mesh'
import { ear, exposedEar, lip, skull } from './profiles'
import { FACE_TERMS, facePoint, faceRest } from './face'
import { avatarItemFit } from '@shared/avatar-items'
import { browBare, isFittedHat } from './fit'
import type { RigContext } from './character'
import type { CatProfile, Transform3, Vec3 } from './types'

export const earFilletStart = (side: number, c: number): number => 0.37 + 0.13 * side - 0.035 * c

export function coatX(a: number, v: number, section = profile(skull, v)): number {
  const w = section[0] ?? 0
  const sn = sin(a)
  return sn * (w + (a > PI / 2 ? 0 : (180 - w) * smooth(0.92, 0.66, sn) * smooth(258, 307, v) * smooth(549, 513, v)))
}

export function earCollar(a: number, h: number, temple: number): number {
  return smooth(1.48, 0.74, Math.hypot((a - temple) / 0.96, (h - 284) / 69)) * smooth(0.36, 0.96, a) * smooth(234, 270, h) * smooth(332, 301, h)
}

export function earTuft(spin: Transform3, s: number, a: number): Vec3 {
  return spin([s * (0.39 + 0.1 * cos(a)), -0.76, -0.24 - 0.2 * sin(a)])
}

export function sampleMarking(cat: CatProfile, s: number, u: number, v: number): number[] {
  const fallbackRow: number[][] = []
  const fallbackMark: number[] = [0, 0, 0]
  const row = elem(cat.markings, Math.round(sat(((v - 365) / 164 + 0.5) / 1.4) * 14), fallbackRow)
  return elem(row, Math.round(sat(0.5 + s * u / 328) * 20), fallbackMark)
}

/** How the worn hat and the cat fit the ears: everything of an ear grid vertex that no pose moves depends on these. */
interface EarFit {
  tucked: boolean
  fold: number
  flare: number
  brim: boolean
  pinch: number
}

// Slots of an ear grid vertex's rest terms (earRest).
const EX = 0, EXX = 1, EY = 2, EZ = 3, ESWEEP = 4, ETURN_Z = 5, EK = 6, EMIX = 7, EBEND = 8, EFOLDED_Y = 9, EBEND_X = 10,
  EBEND_Z = 11, ELENGTH = 12, ESHADE = 13, ET = 14, ERADIUS = 15, EBLEND = 16, ESIDE = 17, EC = 18, EBASE = 19, EPLUME = 20,
  EFLOW = 21
const EAR_TERMS = 22

function earRest(u: number, rawV: number, e: EarFit, out: Float64Array, o: number): void {
  const { tucked, fold } = e
  const a = tau * (u - 0.5)
  const side = sin(a)
  const c = cos(a)
  const start = earFilletStart(side, c)
  const t = tucked ? 0 : sat((rawV - start) / (1 - start))
  let v = rawV - (1 - start) * t * t * (0.74 - 0.19 * side)
  const ring = profile(tucked ? ear : exposedEar, v)
  const center = ring[0] ?? 0
  const w = ring[1] ?? 0
  const depth = ring[2] ?? 0
  // Round the tip after sizing the rings. Keep height and pose weights in sync (v14).
  if (!tucked) v *= 1 - 0.55 * bell(v / 0.043)
  const tuck = tucked ? smooth(0.93, 0.55, v) : 0
  const x = center + w * side + tuck * (11 - 0.28 * w * side + e.pinch * smooth(0, -0.95, side) * smooth(0, 47, w))
  const front = max(c, 0)
  const bowl = front ** 3 * smooth(0.9, 0.47, v)
  const wall = tucked ? 1.12 * c - 1.32 * bowl - 0.61 * side : 0.88 * c - 1.09 * bowl - 0.55 * side
  const k = (1 - v) ** 1.15 * (1 - 0.32 * tuck)
  const velvet = smooth(0.38, 0.79, front) * smooth(0.82, 0.49, v)
  const bend = fold * smooth(0.86, 0.48, v)
  out[o + EX] = x
  out[o + EXX] = x + w * side * e.flare * smooth(0.85, 0.43, v)
  out[o + EY] = 145 + 194 * v
  out[o + EZ] = depth + w * wall - tuck * (e.brim ? 69 : 54)
  out[o + ESWEEP] = 1 - 0.8 * tuck
  out[o + ETURN_Z] = -44 + 18 * v + w * (0.12 * c - 0.10 * bowl)
  out[o + EK] = k
  out[o + EMIX] = velvet * (1 - 0.54 * bowl) * (1 - 0.87 * fold)
  out[o + EBEND] = bend
  out[o + EFOLDED_Y] = 211 + 92 * v + 88 * (1 - v) ** 5 + (17 * side - 12 * c) * sin(PI * v)
  out[o + EBEND_X] = bend * (2 - 29 * k)
  out[o + EBEND_Z] = bend * (51 + 36 * k)
  out[o + ELENGTH] = 4.6 * mix(smooth(0.52, 0.29, front), 1, fold)
  out[o + ESHADE] = 0.92 + 0.31 * velvet * (1 - fold) + fold * 0.19
  out[o + ET] = t
  out[o + ERADIUS] = 0.3 + 0.77 * t
  out[o + EBLEND] = smooth(0.025, 0.8, t)
  out[o + ESIDE] = side
  out[o + EC] = c
  out[o + EBASE] = smooth(0.16, 0.68, t)
  out[o + EPLUME] = front * front * bell((t - 0.52) / 0.22)
  out[o + EFLOW] = smooth(0, 0.59, t)
}

// Slots of a root ring vertex's terms that depend on the head turn alone (earRoot), its faceRest() terms last.
const ROOT_A = 0, ROOT_H = 1, ROOT_SIN = 2, ROOT_COS = 3, ROOT_RUFF = 4, ROOT_U = 5, ROOT_REAR = 6, ROOT_X = 7, ROOT_FACE = 8
const ROOT_TERMS = ROOT_FACE + FACE_TERMS

/** Where a root ring vertex meets the skull at this head turn, and what the skull gives it there (both ears alike). */
function earRoot(rest: Float64Array, o: number, turn: number, temple: number, out: Float64Array, r: number): void {
  const radius = cell(rest, o + ERADIUS)
  const side = cell(rest, o + ESIDE)
  const c = cell(rest, o + EC)
  const A = temple + radius * ((0.39 - 0.12 * turn) * side - (0.72 + 0.08 * turn) * c)
  const h = 284 + radius * (49 * side - (3 + 14 * turn) * c)
  const sn = sin(A)
  const cs = cos(A)
  const section = profile(skull, h)
  // face(s, A, h, false) with its defaults: the lip-line offset, no eye socket, the skull section at h.
  faceRest(h, h - lip(180 * sn), 100, section, sn, cs, out, r + ROOT_FACE)
  const U = coatX(A, h, section)
  out[r + ROOT_A] = A
  out[r + ROOT_H] = h
  out[r + ROOT_SIN] = sn
  out[r + ROOT_COS] = cs
  out[r + ROOT_RUFF] = earCollar(A, h, temple)
  out[r + ROOT_U] = U
  out[r + ROOT_REAR] = smooth(0.74, -0.58, cs)
  out[r + ROOT_X] = 3 * bell(U / 130)
}

/** One ear grid's cached terms: rest from earRest, and root from earRoot at the head turn `turn` (NaN: not filled). */
interface EarTerms {
  rest: Float64Array
  root: Float64Array
  turn: number
}

const earTermCache = new WeakMap<CatProfile, Map<string, EarTerms>>()

/** The rest terms of every vertex of one ear grid (both ears share them). They depend on the detail, which sets the grid,
 * and on the fit, which comes from the cat and the hat alone: keyed by the cat, the detail and the hat, at most 8 per cat.
 * The root terms beside them also depend on the head turn, which sculptEars checks each frame. */
function earTermsFor(cat: CatProfile, detail: number, hat: string, e: EarFit): EarTerms {
  const key = `${detail < 1 ? detail : 1}|${hat}`
  let byLook = earTermCache.get(cat)
  if (!byLook) {
    byLook = new Map()
    earTermCache.set(cat, byLook)
  }
  const hit = byLook.get(key)
  if (hit) return hit
  const nx = gridCount(74, detail)
  const ny = gridCount(46, detail)
  const rest = new Float64Array((nx + 1) * (ny + 1) * EAR_TERMS)
  for (let j = 0; j <= ny; j += 1) {
    for (let i = 0; i <= nx; i += 1) earRest(i / nx, j / ny, e, rest, (j * (nx + 1) + i) * EAR_TERMS)
  }
  const terms: EarTerms = { rest, root: new Float64Array((nx + 1) * (ny + 1) * ROOT_TERMS), turn: Number.NaN }
  if (byLook.size >= 8) byLook.clear()
  byLook.set(key, terms)
  return terms
}

export function sculptEars(ctx: RigContext): number {
  const { m, cat, q, head, facePose, fur, spin, coat, earTint, turn, eh, es, tuck: tucked } = ctx
  // Bend only the free pinna, retaining the fitted root and hat clearance.
  const fold = tucked ? 0 : cat.shape.fold ?? smooth(0.24, 0.09, cat.shape.earHeight)
  const brim = avatarItemFit(q.hat) === 'brim'
  const fit: EarFit = { tucked, fold, flare: tucked ? 0 : (cat.shape.earWidth ?? 1) - 1, brim, pinch: brim ? 11 : isFittedHat(q.hat) ? 16 : 8 }
  const ears = earTermsFor(cat, m.detail, q.hat, fit)
  const terms = ears.rest
  const roots = ears.root
  // The left ear fills the root terms when the head turn differs from theirs (Object.is: exact), the right ear and the
  // frames at the same turn read them. They are marked filled only once the left ear is done.
  const fresh = !Object.is(ears.turn, turn)
  if (fresh) ears.turn = Number.NaN
  const stride = gridCount(74, m.detail) + 1
  // The uncovered-root flag controls portrait transfer on ear shells and guard hairs.
  m.frame[19] = tucked ? 0 : 1
  const earStart = m.n
  const temple = 1.5 + 0.28 * turn
  for (const s of [-1, 1]) {
    const flick = s < 0 ? q.earL : q.earR
    const templeDye = sampleMarking(cat, s, 99, 299)
    const patch = smooth(0.3, 0.75, cat.chest.coverage) * smooth(0.27, 0.08, num(templeDye, 0) / 255)
    m.grid(74, 46, (_u, _v, i, j) => {
      const o = (j * stride + i) * EAR_TERMS
      const r = (j * stride + i) * ROOT_TERMS
      const x = cell(terms, o + EX)
      const y = cell(terms, o + EY)
      const sweep = turn * cell(terms, o + ESWEEP)
      const z = cell(terms, o + EZ) + sweep * cell(terms, o + ETURN_Z)
      const k = cell(terms, o + EK)
      const shy = q.shy ?? 0
      const yawn = q.yawn ?? 0
      const xx = cell(terms, o + EXX)
        + k * (166 * (es - 1) + 27 * q.wow + 14 * q.sass - 16 * q.hype + 38 * flick + 34 * shy + (tucked ? 0 : 18 * yawn))
      const yy = y - 21 * sweep * k + k * (103 * (1 - eh) + 24 * q.wow + 6 * q.sass - 21 * q.hype + 33 * abs(flick) + 47 * shy)
      const mixFactor = cell(terms, o + EMIX)
      const tint: Vec3 = [
        mix(coat[0], earTint[0] * 1.58, mixFactor),
        mix(coat[1], earTint[1] * 1.37, mixFactor),
        mix(coat[2], earTint[2] * 1.32, mixFactor)
      ]
      for (let n = 0; n < 3; n += 1) tint[n] = mix(num(tint, n), num(templeDye, n) / 255, patch * 0.8)
      const point = head([s * (xx + cell(terms, o + EBEND_X)), mix(yy, cell(terms, o + EFOLDED_Y), cell(terms, o + EBEND)),
        z + cell(terms, o + EBEND_Z) + 51 * flick * k + 25 * q.hype * k - 40 * shy * k])
      const dir = spin([s * 0.35, -0.9, 0.28])
      const length = cell(terms, o + ELENGTH)
      const shade = cell(terms, o + ESHADE)
      const t = cell(terms, o + ET)
      if (!t) {
        fur(point, 512 + s * x, y, length, dir, shade, tint, 28)
        return
      }
      // Spread the root rings onto the skull contour with upward temple fur blending.
      if (fresh && s < 0) earRoot(terms, o, turn, temple, roots, r)
      const blend = cell(terms, o + EBLEND)
      const A = cell(roots, r + ROOT_A)
      const h = cell(roots, r + ROOT_H)
      const root = facePoint(facePose, s, false, roots, r + ROOT_FACE)
      const sink = spin([-s * cell(roots, r + ROOT_SIN), 0.69, -cell(roots, r + ROOT_COS)])
      const ruff = cell(roots, r + ROOT_RUFF)
      const flow = earTuft(spin, s, A)
      const base = cell(terms, o + EBASE)
      const plume = cell(terms, o + EPLUME)
      const U = cell(roots, r + ROOT_U)
      const rear = cell(roots, r + ROOT_REAR)
      const mark = sampleMarking(cat, s, U, h)
      for (let n = 0; n < 3; n += 1) {
        point[n] = mix(num(point, n), num(root, n), blend) + num(sink, n) * (t - 0.88) * 6 * blend
        dir[n] = mix(num(dir, n), num(flow, n), cell(terms, o + EFLOW))
        tint[n] = mix(num(tint, n), mix(num(coat, n), num(mark, n) / 255, 0.67 * (1 - rear)), base)
      }
      fur(point, mix(512 + s * x, 512 + s * U + cell(roots, r + ROOT_X), blend), mix(y, h, blend),
        mix(length, 6 + 4 * ruff, base) + 7 * plume, dir,
        mix(shade - 0.16 * plume, mix(1, 0.86, rear) + 0.14 * ruff, base), tint, 28)
    }, s < 0)
  }
  if (fresh) ears.turn = turn
  return earStart
}

function sculptInnerEarHair(m: Mesh, spin: Transform3, earStart: number, lengthScale: number, cat: CatProfile, coat: Vec3): void {
  const shag = cat.coat?.shagginess ?? 0
  const fold = cat.shape.fold ?? 0
  const plume = shag * smooth(0.23, 0.86, cat.shape.earHeight) * (1 - fold)
  // Helix fans, a lower tragus plume and short down in the bowl (v15, 112 hairs/ear).
  const earCols = gridCount(74, m.detail)
  const earRows = gridCount(46, m.detail)
  for (const s of [-1, 1]) {
    const start = earStart + (s > 0 ? (earCols + 1) * (earRows + 1) : 0)
    const rootAt = (u: number, v: number): Vec3 => {
      const index = 16 * (start + Math.round(u * earCols) + (earCols + 1) * Math.round(v * earRows))
      return [num(m.vertices, index), num(m.vertices, index + 1), num(m.vertices, index + 2)]
    }
    // Anchor the tapered tips to the animated helix.
    const tint = sampleMarking(cat, s, 119, 290)
    for (let i = 0; i < Math.round(31 * plume); i++) {
      const fan = sin(i * 12.18 + s)
      const root = rootAt(0.5 + 0.24 * fan, 0.02 + 0.019 * cos(4 * i))
      const len = 0.88 * (13 + 8 * cos(i * 3.37)) * lengthScale * plume
      const k = (0.84 + 0.29 * sin(i * 2.8)) / 255
      m.strand((u) => add(root, spin([
        s * u * len * (0.26 + 0.11 * fan + 0.12 * u), -u * len, u * (9 * fan - 7 * u)
      ])), u => 0.96 - 0.89 * u, [num(tint, 0) * k, num(tint, 1) * k, num(tint, 2) * k, 4], 4)
    }
    for (let i = 0; i < 112; i += 1) {
      const rim = i < 52
      const down = i >= 88
      const t = rim ? i / 52 : (i - 52) / 36
      const wave = sin(17 * i + s)
      const wisp = cos(23 * i + s)
      const tuft = sin(2.4 * Math.floor(i / 6))
      const a = rim ? -0.96 + 0.19 * wave : down ? 0.74 * wave : -0.31 + 0.88 * t + 0.18 * wave
      const v = rim ? 0.14 + 0.4 * t + 0.048 * wisp : down ? 0.36 + 0.18 * wisp : 0.57 + 0.05 * wisp + 0.042 * tuft
      const root = rootAt(0.5 + a / tau, v)
      const len = 0.88 * (rim ? 20 + 23 * t : down ? 10 : 33) * (1 + 0.26 * wave + 0.19 * tuft) * lengthScale
      const bend = (rim ? 0.82 : down ? 0.35 : -0.36 - 0.43 * t) + 0.24 * wisp
      const rise = (rim ? 0.26 : 0.86) + 0.24 * tuft + 0.18 * wave
      // The coat's own light tone: a fixed grey reads as white scratches on dark coats.
      const lit = ((down ? 0.4 : 0.61) + 0.18 * cos(i * 19 + s)) / 0.61
      const tone = coat.map((c) => Math.min(1, (0.78 * c + 0.22) * lit))
      m.strand((u) => add(root, spin([
        s * len * u * (bend + 0.28 * sin(i * 7) * u),
        -len * u * (rise + 0.24 - 0.38 * u + 0.13 * wisp * u),
        len * u * ((rim ? 0.38 : 0.75) - (rim ? 0.66 : 0.46) * u + 0.15 * wisp)
      ])), (u) => (0.39 + 0.18 * shag + 0.12 * sin(i * 15)) * (0.24 + 0.76 * smooth(0, 0.2, u)) * (1 - 0.85 * u),
      [num(tone, 0), 0.96 * num(tone, 1), 0.94 * num(tone, 2), 4], 5)
    }
  }
}

export function sculptWhiskersAndFurnishings(ctx: RigContext, earStart: number, lengthScale: number): void {
  const { m, q, lift, turn, spin, face, hatOn, tuck, cat, coat } = ctx
  const dressed = q.neckwear !== 'none'
  const bare = cat.coat?.bare ?? 0
  const shy = q.shy ?? 0
  const yawn = q.yawn ?? 0
  // Rotate the muzzle fan as a group; staggered tips respond to speech, emotion, and active paw side (v15).
  const alert = sat(0.7 * q.hype + 0.84 * q.wow + 0.75 * q.exclaim + 0.62 * (q.curious ?? 0))
  const ease = sat(0.58 * q.sass + 0.74 * shy + yawn)
  const tap = q.click + (0.68 * q.press + 0.34 * q.lift) * smooth(0, 0.25, q.action ?? 1)
  const aim = Math.tanh(q.mouseX / 85 + 2 * q.bank)
  const free = 1 - smooth(0, 0.3, q.coverMouth ?? 0)
  // A ripple bristles the whiskers: twice the tip travel of v15 and, from ripple 0.3 up, a stroke 2 px wide at the
  // 410 px box. One-pixel pale whiskers moving 8 units did not read on footage at all.
  const ripple = q.ripple ?? 0
  const bold = smooth(0.3, 0.7, ripple)
  for (const s of [-1, 1]) {
    for (let i = 0; i < Math.round(9 - 6 * bare); i += 1) {
      const x = 38 + 7 * (i % 3) + 3 * sin(i * 37 + s) + i * 1.2
      const y = 448 + 3.65 * i + 3 * cos(9 * i + s)
      const root = face(s, Math.asin(x / 180), y, false)
      const spring = sin(i * 1.8 + q.bounce * 3 + s)
      const focus = tap * (1 + 0.19 * s * aim)
      const reach = free * (52 * q.round - 39 * q.spread + 54 * alert - 68 * ease + 18 * focus + 5 * s * aim)
      const quiver = ripple * (16 + 8 * spring) + focus * (4 + 3 * spring) + 3 * q.bounce * spring
      const twitch = lift * (0.7 + 0.42 * spring) + free * (quiver + 2.6 * q.breath + 4 * s * aim)
      const trail = turn * smooth(1, 8, i) * (0.93 + 0.17 * sin(i * 2.31))
      const nearArm = s > 0 ? 0.72 : 0.2 + 0.7 * smooth(0, 30, q.yaw)
      const fan = smooth(0, 0.3, q.coverMouth ?? 0) * (nearArm * (0.29 + 0.71 * i / 8) + 0.62 * smooth(4, 18, q.pitch))
      const fanY = free * ((i - 4) * 4 * alert - 9 * alert + (17 - 2 * i) * ease)
      m.strand((t) => {
        const u = 0.88 * t * (1 - 0.74 * bare)
        return add(root, spin([
          s * ((132 + 68 * abs(sin(i * 7 + s))) * u + free * (14 * q.spread - 16 * q.round - 8 * focus) * u * u),
          (i * 10 - 48 + 9 * sin(i * 37) + trail * (6 + 30 * cos(i * 5)) - 105 * fan) * u
            + u * u * (31 + i * 4 + (dressed ? -34 : 54) * trail + fanY) - twitch * u * (0.36 + 0.64 * u),
          (133 - 7 * i + 23 * sin(i * 17) - trail * (dressed ? 112 : 208) - 58 * fan) * u - (40 + 20 * cos(i * 9)) * u * u + reach * u * (0.46 + 0.54 * u)
        ]))
      }, (u) => mix(0.66 - 0.54 * u, 2.5 - 1.6 * u, bold) * (1 - 0.6 * bare), [0.68, 0.71, 0.77, 4], 22)
    }
  }
  if (browBare(q.glasses) && !hatOn && bare < 0.6) {
    const perk = 0.58 * q.brow + alert - ease + 0.26 * tap
    for (const s of [-1, 1]) {
      const slope = 8 * s * q.sass + 3 * s * aim
      for (let i = 0; i < 3; i += 1) {
        const root = face(s, Math.asin((76 + i * 14) / 180), 313 + i * 2, false)
        m.strand((t) => add(root, spin([
          s * (0.88 * t) * (64 + 18 * i - (0.88 * t) * (8 * perk - slope)),
          (-118 + 14 * i) * (0.88 * t) + (0.88 * t) ** 2 * (32 + i * 11 - 14 * perk + slope),
          (0.88 * t) * (37 + i * 24) + (0.88 * t) ** 2 * (13 + 22 * perk)
        ])), (u) => 0.51 - 0.39 * u, [0.68, 0.69, 0.75, 4], 16)
      }
    }
  }
  const down = lengthScale * (1 - 0.8 * (cat.shape.fold ?? 0))
  if (!tuck && down > 0 && bare < 0.6) sculptInnerEarHair(m, spin, earStart, down, cat, coat)
}
