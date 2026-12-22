import { smoothstep, smoothstepExpression } from './focus-zoom'
import { richCatOverlayFilters } from './cat-transitions'
import { cyberpunkTransitionFilters, envelopeChromaFilters } from './cyberpunk-transitions'
import { shaderTransitionFilters } from './shader-transitions'
import { strayTransitionFilters } from './stray-filters'
import type { StrayTransitionEffect } from './stray-transitions'

export { catEyeClipPath, catHeadMaskImage, catPawMaskImage } from './cat-shapes'
export { cyberpunkMaskImage } from './cyberpunk-transitions'
export { matrixMaskImage } from './matrix-transition'
export { strayMaskImage } from './stray-frame'

export type CreativeTransitionEffect =
  | 'glitch' | 'cyberglitch' | 'cyberscan' | 'holowipe' | 'datamosh'
  | StrayTransitionEffect
  | 'matrix' | 'pullout' | 'nyancat' | 'catlaser' | 'catclaw' | 'cateye' | 'catpaw' | 'cathead' | 'catpounce'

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
 * Cat pounce motion: brief crouch-wiggle anticipation (0..0.4), then an
 * explosive forward leap into the incoming clip (0.4..1.0).
 */
export function catPounceTransform(progress: number): {
  outgoing: string
  incoming: string
  incomingOpacity: number
} {
  const p = clamp01(progress)
  if (p < 0.4) {
    const t = p / 0.4
    const wiggle = Math.sin(t * Math.PI * 3) * 3.5 * (1 - t * 0.3)
    const crouchY = 1 - Math.sin(t * Math.PI) * 0.06
    const crouchX = 1 + Math.sin(t * Math.PI) * 0.04
    return {
      outgoing: `scale(${crouchX.toFixed(4)}, ${crouchY.toFixed(4)}) rotate(${wiggle.toFixed(2)}deg)`,
      incoming: 'scale(1.3500)',
      incomingOpacity: 0
    }
  }
  const leap = smoothstep((p - 0.4) / 0.6)
  const outScale = 1 + leap * 0.85
  const inScale = 1 + (1 - leap) * 0.35
  return {
    outgoing: `scale(${outScale.toFixed(4)})`,
    incoming: `scale(${inScale.toFixed(4)})`,
    incomingOpacity: leap
  }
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

// Keep every FFmpeg xfade custom expression strictly stateless (no st()/ld() registers):
// FFmpeg's slice-threaded xfade shares AVExpr register state across worker threads.
const TAIL_BLEND_EXPR = 'clip(((1-P)-0.78)/0.22,0,1)'

function clawTerm(delay: number, center: number): string {
  const prog = `max(0,min(1,(1-P-${delay})*1.35))`
  return `(gt(${prog},0)*lt((X/W+Y/H)*0.5,${prog}*1.4)*lt(abs(Y/H-X/W-(${center})),0.05+pow(${prog},2)*0.48))`
}

const CAT_CLAW_XFADE_EXPR = `if(${clawTerm(0, -0.5)}+${clawTerm(0.13, 0)}+${clawTerm(0.26, 0.5)},B,A*(1-${TAIL_BLEND_EXPR})+B*${TAIL_BLEND_EXPR})`

const GLITCH_XFADE_EXPR =
  'if(gt(1-P,abs(sin(floor(Y/H*16)*19.7+floor((1-P)*12)*7.3))*0.85+0.05),B,A)'

/** Builds FFmpeg filter-graph steps for custom creative transitions (`null` for stock xfade). */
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
  height: number
): string[] | null {
  const shaderSteps = shaderTransitionFilters(
    effect, outgoingInput, incomingInput, outgoing, incoming, mixed, fps, duration, width, height
  )
  if (shaderSteps) return shaderSteps
  const cyberSteps = cyberpunkTransitionFilters(
    effect, outgoingInput, incomingInput, outgoing, incoming, mixed, fps, duration, width, height
  )
  if (cyberSteps) return cyberSteps
  const straySteps = strayTransitionFilters(
    effect, outgoingInput, incomingInput, outgoing, mixed, fps, duration, width, height
  )
  if (straySteps) return straySteps
  const formattedDuration = Math.max(0, duration).toFixed(6)
  const richCat = richCatOverlayFilters(
    effect, outgoingInput, incomingInput, outgoing, mixed, fps, duration, width, height,
    effect === 'catclaw' ? CAT_CLAW_XFADE_EXPR : undefined
  )
  if (richCat) return richCat
  if (effect === 'glitch') {
    const safeDur = Math.max(0.05, duration)
    const streamDur = (safeDur + 1 / Math.max(1, fps)).toFixed(6)
    const shift = Math.max(2, Math.round(Math.min(width, height) / 100))
    const raw = `[${outgoing}glr]`
    return [
      `${outgoingInput}${incomingInput}xfade=transition=custom:expr='${GLITCH_XFADE_EXPR}':duration=${formattedDuration}:offset=0${raw}`,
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
  if (effect === 'catpounce') {
    const frames = Math.max(1, fps * duration)
    const leap = smoothstepExpression(`max(0,(on/${frames}-0.4)/0.6)`)
    const outLabel = `[${outgoing}pounce]`
    const inLabel = `[${incoming}pounce]`
    const blend = "custom:expr='if(gt(P,0.6),A,A*(P/0.6)+B*(1-P/0.6))'"
    // Keep zoom >= 1.04 during the crouch (p < 0.4) so zoompan has horizontal slack for the wiggle.
    const outZoom = `if(lt(on/${frames},0.4),1.04,1.04+0.81*${leap})`
    return [
      `${outgoingInput}zoompan=z='${outZoom}':x='iw/2-(iw/zoom/2)+sin(on*0.9)*iw*0.015*lt(on/${frames},0.4)':y='ih/2-(ih/zoom/2)':d=1:s=${width}x${height}:fps=${fps},settb=AVTB,setpts=N/${fps}/TB,fps=${fps},format=yuv420p${outLabel}`,
      `${incomingInput}zoompan=z='1+0.35*(1-${leap})':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${width}x${height}:fps=${fps},settb=AVTB,setpts=N/${fps}/TB,fps=${fps},format=yuv420p${inLabel}`,
      `${outLabel}${inLabel}xfade=transition=${blend}:duration=${formattedDuration}:offset=0${mixed}`
    ]
  }
  return null
}
