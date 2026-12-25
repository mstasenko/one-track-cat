import type { CSSProperties } from 'react'
import type { ProjectCanvas, TransitionEffect, VideoRangeTransition, VideoTransition } from '@shared/types'
import { smoothstep } from '@shared/focus-zoom'
import { fitVideoRangeTransition, rangeEdgeFrames, rangeEdgeProgress } from '@shared/video-range-transition'
import { transitionStyles } from './transitions'

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value))
}

function makeId(prefix: string): string {
  return `${prefix}-${globalThis.crypto.randomUUID()}`
}

const EPSILON = 0.0001
const EDGE_EPSILON = 0.001

export type VideoEndPosition = 'start' | 'end'

function isIntroEffect(effect: VideoRangeTransition): boolean {
  return Boolean(effect.into) && !effect.out
}

function isOutroEffect(effect: VideoRangeTransition): boolean {
  return Boolean(effect.out) && !effect.into
}

/** Returns the existing Intro (`'start'`) or Outro (`'end'`) transition, if present. */
export function findVideoEndTransition(
  effects: VideoRangeTransition[] | undefined,
  totalDuration: number,
  position: VideoEndPosition
): VideoTransition | undefined {
  if (!effects?.length || totalDuration <= EDGE_EPSILON) return undefined
  const found = effects.find((item) => position === 'start' ? isIntroEffect(item) : isOutroEffect(item))
  return position === 'start' ? found?.into : found?.out
}

/** Computes the effective fitted duration for an Intro or Outro on the current timeline. */
export function effectiveEndTransitionDuration(
  effects: VideoRangeTransition[] | undefined,
  totalDuration: number,
  position: VideoEndPosition,
  requestedDuration: number
): number {
  if (totalDuration < 0.05 || requestedDuration < 0.05) return 0
  const opposite = effects?.find((item) => position === 'start' ? isOutroEffect(item) : isIntroEffect(item))
  const oppositeDur = opposite
    ? ((position === 'start' ? opposite.out?.duration : opposite.into?.duration) ?? opposite.duration)
    : 0
  const maxNew = opposite
    ? Math.min(totalDuration, Math.max(totalDuration / 2, totalDuration - oppositeDur))
    : totalDuration
  const fitted = Math.min(requestedDuration, maxNew)
  return fitted >= 0.05 ? fitted : 0
}

/**
 * Replaces or removes an Intro (`'start'`, from black) or Outro (`'end'`, to black)
 * transition on the timeline without requiring a marked range. Strictly enforces at
 * most one Intro at `00:00` and one Outro at the end, trimming the opposite end only
 * when the two would overlap on a short clip.
 */
export function replaceVideoEndTransition(
  effects: VideoRangeTransition[],
  totalDuration: number,
  position: VideoEndPosition,
  transition: VideoTransition | undefined
): VideoRangeTransition[] {
  if (totalDuration <= EPSILON) return effects
  const existing = findVideoEndTransition(effects, totalDuration, position)
  const fittedDuration = transition ? effectiveEndTransitionDuration(effects, totalDuration, position, transition.duration) : 0
  if (!transition && !existing) return effects
  if (transition && fittedDuration < 0.05) return effects
  if (transition && existing?.effect === transition.effect && Math.abs(existing.duration - fittedDuration) <= EPSILON) {
    return effects
  }

  // Keep only the single surviving opposite-end transition (drops legacy interior/duplicate ranges).
  const opposite = effects.find((item) => position === 'start' ? isOutroEffect(item) : isIntroEffect(item))
  if (!transition) return opposite ? [opposite] : []

  const start = position === 'start' ? 0 : totalDuration - fittedDuration
  const result: VideoRangeTransition[] = []
  if (opposite) {
    const oppDur = (position === 'start' ? opposite.out?.duration : opposite.into?.duration) ?? opposite.duration
    const available = totalDuration - fittedDuration
    const keptDur = Math.min(oppDur, available)
    if (keptDur >= 0.05) {
      result.push(position === 'start'
        ? { ...opposite, start: totalDuration - keptDur, duration: keptDur, out: opposite.out ? { ...opposite.out, duration: keptDur } : undefined }
        : { ...opposite, start: 0, duration: keptDur, into: opposite.into ? { ...opposite.into, duration: keptDur } : undefined })
    }
  }
  const next: VideoRangeTransition = position === 'start'
    ? { id: makeId('video-transition'), start, duration: fittedDuration, into: { ...transition, duration: fittedDuration } }
    : { id: makeId('video-transition'), start, duration: fittedDuration, out: { ...transition, duration: fittedDuration } }
  return [...result, next].sort((left, right) => left.start - right.start)
}

/**
 * Keeps Intro (`into`-only at 00:00) and Outro (`out`-only at timeline end)
 * pinned to the new start and end of the whole video whenever timeline edits
 * insert, remove, freeze, replay, or retime segments.
 */
export function reanchorVideoEndTransitions(
  previousEffects: VideoRangeTransition[] | undefined,
  previousTotal: number,
  nextEffects: VideoRangeTransition[],
  nextTotal: number
): VideoRangeTransition[] {
  if (!previousEffects?.length || nextTotal <= EPSILON) return nextEffects
  const prevIntro = previousEffects.find((item) => item.start <= EDGE_EPSILON && isIntroEffect(item))
  const prevOutro = previousEffects.find((item) => item.start + item.duration >= previousTotal - EDGE_EPSILON && isOutroEffect(item))
  if (!prevIntro && !prevOutro) return nextEffects

  const result: VideoRangeTransition[] = []
  let introDur = 0
  if (prevIntro?.into) {
    const introMax = prevOutro?.out ? Math.max(nextTotal / 2, nextTotal - prevOutro.out.duration) : nextTotal
    introDur = Math.min(prevIntro.into.duration, introMax)
    if (introDur >= 0.05) {
      result.push({ id: prevIntro.id, start: 0, duration: introDur, into: { ...prevIntro.into, duration: introDur } })
    } else {
      introDur = 0
    }
  }
  if (prevOutro?.out) {
    const outroDur = Math.min(prevOutro.out.duration, Math.max(0, nextTotal - introDur))
    if (outroDur >= 0.05) {
      result.push({ id: prevOutro.id, start: nextTotal - outroDur, duration: outroDur, out: { ...prevOutro.out, duration: outroDur } })
    }
  }
  return result.sort((left, right) => left.start - right.start)
}

function edgeProgress(effect: VideoTransition | undefined, elapsed: number, fromStart: boolean): number {
  if (!effect) return 1
  const distance = fromStart ? elapsed : -elapsed
  return smoothstep(clamp(distance / effect.duration, 0, 1))
}

function isSimpleRangeEffect(effect: TransitionEffect | undefined): boolean {
  return effect === 'fade' || effect === 'dissolve' || effect === 'hblur'
}

export interface ActiveRangeTransition {
  effect: TransitionEffect
  progress: number
  direction: 'in' | 'out'
  videoStyle: CSSProperties
  blackVeilStyle?: CSSProperties
}

/**
 * Returns the active black-screen range transition (for non-fade/dissolve/hblur
 * effects) so the main player and hover preview can render wipes, shaders,
 * code rain, and cat overlays transitioning from/to black.
 */
export function activeComplexRangeTransitionAtTime(
  effects: VideoRangeTransition[],
  time: number,
  canvas: Pick<ProjectCanvas, 'width' | 'height' | 'fps'>
): ActiveRangeTransition | null {
  const found = effects.find((item) => time >= item.start && time <= item.start + item.duration)
  if (!found) return null
  const effect = fitVideoRangeTransition(found)
  const elapsed = time - effect.start
  const remaining = effect.start + effect.duration - time
  // On the export's frames, so both draw the same picture at every frame.
  const frame = time * canvas.fps
  if (effect.into && !isSimpleRangeEffect(effect.into.effect) && elapsed >= 0 && elapsed < effect.into.duration) {
    const progress = rangeEdgeProgress(frame, rangeEdgeFrames(effect.start, effect.into.duration, canvas.fps), 'in')
    const styles = transitionStyles({ effect: effect.into.effect, progress }, canvas)
    return { effect: effect.into.effect, progress, direction: 'in', videoStyle: styles.current }
  }
  if (effect.out && !isSimpleRangeEffect(effect.out.effect) && remaining >= 0 && remaining <= effect.out.duration) {
    const edge = rangeEdgeFrames(effect.start + effect.duration - effect.out.duration, effect.out.duration, canvas.fps)
    const progress = rangeEdgeProgress(frame, edge, 'out')
    const styles = transitionStyles({ effect: effect.out.effect, progress }, canvas)
    return {
      effect: effect.out.effect,
      progress,
      direction: 'out',
      videoStyle: styles.previous,
      blackVeilStyle: styles.current
    }
  }
  return null
}

/** Without a canvas only the fade, dissolve and blur edges are styled. */
export function videoRangeStyleAtTime(
  effects: VideoRangeTransition[],
  time: number,
  canvas?: Pick<ProjectCanvas, 'width' | 'height' | 'fps'>
): CSSProperties {
  const complex = canvas && activeComplexRangeTransitionAtTime(effects, time, canvas)
  if (complex) return complex.videoStyle
  const found = effects.find((item) => time >= item.start && time <= item.start + item.duration)
  if (!found) return {}
  const effect = fitVideoRangeTransition(found)
  const elapsed = time - effect.start
  const remaining = effect.start + effect.duration - time
  const intoProgress = edgeProgress(effect.into, elapsed, true)
  const outProgress = edgeProgress(effect.out, -remaining, false)
  let opacity = 1
  let blur = 0
  if (effect.into?.effect === 'fade' || effect.into?.effect === 'dissolve') opacity = Math.min(opacity, intoProgress)
  if (effect.out?.effect === 'fade' || effect.out?.effect === 'dissolve') opacity = Math.min(opacity, outProgress)
  if (effect.into?.effect === 'hblur' || effect.into?.effect === 'dissolve') blur = Math.max(blur, (1 - intoProgress) * 18)
  if (effect.out?.effect === 'hblur' || effect.out?.effect === 'dissolve') blur = Math.max(blur, (1 - outProgress) * 18)
  return {
    ...(opacity < 1 ? { opacity } : {}),
    ...(blur > 0.01 ? { filter: `blur(${blur}px)` } : {})
  }
}
