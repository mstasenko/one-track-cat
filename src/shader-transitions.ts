export type ShaderTransitionEffect = 'vortex' | 'ripple' | 'shockwave' | 'hexshatter'

const SHADER_EFFECTS = new Set<string>(['vortex', 'ripple', 'shockwave', 'hexshatter'])

export function isShaderTransition(effect: string): effect is ShaderTransitionEffect {
  return SHADER_EFFECTS.has(effect)
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0))
}

function mapDimensions(width: number, height: number): { w: number; h: number } {
  return height > width ? { w: 90, h: 160 } : { w: 160, h: 90 }
}

/**
 * Shared per-pixel displacement & mix evaluator used by the live Canvas 2D
 * preview shader. Uses circular aspect-normalized radii matching FFmpeg export.
 */
export function evaluateShaderPixel(
  effect: ShaderTransitionEffect,
  u: number,
  v: number,
  progress: number,
  aspectRatio = 16 / 9
): { du: number; dv: number; mix: number; flash: number } {
  const p = clamp01(progress)
  const ratio = Number.isFinite(aspectRatio) && aspectRatio > 0 ? aspectRatio : 16 / 9
  const dx = (u - 0.5) * 2 * ratio
  const dy = (v - 0.5) * 2
  const diag = Math.hypot(ratio, 1)
  // Normalized circular radius: 0 at center, 1.0 at all four frame corners.
  const r = Math.hypot(dx, dy) / diag
  const r2 = r * r
  const env = Math.sin(Math.PI * p)

  if (effect === 'vortex') {
    const strength = 0.24 * env * Math.exp(-3.2 * r2)
    return { du: -(dy / diag) * strength, dv: (dx / diag) * strength, mix: p * p * (3 - 2 * p), flash: 0 }
  }
  if (effect === 'ripple') {
    const invR = r > 1e-4 ? 1 / (r * diag) : 0
    const wave = Math.sin(24 * r - 12 * p) * Math.exp(-2.2 * r) * env * 0.10
    // Start wave reveal behind center so p=0 is strictly 0% incoming everywhere.
    const mix = clamp01((p * 1.32 - r) / 0.28)
    return { du: dx * invR * wave, dv: dy * invR * wave, mix, flash: 0 }
  }
  if (effect === 'shockwave') {
    const invR = r > 1e-4 ? 1 / (r * diag) : 0
    const ringRadius = -0.04 + p * 1.12
    const dist = (r - ringRadius) / 0.11
    const ring = Math.exp(-dist * dist) * env
    const push = ring * 0.16
    const mix = clamp01((ringRadius - r + 0.04) / 0.08)
    return { du: dx * invR * push, dv: dy * invR * push, mix, flash: ring * 0.48 }
  }
  const hx = Math.floor(u * 12)
  const hy = Math.floor(v * 7 + (hx & 1) * 0.5)
  const cellHash = Math.abs(Math.sin(hx * 12.9898 + hy * 78.233))
  const threshold = ((hx / 12) * 0.45 + cellHash * 0.55) * 0.92
  return { du: 0, dv: 0, mix: p > threshold ? 1 : 0, flash: 0 }
}

/** Inline SVG staggered block-shatter mask for main-player CSS preview of `hexshatter`. */
export function hexShatterMaskImage(progress: number): string {
  const p = clamp01(progress)
  const cols = 12
  const rows = 7
  const rects: string[] = []
  for (let cx = 0; cx < cols; cx += 1) {
    const yOffset = (cx & 1) * 0.5
    for (let cy = 0; cy <= rows; cy += 1) {
      const cellHash = Math.abs(Math.sin(cx * 12.9898 + cy * 78.233))
      const threshold = ((cx / cols) * 0.45 + cellHash * 0.55) * 0.92
      if (p > threshold) {
        const x = ((cx / cols) * 100).toFixed(2)
        const y = (((cy - yOffset) / rows) * 100).toFixed(2)
        const w = (100 / cols + 0.5).toFixed(2)
        const h = (100 / rows + 0.5).toFixed(2)
        rects.push(`<rect x='${x}' y='${y}' width='${w}' height='${h}' fill='white'/>`)
      }
    }
  }
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100' preserveAspectRatio='none'>${rects.join('')}</svg>`
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
}

function displacePipeline(
  outgoingInput: string,
  incomingInput: string,
  outgoing: string,
  incoming: string,
  mixed: string,
  fps: number,
  duration: number,
  width: number,
  height: number,
  dxDelta: string,
  dyDelta: string,
  xfadeSpec: string
): string[] {
  const safeDuration = Math.max(0.05, duration).toFixed(6)
  const streamDuration = (Math.max(0.05, duration) + 1 / Math.max(1, fps)).toFixed(6)
  const { w: mw, h: mh } = mapDimensions(width, height)
  const xm1 = `[${outgoing}xm1]`
  const xm2 = `[${outgoing}xm2]`
  const ym1 = `[${outgoing}ym1]`
  const ym2 = `[${outgoing}ym2]`
  const outWarped = `[${outgoing}warp]`
  const inWarped = `[${incoming}warp]`
  // Compute smooth displacement maps at 160x90 (or 90x160 on Shorts) and bilinear-upscale
  // into native C `displace=edge=mirror`. Scale chroma planes by 1/2 (4:2:0) using X/W, Y/H.
  const mapFilter = (delta: string): string =>
    `geq=lum='clip(128+(${delta}),0,255)':cb='clip(128+(${delta})/2,0,255)':cr='clip(128+(${delta})/2,0,255)'`
  return [
    `color=c=gray:s=${mw}x${mh}:r=${fps}:d=${streamDuration},format=yuv420p,${mapFilter(dxDelta)},scale=${width}:${height},split=2${xm1}${xm2}`,
    `color=c=gray:s=${mw}x${mh}:r=${fps}:d=${streamDuration},format=yuv420p,${mapFilter(dyDelta)},scale=${width}:${height},split=2${ym1}${ym2}`,
    `${outgoingInput}${xm1}${ym1}displace=edge=mirror${outWarped}`,
    `${incomingInput}${xm2}${ym2}displace=edge=mirror${inWarped}`,
    `${outWarped}${inWarped}xfade=transition=${xfadeSpec}:duration=${safeDuration}:offset=0${mixed}`
  ]
}

const HEX_SHATTER_XFADE_EXPR =
  'if(gt(1-P,((floor(X/W*12)/12)*0.45+abs(sin(floor(X/W*12)*12.9898+floor(Y/H*7+0.5*mod(floor(X/W*12),2))*78.233))*0.55)*0.92),B,A)'

/** Builds FFmpeg pixel-shader / geometric-warp filter steps (`null` for non-shader effects). */
export function shaderTransitionFilters(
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
  const safeDur = Math.max(0.05, duration)
  const formattedDuration = safeDur.toFixed(6)
  const streamDuration = (safeDur + 1 / Math.max(1, fps)).toFixed(6)
  const ratio = height > 0 ? width / height : 16 / 9
  const shortDim = Math.min(width, height)
  const diag = Math.hypot(ratio, 1).toFixed(4)
  const p = `min(1,T/${safeDur})`
  const env = `sin(PI*${p})`
  // Circular aspect-normalized coordinates so wave fronts stay truly round on 16:9 and 9:16.
  const dx = `((X/W-0.5)*2*${ratio.toFixed(4)})`
  const dy = '((Y/H-0.5)*2)'
  const r = `(hypot(${dx},${dy})/${diag})`
  const borderFade = 'clip(min(min(X/W,1-X/W),min(Y/H,1-Y/H))/0.08,0,1)'

  if (effect === 'vortex') {
    const vortexAmp = Math.min(112, Math.max(8, Math.round(shortDim * 0.16)))
    const strength = `${vortexAmp}*${env}*${borderFade}*exp(-3.2*pow(${r},2))`
    const easeFade = "custom:expr='A*(P*P*(3-2*P))+B*(1-P*P*(3-2*P))'"
    return displacePipeline(
      outgoingInput, incomingInput, outgoing, incoming, mixed, fps, duration, width, height,
      `${strength}*(-${dy}/${diag})`,
      `${strength}*(${dx}/${diag})`,
      easeFade
    )
  }
  if (effect === 'ripple') {
    const rippleAmp = Math.min(88, Math.max(6, Math.round(shortDim * 0.10)))
    const amp = `${rippleAmp}*${env}*exp(-2.2*${r})*sin(24*${r}-12*${p})/(${r}*${diag}+0.05)`
    // Start wave reveal behind center so p=0 has zero center spot.
    const rippleMix = `clip(((1-P)*1.32-${r})/0.28,0,1)`
    return displacePipeline(
      outgoingInput, incomingInput, outgoing, incoming, mixed, fps, duration, width, height,
      `${amp}*${dx}`,
      `${amp}*${dy}`,
      `custom:expr='A*(1-${rippleMix})+B*${rippleMix}'`
    )
  }
  if (effect === 'shockwave') {
    const shockAmp = Math.min(108, Math.max(8, Math.round(shortDim * 0.14)))
    const ringR = `(-0.04+1.12*${p})`
    const ring = `${shockAmp}*${env}*exp(-pow((${r}-${ringR})/0.11,2))/(${r}*${diag}+0.05)`
    const shockBase = `[${outgoing}shockbase]`
    const shockRim = `[${outgoing}shockrim]`
    const shockMix = `clip(((-0.04+1.12*(1-P))-${r}+0.04)/0.08,0,1)`
    const baseSteps = displacePipeline(
      outgoingInput, incomingInput, outgoing, incoming, shockBase, fps, duration, width, height,
      `${ring}*${dx}`,
      `${ring}*${dy}`,
      `custom:expr='A*(1-${shockMix})+B*${shockMix}'`
    )
    const { w: mw, h: mh } = mapDimensions(width, height)
    const rimAlpha = `clip(175*${env}*exp(-pow((${r}-${ringR})/0.09,2)),0,255)`
    return [
      ...baseSteps,
      `color=c=black@0:s=${mw}x${mh}:r=${fps}:d=${streamDuration},format=rgba,geq=r=255:g=250:b=245:a='${rimAlpha}',scale=${width}:${height}:flags=bilinear${shockRim}`,
      `${shockBase}${shockRim}overlay=shortest=1:format=auto,format=yuv420p${mixed}`
    ]
  }
  if (effect === 'hexshatter') {
    return [`${outgoingInput}${incomingInput}xfade=transition=custom:expr='${HEX_SHATTER_XFADE_EXPR}':duration=${formattedDuration}:offset=0${mixed}`]
  }
  return null
}
