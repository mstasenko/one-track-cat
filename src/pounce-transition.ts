import { smoothstep, smoothstepExpression } from './focus-zoom'
import { frameBlend, nextFrameTime, smoothRamp } from './clip-fade'

/** The crouch takes the first 40 % of the join, the leap the rest. */
const CROUCH = 0.4

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0))
}

/**
 * Cat pounce motion: brief crouch-wiggle anticipation (0..0.4), then an
 * explosive forward leap into the incoming clip (0.4..1.0).
 * The export draws the same motion: keep catPounceFilters in step with any change here.
 */
export function catPounceTransform(progress: number): {
  outgoing: string
  incoming: string
  incomingOpacity: number
} {
  const p = clamp01(progress)
  if (p < CROUCH) {
    const t = p / CROUCH
    const wiggle = Math.sin(t * Math.PI * 3) * 3.5 * (1 - t * 0.3)
    const crouchY = 1 - Math.sin(t * Math.PI) * 0.06
    const crouchX = 1 + Math.sin(t * Math.PI) * 0.04
    return {
      outgoing: `scale(${crouchX.toFixed(4)}, ${crouchY.toFixed(4)}) rotate(${wiggle.toFixed(2)}deg)`,
      incoming: 'scale(1.3500)',
      incomingOpacity: 0
    }
  }
  const leap = smoothstep((p - CROUCH) / (1 - CROUCH))
  const outScale = 1 + leap * 0.85
  const inScale = 1 + (1 - leap) * 0.35
  return {
    outgoing: `scale(${outScale.toFixed(4)})`,
    incoming: `scale(${inScale.toFixed(4)})`,
    incomingOpacity: leap
  }
}

/**
 * `perspective` placing the picture as the CSS transform `scale(sx, sy) rotate(angle)` about the frame centre does: the
 * picture is rotated first, then scaled. Pixel i sits at coordinate i here and spans [i, i+1] in CSS, so the centre is
 * (W-1)/2. Each source corner is sent to where that map puts it, once per frame.
 */
function placed(sx: string, sy: string, angle: string): string {
  const corner = (index: number): string => {
    const dx = index % 2 ? '(W+1)/2' : '(-(W-1)/2)'
    const dy = index > 1 ? '(H+1)/2' : '(-(H-1)/2)'
    const x = `(W-1)/2+(${sx})*(cos(${angle})*${dx}-sin(${angle})*${dy})`
    const y = `(H-1)/2+(${sy})*(sin(${angle})*${dx}+cos(${angle})*${dy})`
    return `x${index}='${x}':y${index}='${y}'`
  }
  return `perspective=${[0, 1, 2, 3].map(corner).join(':')}:sense=destination:eval=frame`
}

/**
 * Export graph of the cat pounce, the preview's CSS layers redrawn: the outgoing clip squashed and tilted on the black
 * stage during the crouch, then both clips scaled about the centre while the incoming one fades in by the leap.
 * `black` names an input that is plain black (an Intro or Outro): placed anywhere it stays black, so it is not warped.
 */
export function catPounceFilters(
  outgoingInput: string, incomingInput: string, outgoing: string, incoming: string, mixed: string, fps: number, duration: number,
  black?: 'outgoing' | 'incoming'
): string[] {
  const frames = Math.max(1, fps * duration)
  // perspective counts its frames from 1 (FFmpeg 7 and 8), the first frame of the join is progress 0.
  const p = `((on-1)/${frames})`
  const t = `min(1,${p}/${CROUCH})`
  const crouching = `lt(${p},${CROUCH})`
  const bend = `sin(PI*${t})`
  const leap = smoothstepExpression(`(${p}-${CROUCH})/${1 - CROUCH}`)
  const wiggle = `${crouching}*sin(${t}*3*PI)*3.5*(1-0.3*${t})*PI/180`
  const outLabel = `[${outgoing}pounce]`
  const inLabel = `[${incoming}pounce]`
  const time = nextFrameTime(fps)
  const leapIn = frameBlend(`${outgoing}pounce`, [smoothRamp(time, CROUCH * duration, (1 - CROUCH) * duration)], 1, time, true)
  const inScale = `1+0.35*(1-${leap})`
  return [
    // perspective repeats the edge pixel outside the picture: a two-pixel black border makes that the stage's black.
    black === 'outgoing' ? `${outgoingInput}format=yuv420p${outLabel}` : `${outgoingInput}pad=iw+4:ih+4:2:2:black,` +
      `${placed(`if(${crouching},1+0.04*${bend},1+0.85*${leap})`, `if(${crouching},1-0.06*${bend},1+0.85*${leap})`, wiggle)},` +
      `crop=iw-4:ih-4:2:2,format=yuv420p${outLabel}`,
    // The incoming clip is invisible during the crouch, so it is placed only from the leap on.
    black === 'incoming' ? `${incomingInput}format=yuv420p${inLabel}` :
      `${incomingInput}${placed(inScale, inScale, '0')}:enable='gte(n,${Math.ceil(CROUCH * frames)})',format=yuv420p${inLabel}`,
    `${outLabel}${inLabel}${leapIn},format=yuv420p${mixed}`
  ]
}
