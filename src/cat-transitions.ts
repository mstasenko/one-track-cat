import {
  catTailBlend,
  evalCatEyePixel,
  evalCatHeadPixel,
  evalCatPawPixel
} from './cat-shapes'
import {
  catEyeMaskLumExpr,
  catEyeOverlayExprs,
  catHeadMaskLumExpr,
  catHeadOverlayExprs,
  catPawMaskLumExpr,
  catPawOverlayExprs
} from './cat-shape-expressions'

import {
  evalCodeRainPixel,
  codeRainMaskLumExpr,
  codeRainOverlayExprs
} from './code-rain-transition'

export type RichCatTransitionEffect = 'coderain' | 'rainbowtrail' | 'catlaser' | 'catclaw' | 'cateye' | 'catpaw' | 'cathead'

const RICH_CAT_EFFECTS = new Set<string>(['coderain', 'rainbowtrail', 'catlaser', 'catclaw', 'cateye', 'catpaw', 'cathead'])
const CLAW_CENTERS = [-0.5, 0, 0.5] as const
const CLAW_STAGGER = [0, 0.13, 0.26] as const
const RAINBOW_RGB: readonly (readonly [number, number, number])[] = [
  [255, 36, 56],
  [255, 154, 24],
  [255, 240, 42],
  [54, 232, 74],
  [36, 152, 255],
  [162, 64, 255]
]

export function isRichCatTransition(effect: string): effect is RichCatTransitionEffect {
  return RICH_CAT_EFFECTS.has(effect)
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0))
}

/** Mask grid for hard-edged diagonal reveals: a quarter of 1080p, enough to keep their edges clean when scaled up. */
export function fineMaskGrid(width: number, height: number): { w: number; h: number } {
  return height > width ? { w: 270, h: 480 } : { w: 480, h: 270 }
}

function overlayDimensions(width: number, height: number, mode: 'neighbor' | 'bilinear' | 'mask' | 'coderain' | 'cyber'): { w: number; h: number } {
  // Keep the rainbow-trail cat crisp 96x54 pixel art; align code-rain glyphs to exact 4x6 pixel cells on 128x72.
  const longEdge = mode === 'neighbor' ? 96 : mode === 'coderain' ? 128 : mode === 'mask' ? 160 : mode === 'cyber' ? 144 : 120
  const shortEdge = mode === 'neighbor' ? 54 : mode === 'coderain' ? 72 : mode === 'mask' ? 90 : mode === 'cyber' ? 81 : 68
  return height > width ? { w: shortEdge, h: longEdge } : { w: longEdge, h: shortEdge }
}

export interface CatPixelSample {
  /** 0 = outgoing clip A, 1 = incoming clip B. */
  mix: number
  /** Overlay RGBA blended over the transitioned video (alpha in 0..1). */
  r: number
  g: number
  b: number
  a: number
}

function evalRainbowTrailSprite(cx: number, cy: number, p: number, mix: number, endFade: number): CatPixelSample | null {
  const inHead = Math.abs(cx - 0.065) < 0.06 && Math.abs(cy - 0.01) < 0.085
  const inEars = cy > -0.135 && cy < -0.055 && Math.abs(Math.abs(cx - 0.065) - 0.036) < 0.024
  const inEye = (Math.abs(cx - 0.045) < 0.01 || Math.abs(cx - 0.095) < 0.01) && Math.abs(cy - 0.002) < 0.016
  const inCheek = (Math.abs(cx - 0.028) < 0.012 || Math.abs(cx - 0.11) < 0.012) && Math.abs(cy - 0.038) < 0.014
  const inBody = Math.abs(cx + 0.055) < 0.095 && Math.abs(cy) < 0.13
  const inFrost = Math.abs(cx + 0.055) < 0.074 && Math.abs(cy) < 0.098
  const pawShift = Math.sin(p * 30) * 0.015
  const inPaw = cy > 0.115 && cy < 0.165 &&
    (Math.abs(cx + 0.11 + pawShift) < 0.022 || Math.abs(cx + 0.01 - pawShift) < 0.022 || Math.abs(cx - 0.06 + pawShift) < 0.022)
  const inTail = cx < -0.145 && cx > -0.22 && Math.abs(cy - 0.02 - Math.sin(p * 28 + cx * 30) * 0.03) < 0.022

  if (inEye) return { mix, r: 22, g: 22, b: 30, a: endFade }
  if (inCheek) return { mix, r: 255, g: 120, b: 175, a: endFade }
  if (inHead || inEars || inPaw || inTail) return { mix, r: 162, g: 166, b: 178, a: endFade }
  if (inFrost) {
    const sprinkle = ((Math.floor((cx + 1) * 55) * 13 + Math.floor((cy + 1) * 45) * 7) % 11) === 0
    return sprinkle ? { mix, r: 255, g: 45, b: 145, a: endFade } : { mix, r: 255, g: 145, b: 215, a: endFade }
  }
  return inBody ? { mix, r: 240, g: 196, b: 132, a: endFade } : null
}

function evalRainbowTrailPixel(u: number, v: number, p: number): CatPixelSample {
  // Sweep head slightly past the right edge and fade the wake smoothly over the last 16%.
  const headX = -0.18 + p * 1.62
  const endFade = clamp01((1 - p) / 0.16)
  const mix = Math.max(u < headX - 0.04 ? 1 : 0, catTailBlend(p))
  const cx = u - headX
  const cy = v - 0.5 - Math.sin(p * 26) * 0.025
  const sprite = evalRainbowTrailSprite(cx, cy, p, mix, endFade)
  if (sprite) return sprite

  const waveY = v - 0.5 + Math.sin(u * 20 - p * 28) * 0.045
  if (cx < -0.02 && cx > -0.78 && Math.abs(waveY) < 0.48) {
    const idx = Math.max(0, Math.min(5, Math.floor(((waveY + 0.48) / 0.96) * 6)))
    const [r, g, b] = RAINBOW_RGB[idx] ?? [255, 255, 255]
    return { mix, r, g, b, a: 0.92 * clamp01((cx + 0.78) / 0.18) * endFade }
  }
  const sx = Math.floor(u * 24)
  const sy = Math.floor(v * 14)
  const star = Math.sin(sx * 19.3 + sy * 41.7) > 0.93 && Math.sin(p * 20 + sx + sy) > 0.25 && Math.abs(cx) < 0.55
  return star ? { mix, r: 255, g: 252, b: 210, a: 0.95 * endFade } : { mix, r: 0, g: 0, b: 0, a: 0 }
}

function evalCatLaserPixel(u: number, v: number, p: number): CatPixelSample {
  const sweep = p * 1.45
  const d1 = Math.abs((u + v) * 0.72 - sweep)
  const d2 = Math.abs(((1 - u) + v) * 0.72 - sweep)
  const beam = Math.min(d1, d2)
  const revealed = (u + v) * 0.72 < sweep || ((1 - u) + v) * 0.72 < sweep ? 1 : 0
  const mix = Math.max(revealed, catTailBlend(p))
  const env = Math.sin(Math.PI * p)
  const eyeGlow = Math.exp(-(((u - 0.43) ** 2 + (v - 0.16) ** 2) / 0.0022)) +
    Math.exp(-(((u - 0.57) ** 2 + (v - 0.16) ** 2) / 0.0022))
  const eyeAlpha = clamp01(eyeGlow * env)
  const core = Math.exp(-((beam / 0.022) ** 2)) * env
  const halo = Math.exp(-((beam / 0.075) ** 2)) * env
  const alpha = clamp01(Math.max(halo * 0.95, eyeAlpha))
  if (alpha < 0.02) return { mix, r: 0, g: 0, b: 0, a: 0 }
  return {
    mix,
    r: 255,
    g: Math.min(255, Math.round(35 + core * 220 + eyeAlpha * 160)),
    b: Math.min(255, Math.round(45 + core * 200)),
    a: alpha
  }
}

function evalCatClawPixel(u: number, v: number, p: number): CatPixelSample {
  const stroke = (u + v) * 0.5
  const diag = v - u
  let revealed = false
  let rimGlow = 0
  for (let i = 0; i < 3; i += 1) {
    const center = CLAW_CENTERS[i] ?? 0
    const s = clamp01((p - (CLAW_STAGGER[i] ?? 0)) * 1.35)
    if (s <= 0) continue
    const halfBand = 0.05 + s * s * 0.48
    const dist = Math.abs(diag - center)
    const reach = s * 1.4
    if (stroke < reach && dist < halfBand) revealed = true
    if (stroke < reach + 0.08 && s < 0.92) {
      const edgeDist = Math.abs(dist - halfBand)
      const tipBoost = stroke > reach - 0.15 ? 1.35 : 0.9
      rimGlow = Math.max(rimGlow, Math.exp(-((edgeDist / 0.032) ** 2)) * tipBoost * (1 - s * 0.65))
    }
  }
  const alpha = clamp01(rimGlow)
  return {
    mix: Math.max(revealed ? 1 : 0, catTailBlend(p)),
    r: 255,
    g: Math.min(255, Math.round(165 + alpha * 90)),
    b: Math.min(255, Math.round(40 + alpha * 180)),
    a: alpha
  }
}

/** Shared per-pixel evaluator for the live Canvas 2D preview of all 6 visually rich cat transitions. */
export function evaluateRichCatPixel(
  effect: RichCatTransitionEffect,
  u: number,
  v: number,
  progress: number,
  aspectRatio = 16 / 9
): CatPixelSample {
  const p = clamp01(progress)
  if (effect === 'coderain') return evalCodeRainPixel(u, v, p, aspectRatio)
  if (effect === 'rainbowtrail') return evalRainbowTrailPixel(u, v, p)
  if (effect === 'catlaser') return evalCatLaserPixel(u, v, p)
  if (effect === 'catclaw') return evalCatClawPixel(u, v, p)
  if (effect === 'cateye') return evalCatEyePixel(u, v, p, aspectRatio)
  if (effect === 'catpaw') return evalCatPawPixel(u, v, p, aspectRatio)
  return evalCatHeadPixel(u, v, p, aspectRatio)
}

function rgbaOverlayPipeline(
  baseSteps: string[],
  baseLabel: string,
  overlayLabel: string,
  mixed: string,
  fps: number,
  duration: number,
  width: number,
  height: number,
  rExpr: string,
  gExpr: string,
  bExpr: string,
  aExpr: string,
  scaleFlags: 'neighbor' | 'bilinear'
): string[] {
  // Pad synthetic overlay streams by +1 frame so `overlay=shortest=1` evaluates the final p=1 frame cleanly.
  const streamDur = (Math.max(0.05, duration) + 1 / Math.max(1, fps)).toFixed(6)
  const { w: ow, h: oh } = overlayDimensions(width, height, scaleFlags)
  return [
    ...baseSteps,
    `color=c=black@0:s=${ow}x${oh}:r=${fps}:d=${streamDur},format=rgba,` +
      `geq=r='${rExpr}':g='${gExpr}':b='${bExpr}':a='${aExpr}',` +
      `scale=${width}:${height}:flags=${scaleFlags}${overlayLabel}`,
    `${baseLabel}${overlayLabel}overlay=shortest=1:format=auto,format=yuv420p${mixed}`
  ]
}

function rainbowTrailFilters(
  outgoingInput: string,
  incomingInput: string,
  outgoing: string,
  mixed: string,
  fps: number,
  duration: number,
  width: number,
  height: number
): string[] {
  const safeDur = Math.max(0.05, duration)
  const p = `min(1,T/${safeDur})`
  const endFade = `clip((1-${p})/0.16,0,1)`
  const cx = `((X/W)-(-0.18+${p}*1.62))`
  const cy = `((Y/H)-0.5-0.025*sin(${p}*26))`
  const ry = `((Y/H)-0.5+0.045*sin((X/W)*20-${p}*28))`
  const inRb = `(lt(${cx},-0.02)*gt(${cx},-0.78)*lt(abs(${ry}),0.48))`
  const stripe = `floor((${ry}+0.48)/0.16)`
  const inBody = `(lt(abs(${cx}+0.055),0.095)*lt(abs(${cy}),0.13))`
  const inFrost = `(lt(abs(${cx}+0.055),0.074)*lt(abs(${cy}),0.098))`
  const inHead = `(lt(abs(${cx}-0.065),0.06)*lt(abs(${cy}-0.01),0.085))`
  const inEars = `(gt(${cy},-0.135)*lt(${cy},-0.055)*lt(abs(abs(${cx}-0.065)-0.036),0.024))`
  const inEye = `((lt(abs(${cx}-0.045),0.01)+lt(abs(${cx}-0.095),0.01))*lt(abs(${cy}-0.002),0.016))`
  const inCheek = `((lt(abs(${cx}-0.028),0.012)+lt(abs(${cx}-0.11),0.012))*lt(abs(${cy}-0.038),0.014))`
  const inPaw = `(gt(${cy},0.115)*lt(${cy},0.165)*(lt(abs(${cx}+0.11),0.022)+lt(abs(${cx}+0.01),0.022)+lt(abs(${cx}-0.06),0.022)))`
  const inTail = `(lt(${cx},-0.145)*gt(${cx},-0.22)*lt(abs(${cy}-0.02),0.022))`
  const rRb = `(eq(${stripe},0)*255+eq(${stripe},1)*255+eq(${stripe},2)*255+eq(${stripe},3)*54+eq(${stripe},4)*36+eq(${stripe},5)*162)`
  const gRb = `(eq(${stripe},0)*36+eq(${stripe},1)*154+eq(${stripe},2)*240+eq(${stripe},3)*232+eq(${stripe},4)*152+eq(${stripe},5)*64)`
  const bRb = `(eq(${stripe},0)*56+eq(${stripe},1)*24+eq(${stripe},2)*42+eq(${stripe},3)*74+eq(${stripe},4)*255+eq(${stripe},5)*255)`
  const rExpr = `if(${inEye},22,if(${inCheek},255,if(${inHead}+${inEars}+${inPaw}+${inTail},162,if(${inFrost},255,if(${inBody},240,if(${inRb},${rRb},0))))))`
  const gExpr = `if(${inEye},22,if(${inCheek},120,if(${inHead}+${inEars}+${inPaw}+${inTail},166,if(${inFrost},145,if(${inBody},196,if(${inRb},${gRb},0))))))`
  const bExpr = `if(${inEye},30,if(${inCheek},175,if(${inHead}+${inEars}+${inPaw}+${inTail},178,if(${inFrost},215,if(${inBody},132,if(${inRb},${bRb},0))))))`
  const tailSoft = `clip((${cx}+0.78)/0.18,0,1)`
  const aExpr = `if(${inHead}+${inEars}+${inPaw}+${inTail}+${inBody},clip(255*${endFade},0,255),if(${inRb},clip(235*${tailSoft}*${endFade},0,255),0))`
  const baseLabel = `[${outgoing}rainbowbase]`
  // Lock the incoming reveal right behind the rainbow-trail cat's left-to-right flight (-0.18 + p*1.62 - 0.04). Columns only: a
  // full-width, two-row mask keeps every column exact.
  const reveal = maskedRevealFilters(outgoingInput, incomingInput, `${outgoing}rainbow`, baseLabel, fps, duration, width, height,
    `255*lt(X/W,${p}*1.62-0.22)`, { w: width, h: 2 }, 'neighbor')
  return rgbaOverlayPipeline(reveal, baseLabel, `[${outgoing}rainbow]`, mixed, fps, duration, width, height, rExpr, gExpr, bExpr, aExpr, 'neighbor')
}

function catLaserFilters(
  outgoingInput: string,
  incomingInput: string,
  outgoing: string,
  mixed: string,
  fps: number,
  duration: number,
  width: number,
  height: number
): string[] {
  const safeDur = Math.max(0.05, duration)
  const p = `min(1,T/${safeDur})`
  const sweep = `(${p}*1.45)`
  const beam = `min(abs((X/W+Y/H)*0.72-${sweep}),abs((1-X/W+Y/H)*0.72-${sweep}))`
  const env = `sin(PI*${p})`
  const eyeGlow = `((exp(-(pow(X/W-0.43,2)+pow(Y/H-0.16,2))/0.0022)+exp(-(pow(X/W-0.57,2)+pow(Y/H-0.16,2))/0.0022))*${env})`
  const core = `(exp(-pow(${beam}/0.022,2))*${env})`
  const halo = `(exp(-pow(${beam}/0.075,2))*${env})`
  const baseLabel = `[${outgoing}laserbase]`
  const reveal = maskedRevealFilters(outgoingInput, incomingInput, `${outgoing}laser`, baseLabel, fps, duration, width, height,
    `255*gt(lt((X/W+Y/H)*0.72,${sweep})+lt((1-X/W+Y/H)*0.72,${sweep}),0)`, fineMaskGrid(width, height), 'bilinear')
  return rgbaOverlayPipeline(
    reveal, baseLabel, `[${outgoing}laser]`, mixed, fps, duration, width, height,
    '255', `clip(35+${core}*220+${eyeGlow}*160,0,255)`, `clip(45+${core}*200,0,255)`,
    `clip(max(${halo}*245,${eyeGlow}*245),0,255)`, 'bilinear'
  )
}

function clawGlowExpr(p: string): string {
  const terms = CLAW_CENTERS.map((center, index) => {
    const s = `clip((${p}-${CLAW_STAGGER[index] ?? 0})*1.35,0,1)`
    const halfBand = `(0.05+pow(${s},2)*0.48)`
    const edgeDist = `abs(abs(Y/H-X/W-(${center}))-${halfBand})`
    return `(lt((X/W+Y/H)*0.5,${s}*1.4+0.08)*gt(${s},0)*lt(${s},0.92)*exp(-pow(${edgeDist}/0.036,2))*(1-${s}*0.65))`
  })
  return `max(max(${terms[0] ?? '0'},${terms[1] ?? '0'}),${terms[2] ?? '0'})`
}

/**
 * Reveals the incoming clip through a gray `geq` mask (255 = incoming) evaluated on a small grid and scaled up, instead of
 * a per-pixel full-resolution `xfade` expression. The mask sees the grid's X/W, Y/H, T and N; `out` stays 4:2:0.
 */
export function maskedRevealFilters(
  outgoingInput: string,
  incomingInput: string,
  tag: string,
  out: string,
  fps: number,
  duration: number,
  width: number,
  height: number,
  maskLumExpr: string,
  grid: { w: number; h: number },
  flags: 'neighbor' | 'bilinear'
): string[] {
  const streamDur = (Math.max(0.05, duration) + 1 / Math.max(1, fps)).toFixed(6)
  return [
    `${incomingInput}format=yuva420p[${tag}inyuva]`,
    `color=c=black:s=${grid.w}x${grid.h}:r=${fps}:d=${streamDur},format=gray,` +
      `geq=lum='${maskLumExpr}',scale=${width}:${height}:flags=${flags}[${tag}mask]`,
    `[${tag}inyuva][${tag}mask]alphamerge[${tag}inmask]`,
    `${outgoingInput}[${tag}inmask]overlay=shortest=1:format=auto${out}`
  ]
}

/** Shared fast FFmpeg pipeline: compact gray `geq` alpha-mask merge + RGBA glow overlay. */
export function maskedShapeOverlayPipeline(
  outgoingInput: string,
  incomingInput: string,
  outgoing: string,
  mixed: string,
  fps: number,
  duration: number,
  width: number,
  height: number,
  maskLumExpr: string,
  overlay: { r: string; g: string; b: string; a: string },
  overlayMode: 'bilinear' | 'coderain' | 'cyber' = 'bilinear'
): string[] {
  const streamDur = (Math.max(0.05, duration) + 1 / Math.max(1, fps)).toFixed(6)
  const isCodeRain = overlayMode === 'coderain'
  const grid = overlayDimensions(width, height, isCodeRain ? 'coderain' : 'mask')
  const { w: ow, h: oh } = overlayDimensions(width, height, overlayMode)
  const overlayFlags = isCodeRain ? 'neighbor' : 'bilinear'
  const baseLabel = `[${outgoing}catbase]`
  const overlayLabel = `[${outgoing}catfx]`
  return [
    ...maskedRevealFilters(outgoingInput, incomingInput, outgoing, baseLabel, fps, duration, width, height, maskLumExpr, grid, overlayFlags),
    `color=c=black@0:s=${ow}x${oh}:r=${fps}:d=${streamDur},format=rgba,` +
      `geq=r='${overlay.r}':g='${overlay.g}':b='${overlay.b}':a='${overlay.a}',` +
      `scale=${width}:${height}:flags=${overlayFlags}${overlayLabel}`,
    `${baseLabel}${overlayLabel}overlay=shortest=1:format=auto,format=yuv420p${mixed}`
  ]
}

/** Builds visually rich FFmpeg RGBA overlay pipelines for the rainbow trail, laser eyes, and glowing cat masks. */
export function richCatOverlayFilters(
  effect: string,
  outgoingInput: string,
  incomingInput: string,
  outgoing: string,
  mixed: string,
  fps: number,
  duration: number,
  width: number,
  height: number,
  baseMaskExpr?: (p: string) => string
): string[] | null {
  if (effect === 'rainbowtrail') return rainbowTrailFilters(outgoingInput, incomingInput, outgoing, mixed, fps, duration, width, height)
  if (effect === 'catlaser') return catLaserFilters(outgoingInput, incomingInput, outgoing, mixed, fps, duration, width, height)
  const safeDur = Math.max(0.05, duration)
  const p = `min(1,T/${safeDur})`
  const aspect = height > 0 ? width / height : 16 / 9
  if (effect === 'coderain') {
    return maskedShapeOverlayPipeline(
      outgoingInput, incomingInput, outgoing, mixed, fps, duration, width, height,
      codeRainMaskLumExpr(p, aspect), codeRainOverlayExprs(p, aspect), 'coderain'
    )
  }
  if (effect === 'cateye') {
    return maskedShapeOverlayPipeline(
      outgoingInput, incomingInput, outgoing, mixed, fps, duration, width, height,
      catEyeMaskLumExpr(p, aspect), catEyeOverlayExprs(p, aspect)
    )
  }
  if (effect === 'catpaw') {
    return maskedShapeOverlayPipeline(
      outgoingInput, incomingInput, outgoing, mixed, fps, duration, width, height,
      catPawMaskLumExpr(p, aspect), catPawOverlayExprs(p, aspect)
    )
  }
  if (effect === 'cathead') {
    return maskedShapeOverlayPipeline(
      outgoingInput, incomingInput, outgoing, mixed, fps, duration, width, height,
      catHeadMaskLumExpr(p, aspect), catHeadOverlayExprs(p, aspect)
    )
  }
  if (effect === 'catclaw' && baseMaskExpr) {
    const baseLabel = `[${outgoing}catbase]`
    const reveal = maskedRevealFilters(outgoingInput, incomingInput, `${outgoing}claw`, baseLabel, fps, duration, width, height,
      baseMaskExpr(p), fineMaskGrid(width, height), 'bilinear')
    const glow = clawGlowExpr(p)
    return rgbaOverlayPipeline(reveal, baseLabel, `[${outgoing}clawfx]`, mixed, fps, duration, width, height,
      '255', `clip(165+${glow}*90,0,255)`, `clip(40+${glow}*180,0,255)`, `clip(${glow}*240,0,255)`, 'bilinear')
  }
  return null
}
