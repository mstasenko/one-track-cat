import type { ExportRequest, TransitionEffect } from '../types'
import { segmentOutputDuration, timelineDuration } from '../segment-time'
import { fitVideoRangeTransition } from '../video-range-transition'
import { creativeTransitionFilters } from '../creative-transitions'
import { spinTransitionFilters } from '../spin-transition'

function seconds(value: number): string {
  return Math.max(0, value).toFixed(6)
}

function linearRamp(time: string, start: number, duration: number): string {
  return `min(1,max(0,((${time})-${seconds(start)})/${seconds(duration)}))`
}

function smoothRamp(time: string, start: number, duration: number): string {
  const progress = linearRamp(time, start, duration)
  return `(${progress}*${progress}*(3-2*${progress}))`
}

function edgeWeight(time: string, start: number, duration: number, outgoing = false): string {
  const ramp = smoothRamp(time, start, duration)
  return `between(${time},${seconds(start)},${seconds(start + duration)})*(${outgoing ? ramp : `1-${ramp}`})`
}

function activeWeight(weights: string[], time: string): string {
  return weights.map((weight) => weight.replaceAll(time, 't')).join('+')
}

function frameBlend(name: string, weights: string[], initialOpacity: number, time: string, shortest = false): string {
  const weight = weights.length === 1 ? weights[0] : `max(${weights.join(',')})`
  // Evaluate once per frame, not once per pixel. Send after blending to avoid
  // framesync read-ahead applying future opacity to buffered frames. The command
  // sets the next frame's opacity; the first frame is initialized explicitly.
  const opacity = `1-(${weight})`.replaceAll(',', '\\\\,')
  const planes = [0, 1, 2, 3]
  const initial = planes.map((plane) => `c${plane}_opacity=${initialOpacity}`).join(':')
  // Set planes directly: FFmpeg's all_opacity command does not restore 1.0.
  const commands = planes.map((plane) => `[expr] blend@${name} c${plane}_opacity ${opacity}`).join(',')
  // Keep sendcmd priming the next frame, but bypass per-pixel blending between transition edges.
  return `blend@${name}=all_mode=normal:${initial}${shortest ? ':shortest=1' : ''}:enable='gt(${activeWeight(weights, time)},0)',sendcmd=c='0 ${commands}'`
}

function nextFrameTime(fps: number): string {
  return `(round((round(T*${fps})+1)*1000000/${fps})/1000000)`
}

/** Keep crossfades in the native 4:2:0 timeline format. xfade
 * otherwise creates full-resolution 4:4:4 pools for every cut. */
export function clipFadeFilter(name: string, duration: number, fps: number, effect: 'fade' | 'dissolve' = 'fade'): string {
  const time = nextFrameTime(fps)
  const frameDuration = Math.max(1, Math.round(duration * fps)) / fps
  const weight = effect === 'fade' ? smoothRamp(time, 0, frameDuration) : linearRamp(time, 0, frameDuration)
  return `${frameBlend(name, [weight], 1, time, true)},format=yuv420p`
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
  const time = nextFrameTime(request.canvas.fps)
  const weights: string[] = []
  let start = 0
  for (const segment of request.segments) {
    if (segment.kind !== 'freeze' && segment.transition?.effect === 'dissolve') {
      const progress = linearRamp(time, start, segment.transition.duration)
      weights.push(`10*${progress}*(1-${progress})`)
    }
    start += segmentOutputDuration(segment)
  }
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
 * using the full clip-transition filter library (wipes, shaders, Matrix, cats).
 */
function applyBlackEdgeTransition(
  filters: string[],
  request: ExportRequest,
  input: string,
  tag: string,
  start: number,
  duration: number,
  effect: TransitionEffect,
  direction: 'in' | 'out'
): string {
  const total = timelineDuration(request.segments)
  const { width, height, fps } = request.canvas
  const totalFrames = Math.max(1, Math.round(total * fps))
  const startFrame = Math.max(0, Math.min(totalFrames, Math.round(start * fps)))
  const endFrame = Math.max(startFrame, Math.min(totalFrames, Math.round(Math.min(total, start + duration) * fps)))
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
    // On Outro, reserve the final frame as guaranteed pure black so no xfade boundary sliver survives.
    const mixFrames = direction === 'out' ? edgeFrames - 1 : edgeFrames
    const effectDuration = Math.max(0.001, mixFrames / fps)
    const outgoing = direction === 'in' ? `[${blackLabel}]` : `[${midTrim}]`
    const incoming = direction === 'in' ? `[${midTrim}]` : `[${blackLabel}]`
    if (mixFrames === 1) {
      filters.push(`${outgoing}trim=end_frame=1,${resetTs},format=yuv420p${rawMixed}`, `${incoming}nullsink`)
    } else {
      const creative = creativeTransitionFilters(
        effect, outgoing, incoming, `${tag}out`, `${tag}in`, rawMixed, fps, effectDuration, width, height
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

export function addVideoRangeTransitionFilters(filters: string[], request: ExportRequest, input: string): string {
  let current = input
  const nextTime = nextFrameTime(request.canvas.fps)
  for (const [index, rawEffect] of (request.videoTransitions ?? []).entries()) {
    const effect = fitVideoRangeTransition(rawEffect)
    if (effect.into && !isSimpleRangeEffect(effect.into.effect)) {
      current = applyBlackEdgeTransition(
        filters, request, current, `vrci${index}`, effect.start, effect.into.duration, effect.into.effect, 'in'
      )
    }
    if (effect.out && !isSimpleRangeEffect(effect.out.effect)) {
      const outStart = effect.start + effect.duration - effect.out.duration
      current = applyBlackEdgeTransition(
        filters, request, current, `vrco${index}`, outStart, effect.out.duration, effect.out.effect, 'out'
      )
    }
    const fadeWeights: string[] = []
    if (effect.into?.effect === 'fade' || effect.into?.effect === 'dissolve') {
      fadeWeights.push(edgeWeight(nextTime, effect.start, effect.into.duration))
    }
    if (effect.out?.effect === 'fade' || effect.out?.effect === 'dissolve') {
      fadeWeights.push(edgeWeight(nextTime, effect.start + effect.duration - effect.out.duration, effect.out.duration, true))
    }
    if (fadeWeights.length > 0) {
      const clean = `vrfadeclean${index}`
      const black = `vrblack${index}`
      const output = `vrfade${index}`
      filters.push(
        `[${current}]null[${clean}]`,
        `color=c=black:s=${request.canvas.width}x${request.canvas.height}:r=${request.canvas.fps}:d=${seconds(timelineDuration(request.segments))},settb=AVTB[${black}]`,
        `[${clean}][${black}]${frameBlend(output, fadeWeights, effect.start === 0 && (effect.into?.effect === 'fade' || effect.into?.effect === 'dissolve') ? 0 : 1, nextTime)}[${output}]`
      )
      current = output
    }

    const blurWeights: string[] = []
    if (effect.into?.effect === 'hblur' || effect.into?.effect === 'dissolve') {
      blurWeights.push(edgeWeight(nextTime, effect.start, effect.into.duration))
    }
    if (effect.out?.effect === 'hblur' || effect.out?.effect === 'dissolve') {
      blurWeights.push(edgeWeight(nextTime, effect.start + effect.duration - effect.out.duration, effect.out.duration, true))
    }
    if (blurWeights.length > 0) {
      const clean = `vrclean${index}`
      const blurInput = `vrblurin${index}`
      const blurred = `vrblur${index}`
      const output = `vrout${index}`
      const active = activeWeight(blurWeights, nextTime)
      filters.push(
        `[${current}]split=2[${clean}][${blurInput}]`,
        `[${blurInput}]gblur=sigma=18:steps=2:enable='gt(${active},0)'[${blurred}]`,
        `[${clean}][${blurred}]${frameBlend(output, blurWeights, effect.start === 0 && (effect.into?.effect === 'hblur' || effect.into?.effect === 'dissolve') ? 0 : 1, nextTime)}[${output}]`
      )
      current = output
    }
  }
  return current
}
