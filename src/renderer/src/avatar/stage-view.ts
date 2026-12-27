import { avatarCanvasExpansion } from '@shared/avatar-types'
import { getStaticDeskSnapshot } from './desk'
import { deskStyle, type DeskStyle } from './desk-styles'
import { emitProceduralGag } from './gags'
import { max, min, num, smooth, sqrt, type Mesh } from './mesh'
import type { AvatarPose, CatProfile, Transform3 } from './types'

export interface ComedyFrameContext {
  m: Mesh
  cat: CatProfile
  q: AvatarPose
  head: Transform3
}

export interface ProjectedBounds {
  minX: number
  maxX: number
  minY: number
  maxY: number
}

const FRAME_MARGIN = 12
const THUMBNAIL_MARGIN = 32
const staticDeskBoundsCache = new WeakMap<DeskStyle, ProjectedBounds>()

export function applyStretchPoint(
  x: number, y: number, stretch: number, pivotX: number, pivotY: number
): [number, number] {
  if (stretch === 0) return [x, y]
  const w = 1 - smooth(475, 620, y)
  if (w === 0) return [x, y]
  const sy = max(0.25, 1 + stretch * w)
  const sx = 1 / sqrt(sy)
  return [pivotX + (x - pivotX) * sx, pivotY + (y - pivotY) * sy]
}

function getStaticDeskBounds(style: DeskStyle): ProjectedBounds {
  const cached = staticDeskBoundsCache.get(style)
  if (cached) return cached
  const snap = getStaticDeskSnapshot(style)
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  const V = snap.vertices
  for (let i = 0; i < snap.n; i += 1) {
    const x = V[i * 16] ?? 512
    const y = V[i * 16 + 1] ?? 512
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }
  const bounds: ProjectedBounds = minX <= maxX
    ? { minX, maxX, minY, maxY }
    : { minX: 512, maxX: 512, minY: 512, maxY: 512 }
  staticDeskBoundsCache.set(style, bounds)
  return bounds
}

function mergeBounds(target: ProjectedBounds, other: ProjectedBounds): void {
  if (other.minX < target.minX) target.minX = other.minX
  if (other.maxX > target.maxX) target.maxX = other.maxX
  if (other.minY < target.minY) target.minY = other.minY
  if (other.maxY > target.maxY) target.maxY = other.maxY
}

function includeStaticDeskIfSkipped(
  m: Mesh, q: AvatarPose, stretch: number, out: ProjectedBounds, include: (x: number, y: number) => void
): void {
  if (!m.skipStaticDesk) return
  const style = deskStyle(q.desk)
  if (!style) return
  const db = getStaticDeskBounds(style)
  if (db.minY >= 620 || stretch === 0) {
    mergeBounds(out, db)
    return
  }
  const snap = getStaticDeskSnapshot(style)
  for (let i = 0; i < snap.n; i += 1) {
    include(num(snap.vertices, i * 16), num(snap.vertices, i * 16 + 1))
  }
}

export function sceneProjectedBounds(m: Mesh, q: AvatarPose): ProjectedBounds {
  const stretch = q.stretch ?? 0
  const pivotX = m.frame[12] ?? 512
  const pivotY = m.frame[13] ?? 392
  const loft = 0.57 + 0.24 * max(0, num(m.frame, 3))
  const V = m.vertices
  const out: ProjectedBounds = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity }

  const include = (rawX: number, rawY: number): void => {
    const [x, y] = applyStretchPoint(rawX, rawY, stretch, pivotX, pivotY)
    if (x < out.minX) out.minX = x
    if (x > out.maxX) out.maxX = x
    if (y < out.minY) out.minY = y
    if (y > out.maxY) out.maxY = y
  }

  for (let i = 0; i < m.n; i += 1) {
    const k = i * 16
    const px = num(V, k)
    const py = num(V, k + 1)
    include(px, py)
    const id = num(V, k + 11)
    if (id !== 0 && id !== 28) continue
    const dx = num(V, k + 12), dy = num(V, k + 13), dz = num(V, k + 14)
    const lift = Math.hypot(dx, dy, dz) * loft
    if (lift > 0.1) include(px + num(V, k + 3) * lift + dx * 0.67, py + num(V, k + 4) * lift + dy * 0.67)
  }

  includeStaticDeskIfSkipped(m, q, stretch, out, include)
  return out.minX <= out.maxX ? out : { minX: 256, maxX: 768, minY: 256, maxY: 768 }
}

function applyThumbnailFraming(m: Mesh, bounds: ProjectedBounds): void {
  const spanX = max(1, bounds.maxX - bounds.minX)
  const spanY = max(1, bounds.maxY - bounds.minY)
  const usable = 1024 - 2 * THUMBNAIL_MARGIN
  const z = min(1.18, usable / max(spanX, spanY))
  m.frame[16] = 0.5 * (bounds.minX + bounds.maxX)
  m.frame[17] = 0.5 * (bounds.minY + bounds.maxY)
  m.frame[18] = z
}

function maxAdmissibleScale(
  minDx: number, maxDx: number, minDy: number, maxDy: number,
  left: number, right: number, top: number, bottom: number
): number {
  let limit = Infinity
  if (minDx < 512) limit = min(limit, (512 - left) / (512 - minDx))
  if (maxDx > 512) limit = min(limit, (right - 512) / (maxDx - 512))
  if (minDy < 512) limit = min(limit, (512 - top) / (512 - minDy))
  if (maxDy > 512) limit = min(limit, (bottom - 512) / (maxDy - 512))
  return max(0.25, limit)
}

function clampShake(val: number, minEdge: number, maxEdge: number, loBound: number, hiBound: number): number {
  const minShift = loBound - minEdge
  const maxShift = hiBound - maxEdge
  if (minShift > maxShift) return 0.5 * (minShift + maxShift)
  return max(minShift, min(maxShift, val))
}

function applyStageFraming(m: Mesh, q: AvatarPose, bounds: ProjectedBounds): void {
  const existingCx = m.frame[16] ?? 512
  const existingCy = m.frame[17] ?? 512
  const existingScale = m.frame[18] ?? 1
  const minDx = 512 + (bounds.minX - existingCx) * existingScale
  const maxDx = 512 + (bounds.maxX - existingCx) * existingScale
  const minDy = 512 + (bounds.minY - existingCy) * existingScale
  const maxDy = 512 + (bounds.maxY - existingCy) * existingScale

  const { xPad, topPad } = avatarCanvasExpansion(q.neckwear)
  const left = -1024 * xPad + FRAME_MARGIN
  const right = 1024 * (1 + xPad) - FRAME_MARGIN
  const top = -1024 * topPad + FRAME_MARGIN
  const bottom = 1024 - FRAME_MARGIN

  const safe12 = maxAdmissibleScale(minDx, maxDx, minDy, maxDy, left, right, top, bottom)
  const hardClip = minDx < left - 8 || maxDx > right + 8 || minDy < top - 8 || maxDy > bottom + 8
  const reqScale = max(0.5, 1 + (q.stageZoom ?? 0))
  const cap = reqScale > 1 || hardClip ? safe12 : max(1, safe12)
  const fittedScale = min(reqScale, cap)

  const scaledMinX = 512 + (minDx - 512) * fittedScale
  const scaledMaxX = 512 + (maxDx - 512) * fittedScale
  const scaledMinY = 512 + (minDy - 512) * fittedScale
  const scaledMaxY = 512 + (maxDy - 512) * fittedScale

  const rawShakeX = q.shakeX ?? 0
  const rawShakeY = q.shakeY ?? 0
  const sx = rawShakeX !== 0 ? clampShake(rawShakeX, scaledMinX, scaledMaxX, left, right) : 0
  const sy = rawShakeY !== 0 ? clampShake(rawShakeY, scaledMinY, scaledMaxY, top, bottom) : 0

  const z = existingScale * fittedScale
  m.frame[16] = existingCx - sx / z
  m.frame[17] = existingCy - sy / z
  m.frame[18] = z
}

export function finishComedyFrame(
  ctx: ComedyFrameContext,
  headRanges: readonly (readonly [number, number])[],
  guardRange?: readonly [number, number]
): void {
  const { m, q, head } = ctx
  const hasGag = Boolean(q.gag && (q.gagSize ?? 0) >= 0.04)
  const hasViewFx =
    (q.stretch ?? 0) !== 0 ||
    (q.shakeX ?? 0) !== 0 ||
    (q.shakeY ?? 0) !== 0 ||
    (q.stageZoom ?? 0) !== 0 ||
    Boolean(q.thumbnailFrame)
  if (!hasGag && !hasViewFx) return

  const emitted = hasGag ? emitProceduralGag(m, q, head, { headRanges, guardRange }) : false
  if (!emitted && !hasViewFx) return

  const bounds = sceneProjectedBounds(m, q)
  if (q.thumbnailFrame) applyThumbnailFraming(m, bounds)
  else applyStageFraming(m, q, bounds)
}
