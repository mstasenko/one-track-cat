import { smoothstep, smoothstepExpression } from './focus-zoom'
import { maskedRevealFilters, richCatOverlayFilters } from './cat-transitions'
import { cyberpunkTransitionFilters, envelopeChromaFilters } from './cyberpunk-transitions'
import { catPounceFilters } from './pounce-transition'
import { shaderTransitionFilters } from './shader-transitions'
import { alleyTransitionFilters } from './alley-filters'
import type { AlleyTransitionEffect } from './alley-transitions'

export { catEyeClipPath, catHeadMaskImage, catPawMaskImage } from './cat-shapes'
export { cyberpunkMaskImage } from './cyberpunk-transitions'
export { codeRainMaskImage } from './code-rain-transition'
export { catPounceTransform } from './pounce-transition'
export { alleyMaskImage } from './alley-frame'

export type CreativeTransitionEffect =
  | 'glitch' | 'cyberglitch' | 'cyberscan' | 'holowipe' | 'datamosh'
  | AlleyTransitionEffect
  | 'coderain' | 'pullout' | 'rainbowtrail' | 'catlaser' | 'catclaw' | 'cateye' | 'catpaw' | 'cathead' | 'catpounce'

const CLAW_CENTERS = [-0.5, 0, 0.5] as const
const CLAW_STAGGER = [0, 0.13, 0.26] as const

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0))
}

function svgMask(content: string): string {
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100' preserveAspectRatio='none'>${content}</svg>`
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
}

/** Shared smoothstep pullback scale (1.6x -> 1.0x) for CapCut-style Pull out. */
export function pullOutScale(progress: number): number {
  const eased = smoothstep(clamp01(progress))
  return 1 + 0.6 * (1 - eased)
}

/**
 * Inline SVG mask rendering 3 staggered diagonal cat-claw slashes from top-left
 * toward bottom-right, matching the FFmpeg `catclaw` custom xfade expression.
 */
export function catClawMaskImage(progress: number): string {
  const p = clamp01(progress)
  const paths = CLAW_CENTERS.map((center, index) => {
    const stagger = CLAW_STAGGER[index] ?? 0
    const s = clamp01((p - stagger) * 1.35)
    if (s <= 0) return ''
    const reach = s * 1.4
    const halfBand = 0.05 + s * s * 0.48
    const point = (stroke: number, diag: number): string => {
      const u = (stroke - diag / 2) * 100
      const v = (stroke + diag / 2) * 100
      return `${u.toFixed(1)},${v.toFixed(1)}`
    }
    const pts = [
      point(-0.2, center - halfBand),
      point(reach, center - halfBand * 0.45),
      point(reach + 0.08, center),
      point(reach, center + halfBand * 0.45),
      point(-0.2, center + halfBand)
    ]
    return `<polygon points='${pts.join(' ')}' fill='white'/>`
  }).join('')
  return svgMask(paths)
}

/** Horizontal jagged glitch-band mask for CSS preview matching FFmpeg `glitch`. */
export function glitchMaskImage(progress: number): string {
  const p = clamp01(progress)
  const bands = 16
  const step = Math.floor(p * 12)
  const rects: string[] = []
  for (let band = 0; band < bands; band += 1) {
    const threshold = Math.abs(Math.sin(band * 19.7 + step * 7.3)) * 0.85 + 0.05
    if (p > threshold) {
      const y = ((band / bands) * 100).toFixed(2)
      const h = (100 / bands + 0.5).toFixed(2)
      rects.push(`<rect x='0' y='${y}' width='100' height='${h}' fill='white'/>`)
    }
  }
  return svgMask(rects.join(''))
}

function clawTerm(p: string, delay: number, center: number): string {
  const prog = `max(0,min(1,(${p}-${delay})*1.35))`
  return `(gt(${prog},0)*lt((X/W+Y/H)*0.5,${prog}*1.4)*lt(abs(Y/H-X/W-(${center})),0.05+pow(${prog},2)*0.48))`
}

/** Claws reveal the incoming clip at once; the rest crossfades over the last 22 %. */
function catClawMask(p: string): string {
  return `if(${clawTerm(p, 0, -0.5)}+${clawTerm(p, 0.13, 0)}+${clawTerm(p, 0.26, 0.5)},255,255*clip((${p}-0.78)/0.22,0,1))`
}

/**
 * Sixteen bands switch to the incoming clip in a pattern that changes twelve times. Progress is counted in frames, so the
 * step changes on exact frames rather than wherever rounded timestamps land; each band is one full-height grid row.
 */
function glitchMask(fps: number, duration: number): string {
  const p = `(N/${fps * duration})`
  return `255*gt(${p},abs(sin(floor(Y/H*16)*19.7+floor(${p}*12+0.000001)*7.3))*0.85+0.05)`
}

/** Builds FFmpeg filter-graph steps for custom creative transitions (`null` for stock xfade); `black` names a black input. */
export function creativeTransitionFilters(
  effect: string,
  outgoingInput: string,
  incomingInput: string,
  outgoing: string,
  incoming: string,
  mixed: string,
  fps: number,
  duration: number,
  width: number,
  height: number,
  black?: 'outgoing' | 'incoming'
): string[] | null {
  const shaderSteps = shaderTransitionFilters(
    effect, outgoingInput, incomingInput, outgoing, incoming, mixed, fps, duration, width, height
  )
  if (shaderSteps) return shaderSteps
  const cyberSteps = cyberpunkTransitionFilters(
    effect, outgoingInput, incomingInput, outgoing, incoming, mixed, fps, duration, width, height
  )
  if (cyberSteps) return cyberSteps
  const alleySteps = alleyTransitionFilters(
    effect, outgoingInput, incomingInput, outgoing, mixed, fps, duration, width, height
  )
  if (alleySteps) return alleySteps
  const formattedDuration = Math.max(0, duration).toFixed(6)
  const richCat = richCatOverlayFilters(
    effect, outgoingInput, incomingInput, outgoing, mixed, fps, duration, width, height,
    effect === 'catclaw' ? catClawMask : undefined
  )
  if (richCat) return richCat
  if (effect === 'glitch') {
    const safeDur = Math.max(0.05, duration)
    const streamDur = (safeDur + 1 / Math.max(1, fps)).toFixed(6)
    const shift = Math.max(2, Math.round(Math.min(width, height) / 100))
    const raw = `[${outgoing}glr]`
    return [
      ...maskedRevealFilters(outgoingInput, incomingInput, `${outgoing}gl`, raw, fps, safeDur, width, height,
        glitchMask(fps, safeDur), { w: 2, h: height }, 'neighbor'),
      ...envelopeChromaFilters(raw, `${outgoing}gl`, shift, fps, safeDur, streamDur, width, height, mixed)
    ]
  }
  if (effect === 'pullout') {
    const inLabel = `[${incoming}pullout]`
    const ease = smoothstepExpression(`on/${Math.max(1, fps * duration)}`)
    const zoom = `1+0.6*(1-${ease})`
    return [
      `${incomingInput}zoompan=z='${zoom}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${width}x${height}:fps=${fps},settb=AVTB,setpts=N/${fps}/TB,fps=${fps},format=yuv420p${inLabel}`,
      `${outgoingInput}${inLabel}xfade=transition=fade:duration=${formattedDuration}:offset=0${mixed}`
    ]
  }
  if (effect === 'catpounce') return catPounceFilters(outgoingInput, incomingInput, outgoing, incoming, mixed, fps, duration, black)
  return null
}
