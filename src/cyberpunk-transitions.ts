/**
 * Four Cyberpunk-styled transitions shared across floating Canvas 2D preview,
 * GPU WebGL main-player shader, CSS fallback masks, and fast FFmpeg export:
 *   - `cyberglitch`: horizontal RGB chromatic split + tearing slices + neon bursts
 *   - `cyberscan`: sweeping cyan-magenta holographic laser scanner + HUD grid
 *   - `holowipe`: flickering cyan CRT hologram scanlines + vertical data bars
 *   - `datamosh`: hyper-drive radial chromatic aberration warp + neon corner bloom
 */

import { maskedShapeOverlayPipeline } from './cat-transitions'
import { clipFadeFilter } from './clip-fade'

export type CyberpunkTransitionEffect = 'cyberglitch' | 'cyberscan' | 'holowipe' | 'datamosh'

const CYBERPUNK_EFFECTS = new Set<string>(['cyberglitch', 'cyberscan', 'holowipe', 'datamosh'])

export function isCyberpunkTransition(effect: string): effect is CyberpunkTransitionEffect {
  return CYBERPUNK_EFFECTS.has(effect)
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0))
}

export interface CyberpunkPixelSample {
  /** UV offsets for R, G, B channels (enables true chromatic aberration!). */
  duR: number
  duG: number
  duB: number
  dvR: number
  dvG: number
  dvB: number
  /** 0 = outgoing clip A, 1 = incoming clip B. */
  mix: number
  /** Additive/blended neon overlay tint (alpha in 0..1). */
  r: number
  g: number
  b: number
  a: number
}

function zeroSample(mix: number, r = 0, g = 0, b = 0, a = 0): CyberpunkPixelSample {
  return { duR: 0, duG: 0, duB: 0, dvR: 0, dvG: 0, dvB: 0, mix, r, g, b, a }
}

function holoColumnThreshold(col: number): number {
  return Math.abs(Math.sin(col * 19.37 + Math.sin(col * 6.13) * 3.7)) * 0.68
}

/** Per-pixel evaluator used by Canvas 2D floating preview & CPU fallback. */
export function evaluateCyberpunkPixel(
  effect: CyberpunkTransitionEffect,
  u: number,
  v: number,
  progress: number,
  aspectRatio = 16 / 9
): CyberpunkPixelSample {
  const p = clamp01(progress)
  const env = Math.sin(Math.PI * p)
  const ratio = Number.isFinite(aspectRatio) && aspectRatio > 0 ? aspectRatio : 16 / 9

  if (effect === 'cyberglitch') {
    const band = Math.min(19, Math.max(0, Math.floor(v * 20)))
    const step = Math.floor(p * 16)
    const h = Math.sin(band * 27.3 + step * 11.7)
    const tear = Math.abs(h) > 0.52 ? Math.sign(h) * 0.085 * env : 0
    const ca = 0.028 * env
    // Coprime stride 7 over 20 bands spreads switch thresholds evenly across 0.08..0.80.
    const threshold = (((band * 7 + 3) % 20) / 19) * 0.72 + 0.08
    const mix = p > threshold ? 1 : clamp01((p - 0.82) / 0.18)
    const flashBar = Math.abs(h) > 0.84 && Math.sin(u * 11 + band * 2.7 + step * 5.3) > 0.38
    const cyan = h > 0
    return {
      duR: tear + ca, duG: tear, duB: tear - ca,
      dvR: 0, dvG: 0, dvB: 0,
      mix,
      r: flashBar ? (cyan ? 0 : 255) : 0,
      g: flashBar ? (cyan ? 245 : 36) : 0,
      b: flashBar ? (cyan ? 255 : 204) : 0,
      a: flashBar ? 0.58 * env : 0
    }
  }

  if (effect === 'cyberscan') {
    const scanY = -0.08 + p * 1.2
    const dist = v - scanY
    const mix = v < scanY ? clamp01(p / 0.05) : clamp01((p - 0.86) / 0.14)
    const core = Math.exp(-((dist / 0.016) ** 2)) * env
    const trail = dist < 0 && dist > -0.24 ? Math.pow(1 + dist / 0.24, 1.8) * env : 0
    const gridX = Math.abs(((u * (ratio < 1 ? 8 : 14)) % 1) - 0.5) > 0.45
    const gridY = Math.abs(((v * 10) % 1) - 0.5) > 0.44
    const grid = (gridX || gridY) && Math.abs(dist) < 0.20 ? 0.42 * (1 - Math.abs(dist) / 0.20) * env : 0
    const alpha = clamp01(Math.max(core * 0.96, trail * 0.72, grid))
    if (alpha < 0.02) return zeroSample(mix)
    const r = Math.min(255, Math.round(core * 235 + trail * 255))
    const g = Math.min(255, Math.round(core * 255 + trail * 42 + grid * 230))
    const b = Math.min(255, Math.round(core * 255 + trail * 212 + grid * 255))
    return zeroSample(mix, r, g, b, alpha)
  }

  if (effect === 'holowipe') {
    const cols = ratio < 1 ? 14 : 24
    const col = Math.min(cols - 1, Math.max(0, Math.floor(u * cols)))
    const thresh = holoColumnThreshold(col)
    const localP = clamp01((p - thresh) / 0.30)
    const mix = Math.max(localP, clamp01((p - 0.82) / 0.18))
    const activeEdge = Math.sin(Math.PI * localP)
    const scanline = 0.5 + 0.5 * Math.sin(v * 165 + p * 22)
    const jitter = activeEdge * Math.sin(v * 48 + p * 35) * 0.016
    const edgeGlow = activeEdge * (0.45 + 0.55 * scanline)
    const a = clamp01(edgeGlow * 0.82 * Math.min(1, env * 1.4))
    return {
      duR: jitter, duG: jitter * 0.5, duB: -jitter,
      dvR: 0, dvG: 0, dvB: 0,
      mix,
      r: Math.round(28 + activeEdge * 72),
      g: 242,
      b: 255,
      a
    }
  }

  // `datamosh` ("Neon warp"): hyper-drive radial chromatic aberration lens warp (tapered near edges).
  const dx = (u - 0.5) * 2 * ratio
  const dy = (v - 0.5) * 2
  const diag = Math.hypot(ratio, 1)
  const r = Math.hypot(dx, dy) / diag
  const invR = r > 1e-4 ? 1 / (r * diag) : 0
  const edgeFade = clamp01(Math.min(u, 1 - u, v, 1 - v) / 0.14)
  const warp = Math.pow(r, 1.35) * 0.22 * env * edgeFade
  const ux = dx * invR
  const uy = dy * invR
  const mix = p * p * (3 - 2 * p)
  const cornerBloom = clamp01((r - 0.52) / 0.48) * env
  const magenta = u < 0.5 ? 1 : 0
  return {
    duR: ux * warp * 1.38, duG: ux * warp, duB: ux * warp * 0.62,
    dvR: uy * warp * 1.38, dvG: uy * warp, dvB: uy * warp * 0.62,
    mix,
    r: magenta ? 255 : 18,
    g: magenta ? 38 : 238,
    b: magenta ? 208 : 255,
    a: cornerBloom * 0.42
  }
}

/** Inline SVG mask fallback for CSS preview when WebGL is unavailable. */
export function cyberpunkMaskImage(effect: CyberpunkTransitionEffect, progress: number, aspectRatio = 16 / 9): string {
  const p = clamp01(progress)
  if (p >= 0.96) {
    const full = "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100' preserveAspectRatio='none'><rect width='100' height='100' fill='white'/></svg>"
    return `url("data:image/svg+xml,${encodeURIComponent(full)}")`
  }
  const rects: string[] = []
  if (effect === 'holowipe') {
    const cols = aspectRatio < 1 ? 14 : 24
    const w = 100 / cols
    for (let col = 0; col < cols; col += 1) {
      if (p > holoColumnThreshold(col) + 0.14) {
        rects.push(`<rect x='${(col * w).toFixed(2)}' y='0' width='${(w + 0.2).toFixed(2)}' height='100' fill='white'/>`)
      }
    }
  } else if (effect === 'cyberglitch') {
    const bands = 20
    const h = 100 / bands
    for (let band = 0; band < bands; band += 1) {
      if (p > (((band * 7 + 3) % 20) / 19) * 0.72 + 0.08) {
        rects.push(`<rect x='0' y='${(band * h).toFixed(2)}' width='100' height='${(h + 0.4).toFixed(2)}' fill='white'/>`)
      }
    }
  } else {
    const scanH = clamp01(-0.08 + p * 1.2) * 100
    if (scanH > 0.2) rects.push(`<rect x='0' y='0' width='100' height='${scanH.toFixed(2)}' fill='white'/>`)
  }
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100' preserveAspectRatio='none'>${rects.join('')}</svg>`
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
}

/** Peak band tear of Cyberpunk glitch in output pixels: export and the main player's shader both use it. */
export function glitchTearPixels(width: number, height: number): number {
  return Math.min(64, Math.max(4, Math.round(Math.min(width, height) * 0.08)))
}

// ---------------------------------------------------------------------------
// Fast FFmpeg filter-graph pipelines (all stateless, compact grids + native SIMD)
// ---------------------------------------------------------------------------

const UX = '((X+0.5)/W)'
const VY = '((Y+0.5)/H)'

function gridSize(width: number, height: number, longEdge: number, shortEdge: number): { w: number; h: number } {
  return height > width ? { w: shortEdge, h: longEdge } : { w: longEdge, h: shortEdge }
}

/** Fades a `chromashift` copy into `input` by `sin(PI * p)` so p=0 and p=1 are 100% clean. */
export function envelopeChromaFilters(
  input: string,
  tag: string,
  shift: number,
  fps: number,
  safeDur: number,
  streamDur: string,
  width: number,
  height: number,
  output: string
): string[] {
  const clean = `[${tag}ec0]`
  const shifted = `[${tag}ec1]`
  const alpha = `[${tag}eca]`
  const masked = `[${tag}ecm]`
  return [
    `${input}split=2${clean}[${tag}ecs]`,
    `[${tag}ecs]chromashift=cbh=${shift}:crh=-${shift},format=yuva420p${shifted}`,
    `color=c=black:s=16x16:r=${fps}:d=${streamDur},format=gray,geq=lum='round(255*sin(PI*min(1,T/${safeDur})))',scale=${width}:${height}:flags=neighbor${alpha}`,
    `${shifted}${alpha}alphamerge${masked}`,
    `${clean}${masked}overlay=shortest=1:format=auto,format=yuv420p${output}`
  ]
}

/** Builds fast FFmpeg filter steps for the 4 Cyberpunk transitions (`null` otherwise). */
export function cyberpunkTransitionFilters(
  effect: string,
  outgoingInput: string,
  incomingInput: string,
  outgoing: string,
  incoming: string,
  mixed: string,
  fps: number,
  duration: number,
  width: number,
  height: number
): string[] | null {
  if (!isCyberpunkTransition(effect)) return null
  const safeDur = Math.max(0.05, duration)
  const streamDur = (safeDur + 1 / Math.max(1, fps)).toFixed(6)
  const p = `min(1,T/${safeDur})`
  const env = `sin(PI*${p})`
  const aspect = height > 0 ? width / height : 16 / 9
  const shortDim = Math.min(width, height)

  if (effect === 'cyberglitch') {
    const shift = Math.max(2, Math.round(shortDim / 72))
    const tearAmp = glitchTearPixels(width, height)
    const { w: mw, h: mh } = gridSize(width, height, 160, 90)
    const band = `min(19,floor(${VY}*20))`
    const step = `floor(${p}*16)`
    const h = `sin(${band}*27.3+${step}*11.7)`
    const thresh = `(mod(${band}*7+3,20)/19*0.72+0.08)`
    const maskLum = `round(255*if(gt(${p},${thresh}),1,clip((${p}-0.82)/0.18,0,1)))`
    const flash = `(gt(abs(${h}),0.84)*gt(sin(${UX}*11+${band}*2.7+${step}*5.3),0.38))`
    const cyan = `gt(${h},0)`
    const tearDelta = `(gt(abs(${h}),0.52)*if(gt(${h},0),1,-1)*${tearAmp}*${env})`
    const preChroma = `[${outgoing}cgp]`
    const postChroma = `[${outgoing}cgc]`
    const tearX = `[${outgoing}cgx]`
    const tearY = `[${outgoing}cgy]`
    return [
      ...maskedShapeOverlayPipeline(
        outgoingInput, incomingInput, outgoing, preChroma, fps, duration, width, height, maskLum,
        { r: `if(${cyan},0,255)`, g: `if(${cyan},245,36)`, b: `if(${cyan},255,204)`, a: `if(${flash},clip(155*${env},0,255),0)` },
        'cyber'
      ),
      ...envelopeChromaFilters(preChroma, `${outgoing}cg`, shift, fps, safeDur, streamDur, width, height, postChroma),
      `color=c=gray:s=${mw}x${mh}:r=${fps}:d=${streamDur},format=yuv420p,geq=lum='clip(128+${tearDelta},0,255)':cb='clip(128+${tearDelta}/2,0,255)':cr='clip(128+${tearDelta}/2,0,255)',scale=${width}:${height}:flags=neighbor${tearX}`,
      // displace treats 128 as no shift; limited-range "gray" is 126 and would move the picture 2 rows.
      `color=c=gray:s=${width}x${height}:r=${fps}:d=${streamDur},format=yuv420p,lutyuv=y=128:u=128:v=128${tearY}`,
      `${postChroma}${tearX}${tearY}displace=edge=mirror,format=yuv420p${mixed}`
    ]
  }

  if (effect === 'cyberscan') {
    const scanY = `(-0.08+${p}*1.20)`
    const dist = `(${VY}-${scanY})`
    const maskLum = `round(255*if(lt(${VY},${scanY}),clip(${p}/0.05,0,1),clip((${p}-0.86)/0.14,0,1)))`
    const core = `(exp(-pow(${dist}/0.018,2))*${env})`
    const trail = `(lt(${dist},0)*gt(${dist},-0.24)*pow(clip(1+${dist}/0.24,0,1),1.8)*${env})`
    const cols = aspect < 1 ? 8 : 14
    const grid = `((gt(abs(mod(${UX}*${cols},1)-0.5),0.44)+gt(abs(mod(${VY}*10,1)-0.5),0.43))*lt(abs(${dist}),0.20)*clip(1-abs(${dist})/0.20,0,1)*0.42*${env})`
    return maskedShapeOverlayPipeline(
      outgoingInput, incomingInput, outgoing, mixed, fps, duration, width, height, maskLum,
      {
        r: `clip(${core}*235+${trail}*255,0,255)`,
        g: `clip(${core}*255+${trail}*42+${grid}*230,0,255)`,
        b: `clip(${core}*255+${trail}*212+${grid}*255,0,255)`,
        a: `clip(max(max(${core}*245,${trail}*185),${grid}*255),0,255)`
      },
      'cyber'
    )
  }

  if (effect === 'holowipe') {
    const cols = aspect < 1 ? 14 : 24
    const col = `min(${cols - 1},floor(${UX}*${cols}))`
    const thresh = `(abs(sin(${col}*19.37+sin(${col}*6.13)*3.7))*0.68)`
    const localP = `clip((${p}-${thresh})/0.30,0,1)`
    const maskLum = `round(255*max(${localP},clip((${p}-0.82)/0.18,0,1)))`
    const edge = `sin(PI*${localP})`
    const scan = `(0.5+0.5*sin(${VY}*165+${p}*22))`
    return maskedShapeOverlayPipeline(
      outgoingInput, incomingInput, outgoing, mixed, fps, duration, width, height, maskLum,
      {
        r: `clip(28+${edge}*72,0,255)`,
        g: '242',
        b: '255',
        a: `clip(${edge}*(0.45+0.55*${scan})*210*min(1,${env}*1.4),0,255)`
      },
      'cyber'
    )
  }

  // `datamosh` ("Neon warp"): resolution-scaled radial warp (border-tapered) + env-gated chroma + neon bloom.
  const { w: mw, h: mh } = gridSize(width, height, 160, 90)
  const diag = Math.hypot(aspect, 1).toFixed(4)
  const dx = `((X/W-0.5)*2*${aspect.toFixed(4)})`
  const dy = '((Y/H-0.5)*2)'
  const r = `(hypot(${dx},${dy})/${diag})`
  const edgeFade = 'clip(min(min(X/W,1-X/W),min(Y/H,1-Y/H))/0.14,0,1)'
  const warpAmp = Math.min(96, Math.max(8, Math.round(shortDim * 0.14)))
  const push = `(${warpAmp}*pow(${r},1.35)*${env}*${edgeFade}/max(0.01,${r}*${diag}))`
  const map = (delta: string): string =>
    `geq=lum='clip(128+(${delta}),0,255)':cb='clip(128+(${delta})/2,0,255)':cr='clip(128+(${delta})/2,0,255)'`
  const shift = Math.max(2, Math.round(shortDim / 80))
  const xm1 = `[${outgoing}dx1]`, xm2 = `[${outgoing}dx2]`
  const ym1 = `[${outgoing}dy1]`, ym2 = `[${outgoing}dy2]`
  const ow = `[${outgoing}dw]`, iw = `[${incoming}dw]`
  const base = `[${outgoing}dbase]`, chroma = `[${outgoing}dchr]`, fx = `[${outgoing}dfx]`
  const bloom = `(clip((${r}-0.52)/0.48,0,1)*${env})`
  return [
    `color=c=gray:s=${mw}x${mh}:r=${fps}:d=${streamDur},format=yuv420p,${map(`${dx}*${push}`)},scale=${width}:${height},split=2${xm1}${xm2}`,
    `color=c=gray:s=${mw}x${mh}:r=${fps}:d=${streamDur},format=yuv420p,${map(`${dy}*${push}`)},scale=${width}:${height},split=2${ym1}${ym2}`,
    `${outgoingInput}${xm1}${ym1}displace=edge=mirror${ow}`,
    `${incomingInput}${xm2}${ym2}displace=edge=mirror${iw}`,
    `${ow}${iw}${clipFadeFilter(`${outgoing}dmfade`, safeDur, fps)}${base}`,
    ...envelopeChromaFilters(base, `${outgoing}dm`, shift, fps, safeDur, streamDur, width, height, chroma),
    `color=c=black@0:s=${mw}x${mh}:r=${fps}:d=${streamDur},format=rgba,geq=r='if(lt(X/W,0.5),255,18)':g='if(lt(X/W,0.5),38,238)':b='if(lt(X/W,0.5),208,255)':a='clip(${bloom}*108,0,255)',scale=${width}:${height}:flags=bilinear${fx}`,
    `${chroma}${fx}overlay=shortest=1:format=auto,format=yuv420p${mixed}`
  ]
}
