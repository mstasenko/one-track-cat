import type { AnimationTiming, TextAnimationPreset, TextOverlay } from '../types'
import { frameAlphaFilter } from './frame-alpha'
import { stillFrameFilter } from './export-inputs'

interface AnimationExpressions {
  opacity: string
  scale: string
  x: string
  y: string
}

function decimal(value: number): string {
  return Math.max(0, value).toFixed(6)
}

/** The overlay filter's enable for output frames whose time lies in [start, start + duration). FFmpeg's t is the pts
 * times a float timebase, a hair below exact times such as 0.2 s, so both bounds sit 1 us early. */
export function overlaySpanEnable(start: number, duration: number): string {
  return `enable='gte(t,${decimal(start - 1e-6)})*lt(t,${decimal(start + duration - 1e-6)})'`
}

function positiveDecimal(value: number): string {
  return Math.max(0.000001, value).toFixed(6)
}

function smooth(expression: string): string {
  const progress = `min(1,max(0,${expression}))`
  return `(${progress})*(${progress})*(3-2*(${progress}))`
}

function entranceDuration(preset: 'pop' | 'bounce', duration: number, timing: AnimationTiming): number {
  return timing.duration === undefined ? Math.min(preset === 'pop' ? 0.28 : 0.38, duration / 2) : Math.min(duration, timing.duration)
}

function shakeWindow(duration: number, timing: AnimationTiming): number {
  return timing.duration === undefined ? Math.min(0.55, duration) : Math.min(duration, timing.duration)
}

/** Seconds until pop, bounce or shake comes to rest; from then on the overlay is a still at its final place. */
export function motionSettleTime(preset: TextAnimationPreset | undefined, duration: number, timing: AnimationTiming = {}): number {
  if (timing.duration !== undefined && timing.duration <= 0) return 0
  if (preset === 'pop' || preset === 'bounce') return entranceDuration(preset, duration, timing)
  return preset === 'shake' ? shakeWindow(duration, timing) : 0
}

function entranceExpressions(preset: 'pop' | 'bounce', duration: number, time: string, timing: AnimationTiming): AnimationExpressions {
  const entrance = entranceDuration(preset, duration, timing)
  const split = entrance * (preset === 'pop' ? 0.65 : 0.6)
  const first = smooth(`${time}/${positiveDecimal(split)}`)
  const settle = smooth(`(${time}-${decimal(split)})/${positiveDecimal(entrance - split)}`)
  if (preset === 'pop') {
    return {
      opacity: `if(lt(${time},${decimal(split)}),${first},1)`,
      scale: `if(lt(${time},${decimal(split)}),0.65+0.47*${first},if(lt(${time},${decimal(entrance)}),1.12-0.12*${settle},1))`,
      x: '0', y: '0'
    }
  }
  return {
    opacity: `if(lt(${time},${decimal(split)}),${first},1)`,
    scale: `if(lt(${time},${decimal(split)}),0.92+0.11*${first},if(lt(${time},${decimal(entrance)}),1.03-0.03*${settle},1))`,
    x: '0',
    y: `if(lt(${time},${decimal(split)}),0.2-0.26*${first},if(lt(${time},${decimal(entrance)}),-0.06+0.06*${settle},0))`
  }
}

function fadeExpressions(duration: number, time: string, timing: AnimationTiming): AnimationExpressions {
  const defaultRamp = Math.min(0.22, duration / 2)
  const fadeIn = Math.min(duration, timing.fadeIn ?? defaultRamp)
  const fadeOut = Math.min(duration, timing.fadeOut ?? defaultRamp)
  if (fadeIn === 0 && fadeOut === 0) return { opacity: '1', scale: '1', x: '0', y: '0' }
  const entrance = fadeIn === 0 ? '1' : smooth(`${time}/${positiveDecimal(fadeIn)}`)
  const exit = fadeOut === 0 ? '1' : smooth(`(${decimal(duration)}-${time})/${positiveDecimal(fadeOut)}`)
  return { opacity: `min(${entrance},${exit})`, scale: '1', x: '0', y: '0' }
}

function shakeExpressions(duration: number, time: string, timing: AnimationTiming): AnimationExpressions {
  const window = shakeWindow(duration, timing)
  const progress = `min(1,max(0,${time}/${positiveDecimal(window)}))`
  const amplitude = `pow(1-${progress},2)`
  return {
    opacity: '1', scale: '1',
    x: `if(lt(${time},${decimal(window)}),0.025*${amplitude}*sin(9*PI*${progress}),0)`,
    y: `if(lt(${time},${decimal(window)}),0.012*${amplitude}*sin(13*PI*${progress}),0)`
  }
}

function presetExpressions(preset: TextAnimationPreset, duration: number, time: string, timing: AnimationTiming): AnimationExpressions {
  if (preset !== 'fade' && timing.duration !== undefined && timing.duration <= 0) return { opacity: '1', scale: '1', x: '0', y: '0' }
  switch (preset) {
    case 'none': return { opacity: '1', scale: '1', x: '0', y: '0' }
    case 'fade': return fadeExpressions(duration, time, timing)
    case 'pop': return entranceExpressions('pop', duration, time, timing)
    case 'bounce': return entranceExpressions('bounce', duration, time, timing)
    case 'shake': return shakeExpressions(duration, time, timing)
  }
}

export function textAnimationFilterExpressions(preset: TextAnimationPreset | undefined, duration: number, time = 't', timing: AnimationTiming = {}): AnimationExpressions {
  if (preset === undefined) return { opacity: '1', scale: '1', x: '0', y: '0' }
  return presetExpressions(preset, duration, time, timing)
}

function addStaticTextFilters(
  filters: string[], overlay: TextOverlay, inputIndex: number, order: number, inputLabel: string
): string {
  const outputLabel = `vout${order}`
  const x = overlay.renderedTextBitmap?.x ?? 0
  const y = overlay.renderedTextBitmap?.y ?? 0
  const alpha = frameAlphaFilter(`textalpha${order}`, overlay.opacity, '1')
  filters.push(
    `[${inputIndex}:v:0]format=rgba,${alpha},${stillFrameFilter(overlay.duration)},trim=duration=${decimal(overlay.duration)},setpts=PTS-STARTPTS+${decimal(overlay.start)}/TB[ov${order}]`,
    // The still's frames come at its own rate, so its last one can end before the span's last output frame.
    `[${inputLabel}][ov${order}]overlay=x=${x}:y=${y}:eof_action=repeat:repeatlast=1:${overlaySpanEnable(overlay.start, overlay.duration)}[${outputLabel}]`
  )
  return outputLabel
}

type AnimatedText = TextOverlay & { renderedTextBitmap: NonNullable<TextOverlay['renderedTextBitmap']> }

/** The animated caption shared by both export graphs: its bitmap chain (time from 0 at the overlay's start) and its
 * overlay position at `time`, the overlay-local time on the main stream. */
export function animatedTextParts(
  overlay: AnimatedText, order: number, canvas: { width: number; height: number }, time: string
): { chain: string; position: string } {
  const bitmap = overlay.renderedTextBitmap
  const timing = { duration: overlay.animationDuration, fadeIn: overlay.animationFadeIn, fadeOut: overlay.animationFadeOut }
  const expression = textAnimationFilterExpressions(overlay.animation, overlay.duration, 't', timing)
  const alphaExpression = textAnimationFilterExpressions(overlay.animation, overlay.duration, 'T', timing)
  const outputExpression = textAnimationFilterExpressions(overlay.animation, overlay.duration, time, timing)
  const width = `max(2,2*round(iw*(${expression.scale})/2))`
  const height = `max(2,2*round(ih*(${expression.scale})/2))`
  const alpha = frameAlphaFilter(`textalpha${order}`, overlay.opacity, alphaExpression.opacity)
  const x = `${bitmap.anchorX}-overlay_w/2+(${outputExpression.x})*${canvas.width * overlay.width}`
  const y = `${bitmap.anchorY}-overlay_h/2+(${outputExpression.y})*${canvas.height * overlay.height}`
  // The per-frame scale comes last: once it settles it passes the bitmap through unchanged, and a filter after it
  // that copies the frame does so at the size the link first had, cutting the caption down to that. In AVTB, the
  // offsets added after the chain stay exact; in the still's 1/25 s they would round down to its frames.
  return {
    chain: `${stillFrameFilter(overlay.duration)},trim=duration=${decimal(overlay.duration)},settb=AVTB,setpts=PTS-STARTPTS,format=rgba,${alpha},` +
      `scale=w='${width}':h='${height}':eval=frame`,
    position: `x='${x}':y='${y}':eval=frame`
  }
}

function addAnimatedTextFilters(
  filters: string[], overlay: AnimatedText, inputIndex: number, order: number, inputLabel: string, canvas: { width: number; height: number }
): string {
  const outputLabel = `vout${order}`
  const parts = animatedTextParts(overlay, order, canvas, `(t-${decimal(overlay.start)})`)
  filters.push(
    `[${inputIndex}:v:0]${parts.chain},setpts=PTS-STARTPTS+${decimal(overlay.start)}/TB[ov${order}]`,
    `[${inputLabel}][ov${order}]overlay=${parts.position}:eof_action=repeat:repeatlast=1:${overlaySpanEnable(overlay.start, overlay.duration)}[${outputLabel}]`
  )
  return outputLabel
}

export function addTextOverlayFilters(
  filters: string[],
  overlay: TextOverlay,
  inputIndex: number,
  order: number,
  inputLabel: string,
  canvas: { width: number; height: number }
): string {
  const bitmap = overlay.renderedTextBitmap
  if (!bitmap || !overlay.animation || overlay.animation === 'none') {
    return addStaticTextFilters(filters, overlay, inputIndex, order, inputLabel)
  }
  return addAnimatedTextFilters(filters, { ...overlay, renderedTextBitmap: bitmap }, inputIndex, order, inputLabel, canvas)
}
