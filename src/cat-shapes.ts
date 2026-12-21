/**
 * Sculpted geometric & Canvas 2D shader definitions for the three complex
 * cat-shape transitions (`cateye`, `catpaw`, `cathead`), plus synchronized CSS
 * SVG masks / clip-paths. FFmpeg `xfade`/`geq` builders live in
 * `cat-shape-expressions.ts` to share constants while staying compact.
 */

export interface CatShapePixel {
  /** 0 = outgoing clip A, 1 = incoming clip B. */
  mix: number
  /** Overlay RGBA blended over the transitioned video (alpha in 0..1). */
  r: number
  g: number
  b: number
  a: number
}

export interface RotatedEllipse {
  cx: number
  cy: number
  rx: number
  ry: number
  /** Rotation angle in radians. */
  rot: number
}

/**
 * Sculpted anatomical cat paw: trilobed heart-shaped metacarpal palm pad (3
 * fused lobes) plus 4 angled toe beans in a natural curved feline arch.
 */
export const PAW_LOBES: readonly RotatedEllipse[] = [
  { cx: 0, cy: 0.09, rx: 0.22, ry: 0.165, rot: 0 },
  { cx: -0.145, cy: 0.215, rx: 0.165, ry: 0.135, rot: -0.26 },
  { cx: 0.145, cy: 0.215, rx: 0.165, ry: 0.135, rot: 0.26 },
  { cx: -0.345, cy: -0.055, rx: 0.095, ry: 0.145, rot: -0.42 },
  { cx: -0.125, cy: -0.24, rx: 0.098, ry: 0.155, rot: -0.16 },
  { cx: 0.125, cy: -0.24, rx: 0.098, ry: 0.155, rot: 0.16 },
  { cx: 0.345, cy: -0.055, rx: 0.095, ry: 0.145, rot: 0.42 }
]

/** Retractable crescent claw anchor positions perched above the 4 toe beans. */
export const PAW_CLAWS: readonly (readonly [cx: number, cy: number, rot: number])[] = [
  [-0.43, -0.22, -0.45],
  [-0.165, -0.435, -0.17],
  [0.165, -0.435, 0.17],
  [0.43, -0.22, 0.45]
]

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0))
}

/**
 * Punchy entrance scale (`1.35p * max(0, 1 - p/0.36)^2` boost) so paw & neon
 * cat read crisply by p=0.12, hold their hero beat at p=0.36-0.44, and expand
 * smoothly across both 16:9 and 9:16 frames.
 */
export function catShapeScale(progress: number, aspectRatio: number): number {
  const p = clamp01(progress)
  const boost = 1.35 * p * Math.max(0, 1 - p / 0.36) ** 2
  return (0.018 + p * p * 4.7 + boost) * Math.min(1, aspectRatio)
}

/** Smoothly merges paw pads together after the hero stamp (p > 0.48) for a clean exit. */
export function pawMergeFactor(progress: number): number {
  return 1 + 3.5 * Math.max(0, clamp01(progress) - 0.48)
}

/** Smooth entry ramp so p=0 reveals zero leaked B pixels. */
function entryRamp(progress: number): number {
  return clamp01(clamp01(progress) / 0.06)
}

/** Smoothly dissolves residual corners over the final 22% so no shape pops at the end. */
export function catTailBlend(progress: number): number {
  return clamp01((clamp01(progress) - 0.78) / 0.22)
}

function rotatedEllipseD2(x: number, y: number, e: RotatedEllipse): number {
  const dx = x - e.cx
  const dy = y - e.cy
  const c = Math.cos(e.rot)
  const s = Math.sin(e.rot)
  const lx = dx * c + dy * s
  const ly = -dx * s + dy * c
  return (lx / e.rx) ** 2 + (ly / e.ry) ** 2
}

function pawTiltRad(progress: number): number {
  return -0.16 * (1 - clamp01(progress))
}

function pawClawStrength(px: number, py: number): number {
  let best = 0
  for (const [cx, cy, rot] of PAW_CLAWS) {
    const dx = px - cx
    const dy = py - cy
    const c = Math.cos(rot)
    const s = Math.sin(rot)
    const lx = dx * c + dy * s
    const ly = -dx * s + dy * c
    if (ly > -0.095 && ly < 0.045) {
      const t = (ly + 0.095) / 0.14
      const curve = lx - (1 - t) * (1 - t) * 0.018
      const halfW = 0.008 + t * 0.036
      const d = Math.abs(curve) / halfW
      if (d < 1.35) best = Math.max(best, clamp01(1.35 - d))
    }
  }
  return best
}

function eyeWidthForAspect(p: number, aspectRatio: number): number {
  const baseW = 0.54 + p * p * 1.55
  // Keep both pointed almond corners visible during portrait Shorts opening.
  const portraitMix = clamp01((1 - aspectRatio) / 0.43)
  return baseW * (1 - 0.25 * portraitMix * clamp01((0.5 - p) / 0.32))
}

/** Evaluates one pixel of the sculpted predator Cat Eye (`cateye`). */
export function evalCatEyePixel(u: number, v: number, p: number, aspectRatio: number): CatShapePixel {
  const fit = Math.min(1, aspectRatio)
  const ex = ((u - 0.5) * aspectRatio) / fit
  const ey = (v - 0.5) / fit
  const lidOpen = Math.min(1, p * 2.15)
  const eyeW = eyeWidthForAspect(p, aspectRatio)
  const eyeH = 0.045 + 0.30 * lidOpen + p * p * 1.15
  const tx = Math.abs(ex) / eyeW
  const swoop = ey + tx * tx * 0.045 * eyeH
  const lidY = eyeH * Math.max(0, 1 - tx * tx)

  const pupilW = 0.028 + Math.pow(p, 2.05) * 1.95
  const pupilH = Math.min(eyeH * 0.96, 0.22 + p * 1.55)
  const ty = Math.abs(ey) / pupilH
  const pupilEdge = ty < 1 ? pupilW * Math.max(0, 1 - ty * ty) : 0
  const inPupil = Math.abs(ex) < pupilEdge
  const mix = inPupil ? entryRamp(p) : catTailBlend(p)
  const env = Math.sin(Math.PI * p)
  if (inPupil || env <= 0.01) return { mix, r: 0, g: 0, b: 0, a: 0 }

  const lidRatio = lidY > 0.001 ? Math.abs(swoop) / lidY : 9
  const inAlmond = tx < 1 && lidRatio < 1
  if (inAlmond) {
    // Keep the primary glossy catchlight seated on the visible upper-left iris.
    const glintY = -0.3 * eyeH
    const glintTy = Math.abs(glintY) / pupilH
    const glintEdge = glintTy < 1 ? pupilW * Math.max(0, 1 - glintTy * glintTy) : 0
    const glintX = -(0.75 * glintEdge + 0.25 * 0.856 * eyeW)
    const irisGap = Math.max(0, 0.856 * eyeW - glintEdge)
    const glintFade = clamp01((0.76 - p) / 0.26) * clamp01(irisGap / (0.14 * eyeW))
    const glint1 = Math.exp(-(((ex - glintX) ** 2 + (ey - glintY) ** 2) / (0.0036 * eyeW * eyeW + 0.0004)))
    const glint2 = Math.exp(-(((ex + glintX * 0.72) ** 2 + (ey + glintY * 0.76) ** 2) / (0.0014 * eyeW * eyeW + 0.0002)))
    const glint = clamp01((glint1 + glint2 * 0.7) * glintFade)
    const ang = Math.atan2(ey, ex)
    const radial = Math.hypot(ex * 0.85, ey * 1.15) / Math.max(0.2, eyeH)
    const fibers = 0.5 + 0.5 * Math.sin(ang * 24 + Math.sin(ang * 6) * 1.6 + radial * 11)
    const pupilDist = clamp01((Math.abs(ex) - pupilEdge) / Math.max(0.05, eyeW * 0.28))
    const limbal = clamp01((lidRatio - 0.74) / 0.26)
    const gold = (1 - pupilDist) * (1 - limbal)
    return {
      mix,
      r: Math.min(255, Math.round((28 + fibers * 74 + gold * 215) * (1 - limbal * 0.65) + glint * 255)),
      g: Math.min(255, Math.round((155 + fibers * 95 + gold * 75) * (1 - limbal * 0.45) + glint * 255)),
      b: Math.min(255, Math.round((48 + (1 - fibers) * 42 + limbal * 36) * (1 - gold * 0.55) + glint * 255)),
      a: clamp01((0.94 - limbal * 0.1) * Math.min(1, env * 1.7))
    }
  }
  if (tx < 1.12 && lidRatio < 1.28) {
    const t = clamp01((lidRatio - 1) / 0.28)
    return lidRatio < 1.07
      ? { mix, r: 10, g: 24, b: 18, a: clamp01(0.92 * env * 1.5) }
      : { mix, r: 120, g: 255, b: 92, a: clamp01((1 - t) * 0.78 * env) }
  }
  return { mix, r: 0, g: 0, b: 0, a: 0 }
}

/** Evaluates one pixel of the sculpted Cat Paw Stamp (`catpaw`). */
export function evalCatPawPixel(u: number, v: number, p: number, aspectRatio: number): CatShapePixel {
  const scale = catShapeScale(p, aspectRatio)
  const dx = ((u - 0.5) * aspectRatio) / scale
  const dy = (v - 0.5) / scale
  const tilt = pawTiltRad(p)
  const c = Math.cos(tilt)
  const s = Math.sin(tilt)
  const px = dx * c - dy * s
  const py = dx * s + dy * c
  const mergeK = pawMergeFactor(p)

  let minD2 = Infinity
  let hitYOffset = 0
  for (const lobe of PAW_LOBES) {
    const d2 = rotatedEllipseD2(px, py, lobe)
    if (d2 < minD2) {
      minD2 = d2
      hitYOffset = (py - lobe.cy) / lobe.ry
    }
  }
  const normD2 = minD2 / mergeK
  const insidePad = normD2 < 1
  const mix = insidePad ? entryRamp(p) : catTailBlend(p)
  const env = Math.sin(Math.PI * p)
  if (env <= 0.01) return { mix, r: 0, g: 0, b: 0, a: 0 }

  if (insidePad) {
    const sheen = normD2 > 0.62 && hitYOffset < -0.15 ? clamp01((normD2 - 0.62) / 0.38) * 0.32 * env : 0
    return sheen > 0.02 ? { mix, r: 255, g: 222, b: 242, a: sheen } : { mix, r: 0, g: 0, b: 0, a: 0 }
  }
  const clawFade = clamp01((0.64 - p) / 0.16)
  const claw = clawFade > 0.01 ? pawClawStrength(px, py) * clawFade : 0
  if (claw > 0.08) {
    const core = clamp01((claw - 0.45) / 0.55)
    return {
      mix,
      r: 255,
      g: Math.round(138 + core * 117),
      b: Math.round(205 + core * 50),
      a: clamp01(claw * 0.94 * env * 1.35)
    }
  }
  if (normD2 < 1.56) {
    const t = clamp01((normD2 - 1) / 0.56)
    return {
      mix,
      r: 255,
      g: Math.round(78 + t * 125),
      b: Math.round(176 + t * 58),
      a: clamp01((1 - t) * 0.94 * env * 1.25)
    }
  }
  // Peak the stamp impact shockwave sharply near paw contact (p=0.22..0.58).
  const ringEnv = clamp01((p - 0.22) / 0.14) * clamp01((0.58 - p) / 0.22)
  if (ringEnv <= 0.01) return { mix, r: 0, g: 0, b: 0, a: 0 }
  const radius = Math.hypot(dx, dy)
  const ring = Math.exp(-(((radius - (0.56 + p * 0.46)) / 0.042) ** 2))
  const sparkle = 0.65 + 0.35 * Math.cos(Math.atan2(py, px) * 8)
  const ringAlpha = clamp01(ring * sparkle * 0.72 * ringEnv)
  return ringAlpha > 0.02
    ? { mix, r: 255, g: 162, b: 222, a: ringAlpha }
    : { mix, r: 0, g: 0, b: 0, a: 0 }
}

function boundedTuftDist(ax: number, py: number, slope: number, base: number, centerY: number): number {
  const dy = Math.abs(py - centerY)
  return Math.max(dy - 0.055, ax - base + slope * dy)
}

function catHeadDistance(ax: number, py: number): { inside: boolean; rimDist: number; inInnerEar: boolean } {
  const craniumD = Math.hypot(ax / 0.34, (py - 0.03) / 0.29)
  const chinD = Math.hypot(ax / 0.25, (py - 0.165) / 0.215)
  const earT = (py + 0.52) / 0.48
  const earInnerX = 0.29 - earT * 0.22
  const earOuterX = 0.29 + earT * 0.08
  const earMargin = Math.min(ax - earInnerX, earOuterX - ax, py + 0.52, -0.04 - py)
  const tuftDist = 2.8 * Math.min(boundedTuftDist(ax, py, 2.1, 0.44, 0.075), boundedTuftDist(ax, py, 2.2, 0.4, 0.165))
  const rimDist = Math.min(craniumD - 1, chinD - 1, -2.6 * earMargin, tuftDist)
  const inInnerEar = py > -0.43 && py < -0.14 && ax > earInnerX + 0.048 && ax < earOuterX - 0.035
  return { inside: rimDist < 0, rimDist, inInnerEar }
}

function catHeadFaceFeatures(ax: number, py: number, faceFade: number): CatShapePixel | null {
  if (faceFade <= 0.02) return null
  const ex = ax - 0.14
  const ey = py - 0.01 + ex * 0.28
  const eyeD2 = (ex / 0.075) ** 2 + (ey / 0.036) ** 2
  if (eyeD2 < 1.35) {
    const slit = Math.abs(ex) < 0.013 && Math.abs(ey) < 0.032
    const glow = clamp01((1.35 - eyeD2) / 0.75) * faceFade
    return slit
      ? { mix: 1, r: 16, g: 24, b: 30, a: 0.85 * faceFade }
      : { mix: 1, r: 185, g: 255, b: 58, a: clamp01(glow * 0.92) }
  }
  if (py > 0.095 && py < 0.145 && ax < (0.145 - py) * 0.85) {
    return { mix: 1, r: 255, g: 72, b: 205, a: 0.92 * faceFade }
  }
  const mouthR2 = (ax - 0.055) ** 2 + (py - 0.165) ** 2
  if (py > 0.165 && ax < 0.115 && mouthR2 > 0.041 ** 2 && mouthR2 < 0.069 ** 2) {
    return { mix: 1, r: 0, g: 242, b: 255, a: 0.88 * faceFade }
  }
  return null
}

/** Evaluates one pixel of the cyberpunk Neon Cat (`cathead`). */
export function evalCatHeadPixel(u: number, v: number, p: number, aspectRatio: number): CatShapePixel {
  const scale = catShapeScale(p, aspectRatio)
  const ax = Math.abs(((u - 0.5) * aspectRatio) / scale)
  const py = (v - 0.5) / scale
  const { inside, rimDist, inInnerEar } = catHeadDistance(ax, py)
  const mix = inside ? entryRamp(p) : catTailBlend(p)
  const env = Math.sin(Math.PI * p)
  if (env <= 0.01) return { mix, r: 0, g: 0, b: 0, a: 0 }

  if (inInnerEar) {
    return { mix, r: 24, g: 242, b: 255, a: clamp01(0.72 * env * clamp01((0.76 - p) / 0.28)) }
  }
  if (inside) {
    const faceCutoff = aspectRatio < 1 ? 0.64 : 0.58
    const faceFade = clamp01((faceCutoff - p) / 0.22) * Math.min(1, env * 1.5)
    const face = catHeadFaceFeatures(ax, py, faceFade)
    return face ? { ...face, mix } : { mix, r: 0, g: 0, b: 0, a: 0 }
  }
  if (ax > 0.36 && ax < 0.82) {
    const w = ax - 0.36
    const minW = Math.min(
      Math.abs(py - (0.02 - 0.18 * w + 0.25 * w * w)),
      Math.abs(py - (0.095 + 0.03 * w - 0.12 * w * w)),
      Math.abs(py - (0.165 + 0.22 * w - 0.18 * w * w))
    )
    if (minW < 0.022) {
      const core = clamp01(1 - minW / 0.022)
      const tipFade = clamp01((0.82 - ax) / 0.12)
      return {
        mix,
        r: Math.round(65 + core * 145),
        g: 255,
        b: Math.round(235 - core * 165),
        a: clamp01(core * tipFade * 0.96 * env * 1.25)
      }
    }
  }
  if (rimDist >= 0 && rimDist < 0.20) {
    const t = rimDist / 0.20
    return {
      mix,
      r: Math.round(255 * (1 - t) + 18 * t),
      g: Math.round(46 * (1 - t) + 240 * t),
      b: Math.round(212 * (1 - t) + 255 * t),
      a: clamp01((1 - t * 0.82) * 0.95 * env * 1.25)
    }
  }
  return { mix, r: 0, g: 0, b: 0, a: 0 }
}

// ---------------------------------------------------------------------------
// CSS SVG masks & clip-paths synchronized with the sculpted shapes above
// ---------------------------------------------------------------------------

function svgMask(content: string): string {
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100' preserveAspectRatio='none'>${content}</svg>`
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
}

/** Vertical dilating feline slit-pupil clip-path matching `evalCatEyePixel`. */
export function catEyeClipPath(progress: number, aspectRatio = 16 / 9): string {
  const p = clamp01(progress)
  if (p <= 0) return 'polygon(50% 50%, 50% 50%, 50% 50%)'
  if (p >= 0.96) return 'polygon(0% 0%, 100% 0%, 100% 100%, 0% 100%)'
  const ratio = Number.isFinite(aspectRatio) && aspectRatio > 0 ? aspectRatio : 16 / 9
  const fit = Math.min(1, ratio)
  const eyeH = 0.045 + 0.30 * Math.min(1, p * 2.15) + p * p * 1.15
  const pupilW = (0.028 + Math.pow(p, 2.05) * 1.95) * fit / ratio
  const pupilH = Math.min(eyeH * 0.96, 0.22 + p * 1.55) * fit
  const steps = 10
  const rightEdge: string[] = []
  const leftEdge: string[] = []
  for (let i = 0; i <= steps; i += 1) {
    const t = -1 + (2 * i) / steps
    const y = Math.max(0, Math.min(100, 50 + t * pupilH * 100))
    const dx = pupilW * Math.max(0, 1 - t * t) * 100
    rightEdge.push(`${Math.min(100, 50 + dx).toFixed(2)}% ${y.toFixed(2)}%`)
    leftEdge.unshift(`${Math.max(0, 50 - dx).toFixed(2)}% ${y.toFixed(2)}%`)
  }
  return `polygon(${[...rightEdge, ...leftEdge].join(', ')})`
}

/** Sculpted trilobed palm + 4 angled toe-bean SVG mask matching `evalCatPawPixel`. */
export function catPawMaskImage(progress: number, aspectRatio = 16 / 9): string {
  const p = clamp01(progress)
  if (p >= 0.96) return svgMask("<rect width='100' height='100' fill='white'/>")
  const ratio = Number.isFinite(aspectRatio) && aspectRatio > 0 ? aspectRatio : 16 / 9
  const scale = catShapeScale(p, ratio)
  const radiusBoost = Math.sqrt(pawMergeFactor(p))
  const tilt = pawTiltRad(p)
  const ct = Math.cos(tilt)
  const st = Math.sin(tilt)
  const shapes = PAW_LOBES.map((lobe) => {
    const scx = lobe.cx * ct + lobe.cy * st
    const scy = -lobe.cx * st + lobe.cy * ct
    const x = (50 + (scx * scale * 100) / ratio).toFixed(2)
    const y = (50 + scy * scale * 100).toFixed(2)
    const rx = ((lobe.rx * radiusBoost * scale * 100) / ratio).toFixed(2)
    const ry = (lobe.ry * radiusBoost * scale * 100).toFixed(2)
    const deg = ((lobe.rot - tilt) * 180 / Math.PI).toFixed(1)
    return `<ellipse cx='${x}' cy='${y}' rx='${rx}' ry='${ry}' transform='rotate(${deg} ${x} ${y})' fill='white'/>`
  }).join('')
  return svgMask(shapes)
}

/** Sculpted cheek-tufted feline head + pointed ears SVG mask matching `evalCatHeadPixel`. */
export function catHeadMaskImage(progress: number, aspectRatio = 16 / 9): string {
  const p = clamp01(progress)
  if (p >= 0.96) return svgMask("<rect width='100' height='100' fill='white'/>")
  const ratio = Number.isFinite(aspectRatio) && aspectRatio > 0 ? aspectRatio : 16 / 9
  const scale = catShapeScale(p, ratio)
  const toX = (u: number): string => (50 + (u * scale * 100) / ratio).toFixed(2)
  const toY = (v: number): string => (50 + v * scale * 100).toFixed(2)
  const cranium = `<ellipse cx='50' cy='${toY(0.03)}' rx='${((0.34 * scale * 100) / ratio).toFixed(2)}' ry='${(0.29 * scale * 100).toFixed(2)}' fill='white'/>`
  const chin = `<ellipse cx='50' cy='${toY(0.165)}' rx='${((0.25 * scale * 100) / ratio).toFixed(2)}' ry='${(0.215 * scale * 100).toFixed(2)}' fill='white'/>`
  const side = (sign: -1 | 1): string => {
    const ear = `<polygon points='${toX(sign * 0.29)},${toY(-0.52)} ${toX(sign * 0.07)},${toY(-0.04)} ${toX(sign * 0.37)},${toY(-0.04)}' fill='white'/>`
    const tuft1 = `<polygon points='${toX(sign * 0.28)},${toY(0.02)} ${toX(sign * 0.44)},${toY(0.075)} ${toX(sign * 0.28)},${toY(0.13)}' fill='white'/>`
    const tuft2 = `<polygon points='${toX(sign * 0.25)},${toY(0.11)} ${toX(sign * 0.40)},${toY(0.165)} ${toX(sign * 0.25)},${toY(0.22)}' fill='white'/>`
    return `${ear}${tuft1}${tuft2}`
  }
  return svgMask(`${cranium}${chin}${side(-1)}${side(1)}`)
}
