import type { ExportRequest, TransitionEffect } from '../types'
import { joinFrames, segmentOutputDuration, timelineDuration } from '../segment-time'
import { fitVideoRangeTransition, rangeEdgeFrames } from '../video-range-transition'
import { creativeTransitionFilters } from '../creative-transitions'
import { spinTransitionFilters } from '../spin-transition'
import { activeWeight, clipFadeFilter, frameBlend, linearRamp, nextFrameTime, seconds, smoothRamp } from '../clip-fade'

export { clipFadeFilter }

function edgeWeight(time: string, start: number, duration: number, outgoing = false): string {
  const ramp = smoothRamp(time, start, duration)
  return `between(${time},${seconds(start)},${seconds(start + duration)})*(${outgoing ? ramp : `1-${ramp}`})`
}

export function clipDissolveFilter(name: string, duration: number, fps: number): string {
  const time = nextFrameTime(fps)
  const progress = linearRamp(time, 0, duration)
  const weight = `10*${progress}*(1-${progress})`
  const sigma = weight.replaceAll(',', '\\\\,')
  return `gblur@${name}=sigma=0:sigmaV=0:steps=2:enable='gt(${activeWeight([weight], time)},0)',` +
    `sendcmd=c='0 [expr] gblur@${name} sigma ${sigma},[expr] gblur@${name} sigmaV ${sigma}'`
}

/** One blur buffer for all soft joins, rather than one full-resolution pool per cut.
 * Blurring a crossfade is equivalent to blurring both sources with the same sigma. */
export function addClipDissolveFilter(filters: string[], request: ExportRequest, input: string): string {
  const fps = request.canvas.fps
  const time = nextFrameTime(fps)
  const weights: string[] = []
  let start = 0
  request.segments.forEach((segment, index) => {
    // The blur ramps over the frames the join's mix covers, on the same frame plan as the mix itself.
    const plan = segment.kind !== 'freeze' && segment.transition?.effect === 'dissolve' ? joinFrames(request.segments, index, start, fps) : undefined
    if (plan) {
      const progress = linearRamp(time, plan.first / fps, plan.frames / fps)
      weights.push(`10*${progress}*(1-${progress})`)
    }
    start += segmentOutputDuration(segment)
  })
  if (weights.length === 0) return input
  // Each join stays inside its incoming clip, so these blur intervals cannot overlap.
  const sigma = weights.join('+').replaceAll(',', '\\\\,')
  filters.push(
    `[${input}]gblur@clipdissolve=sigma=0:sigmaV=0:steps=2:enable='gt(${activeWeight(weights, time)},0)',` +
    `sendcmd=c='0 [expr] gblur@clipdissolve sigma ${sigma},[expr] gblur@clipdissolve sigmaV ${sigma}'[clipdissolve]`
  )
  return 'clipdissolve'
}

function isSimpleRangeEffect(effect: TransitionEffect | undefined): boolean {
  return effect === 'fade' || effect === 'dissolve' || effect === 'hblur'
}

/**
 * Transitions one range edge between the timeline video and a black screen
 * using the full clip-transition filter library (wipes, shaders, code rain, cats).
 * `start` is a time on the whole timeline; the input starts at its frame `first`.
 */
function applyBlackEdgeTransition(
  filters: string[],
  request: ExportRequest,
  input: string,
  tag: string,
  start: number,
  duration: number,
  effect: TransitionEffect,
  direction: 'in' | 'out',
  first: number
): string {
  const total = timelineDuration(request.segments)
  const { width, height, fps } = request.canvas
  const totalFrames = Math.max(1, Math.round(total * fps))
  // The edge's timeline frames, which the preview's clock uses too, as frames of this input.
  const edge = rangeEdgeFrames(start, duration, fps)
  const startFrame = Math.max(0, Math.min(totalFrames, edge.first - first))
  const endFrame = Math.max(startFrame, Math.min(totalFrames, edge.end - first))
  const edgeFrames = endFrame - startFrame
  if (edgeFrames <= 0) return input

  const resetTs = `setpts=N/(${fps}*TB),settb=AVTB,fps=${fps}`
  const hasPrefix = startFrame > 0
  const hasSuffix = endFrame < totalFrames
  const splitOutputs: string[] = []
  const preLabel = `${tag}pre`
  const midLabel = `${tag}mid`
  const sufLabel = `${tag}suf`
  if (hasPrefix) splitOutputs.push(`[${preLabel}]`)
  splitOutputs.push(`[${midLabel}]`)
  if (hasSuffix) splitOutputs.push(`[${sufLabel}]`)
  if (splitOutputs.length > 1) {
    filters.push(`[${input}]split=${splitOutputs.length}${splitOutputs.join('')}`)
  } else {
    filters.push(`[${input}]null[${midLabel}]`)
  }
  const concatInputs: string[] = []
  if (hasPrefix) {
    filters.push(`[${preLabel}]trim=end_frame=${startFrame},${resetTs},format=yuv420p[${preLabel}t]`)
    concatInputs.push(`[${preLabel}t]`)
  }

  const midTrim = `${tag}midt`
  const blackLabel = `${tag}blk`
  const rawMixed = `[${tag}mixr]`
  const mixed = `[${tag}mix]`
  const blackDur = seconds((edgeFrames + 1) / fps)
  filters.push(
    `[${midLabel}]trim=start_frame=${startFrame}:end_frame=${endFrame},${resetTs},format=yuv420p[${midTrim}]`,
    `color=c=black:s=${width}x${height}:r=${fps}:d=${blackDur},trim=end_frame=${edgeFrames},${resetTs},format=yuv420p[${blackLabel}]`
  )
  if (edgeFrames === 1) {
    // A 1-frame Intro/Outro has only the black endpoint frame; avoid 0-duration xfade.
    filters.push(`[${midTrim}]nullsink`, `[${blackLabel}]null${mixed}`)
  } else {
    // On Outro, reserve the final frame as guaranteed pure black so no xfade boundary sliver survives (rangeEdgeProgress).
    const mixFrames = direction === 'out' ? edgeFrames - 1 : edgeFrames
    const effectDuration = Math.max(0.001, mixFrames / fps)
    const outgoing = direction === 'in' ? `[${blackLabel}]` : `[${midTrim}]`
    const incoming = direction === 'in' ? `[${midTrim}]` : `[${blackLabel}]`
    if (mixFrames === 1) {
      filters.push(`${outgoing}trim=end_frame=1,${resetTs},format=yuv420p${rawMixed}`, `${incoming}nullsink`)
    } else {
      const black = direction === 'in' ? 'outgoing' : 'incoming'
      const creative = creativeTransitionFilters(
        effect, outgoing, incoming, `${tag}out`, `${tag}in`, rawMixed, fps, effectDuration, width, height, black
      )
      if (creative) filters.push(...creative)
      else if (effect === 'spin') {
        filters.push(...spinTransitionFilters(outgoing, incoming, `${tag}out`, `${tag}in`, rawMixed, fps, effectDuration, width, height))
      } else {
        filters.push(`${outgoing}${incoming}xfade=transition=${effect}:duration=${seconds(effectDuration)}:offset=0,format=yuv420p${rawMixed}`)
      }
    }
    if (direction === 'out') {
      const mixBody = `[${tag}mixb]`
      const blackEnd = `[${tag}blke]`
      filters.push(
        `${rawMixed}tpad=stop_mode=clone:stop=1,trim=end_frame=${mixFrames},${resetTs},format=yuv420p${mixBody}`,
        `color=c=black:s=${width}x${height}:r=${fps}:d=${seconds(2 / fps)},trim=end_frame=1,${resetTs},format=yuv420p${blackEnd}`,
        `${mixBody}${blackEnd}concat=n=2:v=1:a=0,${resetTs},format=yuv420p${mixed}`
      )
    } else {
      filters.push(`${rawMixed}tpad=stop_mode=clone:stop=1,trim=end_frame=${edgeFrames},${resetTs},format=yuv420p${mixed}`)
    }
  }
  concatInputs.push(mixed)
  if (hasSuffix) {
    filters.push(`[${sufLabel}]trim=start_frame=${endFrame},${resetTs},format=yuv420p[${sufLabel}t]`)
    concatInputs.push(`[${sufLabel}t]`)
  }
  const output = `${tag}done`
  if (concatInputs.length === 1) {
    filters.push(`${mixed}${resetTs},format=yuv420p[${output}]`)
  } else {
    filters.push(`${concatInputs.join('')}concat=n=${concatInputs.length}:v=1:a=0,${resetTs},format=yuv420p[${output}]`)
  }
  return output
}

/** `prefix` keeps labels and filter names apart when the hybrid graph runs this on several windows of one timeline.
 * The transitions keep their timeline times; `request.segments` and `input` may be a window that starts at frame `first`. */
export function addVideoRangeTransitionFilters(filters: string[], request: ExportRequest, input: string, prefix = '', first = 0): string {
  let current = input
  const nextTime = nextFrameTime(request.canvas.fps)
  // The ramps below are printed to the microsecond, far finer than the float error of this shift.
  const shift = first / request.canvas.fps
  for (const [index, rawEffect] of (request.videoTransitions ?? []).entries()) {
    const effect = fitVideoRangeTransition(rawEffect)
    const fromFirstFrame = effect.start - shift === 0
    if (effect.into && !isSimpleRangeEffect(effect.into.effect)) {
      current = applyBlackEdgeTransition(
        filters, request, current, `${prefix}vrci${index}`, effect.start, effect.into.duration, effect.into.effect, 'in', first
      )
    }
    if (effect.out && !isSimpleRangeEffect(effect.out.effect)) {
      const outStart = effect.start + effect.duration - effect.out.duration
      current = applyBlackEdgeTransition(
        filters, request, current, `${prefix}vrco${index}`, outStart, effect.out.duration, effect.out.effect, 'out', first
      )
    }
    const fadeWeights: string[] = []
    if (effect.into?.effect === 'fade' || effect.into?.effect === 'dissolve') {
      fadeWeights.push(edgeWeight(nextTime, effect.start - shift, effect.into.duration))
    }
    if (effect.out?.effect === 'fade' || effect.out?.effect === 'dissolve') {
      fadeWeights.push(edgeWeight(nextTime, effect.start + effect.duration - effect.out.duration - shift, effect.out.duration, true))
    }
    if (fadeWeights.length > 0) {
      const clean = `${prefix}vrfadeclean${index}`
      const black = `${prefix}vrblack${index}`
      const output = `${prefix}vrfade${index}`
      const initialFade = fromFirstFrame && (effect.into?.effect === 'fade' || effect.into?.effect === 'dissolve') ? 0 : 1
      filters.push(
        `[${current}]null[${clean}]`,
        `color=c=black:s=${request.canvas.width}x${request.canvas.height}:r=${request.canvas.fps}:d=${seconds(timelineDuration(request.segments))},settb=AVTB[${black}]`,
        `[${clean}][${black}]${frameBlend(output, fadeWeights, initialFade, nextTime)}[${output}]`
      )
      current = output
    }

    const blurWeights: string[] = []
    if (effect.into?.effect === 'hblur' || effect.into?.effect === 'dissolve') {
      blurWeights.push(edgeWeight(nextTime, effect.start - shift, effect.into.duration))
    }
    if (effect.out?.effect === 'hblur' || effect.out?.effect === 'dissolve') {
      blurWeights.push(edgeWeight(nextTime, effect.start + effect.duration - effect.out.duration - shift, effect.out.duration, true))
    }
    if (blurWeights.length > 0) {
      const clean = `${prefix}vrclean${index}`
      const blurInput = `${prefix}vrblurin${index}`
      const blurred = `${prefix}vrblur${index}`
      const output = `${prefix}vrout${index}`
      const active = activeWeight(blurWeights, nextTime)
      const initialBlur = fromFirstFrame && (effect.into?.effect === 'hblur' || effect.into?.effect === 'dissolve') ? 0 : 1
      filters.push(
        `[${current}]split=2[${clean}][${blurInput}]`,
        `[${blurInput}]gblur=sigma=18:steps=2:enable='gt(${active},0)'[${blurred}]`,
        `[${clean}][${blurred}]${frameBlend(output, blurWeights, initialBlur, nextTime)}[${output}]`
      )
      current = output
    }
  }
  return current
}
