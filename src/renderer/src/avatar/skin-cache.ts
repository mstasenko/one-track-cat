import { abs, bell, cos, max, mix, num, PI, profile, sat, sin, smooth } from './mesh'
import { coatX, sampleMarking } from './furnishings'
import { lip, lipFadeAt, muzzleShade, oralSteps, skull } from './profiles'
import type { CatProfile, Vec3 } from './types'

export const eyeX = 82
export const eyeW = 36
export const skinCuts = [0, Math.asin(46 / 180), Math.asin(118 / 180), PI / 2, PI] as const
export const skinSteps = [oralSteps, 40, 26, 40] as const
export const skinRegionRows = [38, 40, 48] as const
export const lip180 = lip(180)
const SKIN_DETAIL_LIMIT = 4

export interface SkinInvariant {
  readonly h: Float64Array
  readonly y: Float64Array
  readonly t0: Float64Array
  readonly t1: Float64Array
  readonly blend0: Float64Array
  readonly blend1: Float64Array
  readonly U: Float64Array
  readonly sections: readonly (readonly number[])[]
  readonly socket: Float64Array
  readonly lenNoLip: Float64Array
  readonly sweep: Float64Array
  readonly dirY: Float64Array
  readonly X: Float64Array
  readonly shade: Float64Array
  readonly lipFadeBase: Float64Array
}

export interface SkinColumnTable {
  readonly a: Float64Array
  readonly eyeT: Float64Array
  readonly baseA: Float64Array
  readonly baseX: Float64Array
  readonly sinA: Float64Array
  readonly cosA: Float64Array
  readonly mouthSin: Float64Array
  readonly side: Float64Array
  readonly start: Float64Array
  readonly span: Float64Array
  readonly endDressed: Float64Array
  readonly endUndressed: Float64Array
  readonly seam: Float64Array
  readonly rear: Float64Array
  readonly edgeShift: Float64Array
  readonly rowMix: readonly Float64Array[]
  readonly jawRows: number
  readonly neckRows: number
  readonly inv: (SkinInvariant | null)[]
}

const skinTableCache = new Map<number, SkinColumnTable[]>()
const skinTintCache = new WeakMap<CatProfile, Map<number, Map<number, [Float64Array, Float64Array]>>>()

function buildSkinInvariant(tbl: SkinColumnTable, part: number, region: number): SkinInvariant {
  const nx = tbl.a.length - 1
  const ny = (tbl.rowMix[region]?.length ?? 1) - 1
  const len = (ny + 1) * (nx + 1)
  const h = new Float64Array(len)
  const y = new Float64Array(len)
  const t0 = new Float64Array(len)
  const t1 = new Float64Array(len)
  const blend0 = new Float64Array(len)
  const blend1 = new Float64Array(len)
  const U = new Float64Array(len)
  const sections: (readonly number[])[] = Array.from({ length: len })
  const socket = new Float64Array(len)
  const lenNoLip = new Float64Array(len)
  const sweep = new Float64Array(len)
  const dirY = new Float64Array(len)
  const X = new Float64Array(len)
  const shade = new Float64Array(len)
  const lipFadeBase = new Float64Array(len)
  const lower = region === 2
  const edge = part === 0 ? 370.6 : 359.4
  const neckSpan = tbl.neckRows - tbl.jawRows
  for (let j = 0; j <= ny; j += 1) {
    const v = lower ? j / tbl.jawRows : j / ny
    for (let i = 0; i <= nx; i += 1) {
      const idx = j * (nx + 1) + i
      const back = num(tbl.a, i) > PI / 2
      const xx = num(tbl.baseX, i)
      const cs = num(tbl.cosA, i)
      const sd = num(tbl.side, i)
      const st = num(tbl.start, i)
      const sp = num(tbl.span, i)
      const sm = num(tbl.seam, i)
      const rr = num(tbl.rear, i)
      const hv = region === 0 ? mix(232, edge, v) : !lower ? mix(edge, sm, v)
        : j <= tbl.jawRows ? mix(sm, 555, v) : mix(555, 624, (j - tbl.jawRows) / neckSpan)
      const tv0 = sat((hv - st) / (num(tbl.endDressed, i) - st))
      const tv1 = sat((hv - st) / (num(tbl.endUndressed, i) - st))
      const yv = hv <= st ? hv : st + sp * 0.5 * (1 - (1 - sat((hv - st) / sp)) ** 2)
      const sec = profile(skull, yv)
      const uVal = coatX(num(tbl.baseA, i), yv, sec)
      const sk = back ? 100 : Math.hypot(max(0, abs(xx - eyeX) - eyeW), yv - edge)
      const nose = bell(xx / 38) * bell((yv - 440) / 27)
      h[idx] = hv
      y[idx] = yv
      t0[idx] = tv0
      t1[idx] = tv1
      blend0[idx] = smooth(0, 1, tv0 + tv0 * (1 - tv0) * (1 - sd))
      blend1[idx] = smooth(0, 1, tv1 + tv1 * (1 - tv1) * (1 - sd))
      U[idx] = uVal
      sections[idx] = sec
      socket[idx] = sk
      lenNoLip[idx] = (5.2 + 1.1 * bell((yv - 426) / 50) + 1.95 * smooth(0.68, 0.26, cs)) * mix(0.11, 1, smooth(1, 13, sk)) * (1 - 0.98 * nose)
      sweep[idx] = 0.32 + 0.67 * bell((yv - 409) / 72)
      dirY[idx] = 0.69 * Math.tanh((yv - 350) / 48) + 0.34 * smooth(0.6, -0.7, cs)
      X[idx] = 3 * bell(uVal / 130)
      shade[idx] = mix(muzzleShade(uVal, yv), 0.86, rr)
      lipFadeBase[idx] = back ? 0 : lipFadeAt(xx, yv - sm)
    }
  }
  return { h, y, t0, t1, blend0, blend1, U, sections, socket, lenNoLip, sweep, dirY, X, shade, lipFadeBase }
}

function buildSkinPartTable(part: number, detail: number): SkinColumnTable {
  const rows = (n: number): number => max(3, Math.ceil(n * detail))
  const nx = detail < 1 ? rows(num(skinSteps, part)) : num(skinSteps, part)
  const len = nx + 1
  const a = new Float64Array(len)
  const eyeT = new Float64Array(len)
  const baseA = new Float64Array(len)
  const baseX = new Float64Array(len)
  const sinA = new Float64Array(len)
  const cosA = new Float64Array(len)
  const mouthSin = new Float64Array(len)
  const side = new Float64Array(len)
  const start = new Float64Array(len)
  const span = new Float64Array(len)
  const endDressed = new Float64Array(len)
  const endUndressed = new Float64Array(len)
  const seam = new Float64Array(len)
  const rear = new Float64Array(len)
  const edgeShift = new Float64Array(len)
  const c0 = num(skinCuts, part)
  const c1 = num(skinCuts, part + 1)
  for (let i = 0; i <= nx; i += 1) {
    const u = i / nx
    const ang = mix(c0, c1, u)
    const et = part === 1 ? -cos(PI * u) : 0
    const ba = part === 1 ? Math.asin((eyeX + eyeW * et) / 180) : ang
    const sn = sin(ba)
    const cs = cos(ba)
    const xx = 180 * sn
    const sd = smooth(0.42, 1.26, ba)
    const np = smooth(1.03, 2.55, ba)
    a[i] = ang
    eyeT[i] = et
    baseA[i] = ba
    baseX[i] = xx
    sinA[i] = sn
    cosA[i] = cs
    mouthSin[i] = sin(u * PI / 2)
    side[i] = sd
    start[i] = 541 - 106 * sd - 103 * np
    span[i] = 12 + 59 * sd
    endDressed[i] = mix(589, 574, sd)
    endUndressed[i] = mix(613, 604, sd)
    seam[i] = ang > PI / 2 ? mix(lip180, 479, smooth(0, -0.75, cs)) : lip(xx)
    rear[i] = smooth(0.74, -0.58, cs)
    edgeShift[i] = smooth(98, 46, xx)
  }
  const jawRows = rows(25)
  const neckRows = rows(48)
  const rowMix = skinRegionRows.map((count, region) => {
    const ny = detail < 1 ? rows(count) : count
    const arr = new Float64Array(ny + 1)
    const lower = region === 2
    for (let j = 0; j <= ny; j += 1) {
      const v = lower ? j / jawRows : j / ny
      arr[j] = lower ? smooth(0.59, 0, v) : smooth(0.65, 1, v)
    }
    return arr
  })
  const tbl: SkinColumnTable = {
    a, eyeT, baseA, baseX, sinA, cosA, mouthSin, side, start, span,
    endDressed, endUndressed, seam, rear, edgeShift, rowMix, jawRows, neckRows,
    inv: [null, null, null]
  }
  for (let region = 0; region < 3; region += 1) {
    if ((part === 0 && region === 0) || part >= 2) tbl.inv[region] = buildSkinInvariant(tbl, part, region)
  }
  return tbl
}

export function skinTablesFor(detail: number): SkinColumnTable[] {
  const key = detail < 1 ? detail : 1
  const cached = skinTableCache.get(key)
  if (cached) return cached
  const tables = [0, 1, 2, 3].map((part) => buildSkinPartTable(part, key))
  if (skinTableCache.size >= SKIN_DETAIL_LIMIT) skinTableCache.clear()
  skinTableCache.set(key, tables)
  return tables
}

export function skinTintsFor(
  cat: CatProfile, coat: Vec3, cheek: Vec3, detail: number,
  part: number, region: number, tbl: SkinColumnTable, inv: SkinInvariant
): [Float64Array, Float64Array] {
  const key = detail < 1 ? detail : 1
  let byDetail = skinTintCache.get(cat)
  if (!byDetail) { byDetail = new Map(); skinTintCache.set(cat, byDetail) }
  let byPatch = byDetail.get(key)
  if (!byPatch) {
    if (byDetail.size >= SKIN_DETAIL_LIMIT) byDetail.clear()
    byPatch = new Map()
    byDetail.set(key, byPatch)
  }
  const patchId = part * 3 + region
  const hit = byPatch.get(patchId)
  if (hit) return hit
  const sideTabby = cat.side && coat[0] > coat[2] * 1.5
  const bibRgb: Vec3 = [0.89, 0.76, 0.66]
  const nx = tbl.a.length
  const len = inv.h.length
  const pair: [Float64Array, Float64Array] = [new Float64Array(len * 3), new Float64Array(len * 3)]
  for (let sideIdx = 0; sideIdx < 2; sideIdx += 1) {
    const s = sideIdx === 0 ? -1 : 1
    const dst = sideIdx === 0 ? pair[0] : pair[1]
    for (let idx = 0; idx < len; idx += 1) {
      const i = idx % nx
      const A = num(tbl.baseA, i)
      const V = num(inv.y, idx)
      const mark = sampleMarking(cat, s, num(inv.U, idx), V)
      const cheekMix = bell((V - 413) / 59)
      const markBlend = 0.67 * (1 - num(tbl.rear, i))
      let r = mix(mix(coat[0], cheek[0], cheekMix), num(mark, 0) / 255, markBlend)
      let g = mix(mix(coat[1], cheek[1], cheekMix), num(mark, 1) / 255, markBlend)
      let b = mix(mix(coat[2], cheek[2], cheekMix), num(mark, 2) / 255, markBlend)
      if (sideTabby) {
        const fall = smooth(0.54, 0.93, A) * smooth(1.95, 1.06, A)
        const dy = V - 386 + 50 * (A - 1)
        const bar = bell(dy / 11) + 0.82 * bell((dy - 41 - 8 * sin(5 * A)) / 12)
        const bib = smooth(410, 506, V) * smooth(1.37, 0.27, A)
        const k = 1 - 0.38 * fall * bar
        r = mix(r * k, bibRgb[0], bib)
        g = mix(g * k, bibRgb[1], bib)
        b = mix(b * k, bibRgb[2], bib)
      }
      dst[idx * 3] = r
      dst[idx * 3 + 1] = g
      dst[idx * 3 + 2] = b
    }
  }
  byPatch.set(patchId, pair)
  return pair
}
