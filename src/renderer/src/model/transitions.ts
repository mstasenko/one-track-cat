import type { CSSProperties } from 'react'
import { smoothstep } from '@shared/focus-zoom'
import type { EditSession, SourceSegment, TransitionEffect, VideoTransition } from '@shared/types'
import { spinTransform } from '@shared/spin-transition'
import { catClawMaskImage, catEyeClipPath, catHeadMaskImage, catPawMaskImage, catPounceTransform, cyberpunkMaskImage, glitchMaskImage, matrixMaskImage, pullOutScale, strayMaskImage } from '@shared/creative-transitions'
import { strayProgress, type StrayTransitionEffect } from '@shared/stray-transitions'
import { hexShatterMaskImage } from '@shared/shader-transitions'
import { clamp, isFreezeSegment, positionAtOutputTime, sourceForSegment } from './timeline'
import { videoRangeStyleAtTime } from './video-range-transition'

interface ActiveTransition extends VideoTransition {
  previousSegmentIndex: number
  progress: number
}

interface TransitionStyles {
  current: CSSProperties
  previous: CSSProperties
}

export interface TransitionPreview {
  active: ActiveTransition
  currentSourceTime: number
  currentPath: string
  currentPlaybackRate: number
  previousSourceTime: number
  previousPath: string
  previousPlaybackRate: number
  styles: TransitionStyles
}

/** Returns the transition active during the beginning of the current segment. */
export function transitionAtOutputTime(
  segments: SourceSegment[],
  outputTime: number
): ActiveTransition | null {
  const position = positionAtOutputTime(segments, outputTime)
  const previous = position ? segments[position.segmentIndex - 1] : undefined
  if (!position || position.segmentIndex === 0 || isFreezeSegment(position.segment) || !previous) return null
  const transition = position.segment.transition
  if (!transition) return null
  const elapsed = outputTime - position.outputStart
  if (elapsed < 0 || elapsed >= transition.duration) return null
  return {
    ...transition,
    previousSegmentIndex: position.segmentIndex - 1,
    progress: clamp(elapsed / transition.duration, 0, 1)
  }
}

function spinStyle(progress: number, incoming: boolean, aspectRatio: number): CSSProperties {
  const transform = spinTransform(progress, incoming, aspectRatio)
  return {
    ...(incoming ? { opacity: smoothstep(progress) } : {}),
    transform: `rotate(${transform.angle * 180 / Math.PI}deg) scale(${transform.scale})`
  }
}

/** Clockwise radial wedge polygon from 12 o'clock matching FFmpeg's xfade=radial. */
function radialClipPath(progress: number): string {
  if (progress <= 0) return 'polygon(50% 50%, 50% 0%, 50% 0%)'
  if (progress >= 1) return 'polygon(0% 0%, 100% 0%, 100% 100%, 0% 100%)'
  const points = ['50% 50%', '50% 0%']
  const corners: readonly (readonly [threshold: number, point: string])[] = [
    [0.125, '100% 0%'],
    [0.375, '100% 100%'],
    [0.625, '0% 100%'],
    [0.875, '0% 0%']
  ]
  for (const [threshold, point] of corners) {
    if (progress > threshold) points.push(point)
  }
  const angle = progress * Math.PI * 2
  const x = (50 + Math.sin(angle) * 75).toFixed(2)
  const y = (50 - Math.cos(angle) * 75).toFixed(2)
  points.push(`${x}% ${y}%`)
  return `polygon(${points.join(', ')})`
}

/** Diagonal slash polygon sweeping bottom-right toward top-left, matching FFmpeg xfade=diagtl. */
function diagonalSlashClipPath(progress: number): string {
  if (progress <= 0.5) {
    const edge = (100 - progress * 200).toFixed(2)
    return `polygon(100% 100%, ${edge}% 100%, 100% ${edge}%)`
  }
  const edge = ((2 - progress * 2) * 100).toFixed(2)
  return `polygon(100% 100%, 0% 100%, 0% ${edge}%, ${edge}% 0%, 100% 0%)`
}

type StyleBuilder = (progress: number, aspectRatio: number) => TransitionStyles

function strayStyle(effect: StrayTransitionEffect): StyleBuilder {
  return (p, aspectRatio) => {
    const q = strayProgress(p)
    if (q <= 1 / 32) return { current: { opacity: 0 }, previous: {} }
    if (q >= 31 / 32) return { current: { opacity: 1 }, previous: {} }
    const mask = strayMaskImage(effect, q, aspectRatio)
    return {
      current: { maskImage: mask, WebkitMaskImage: mask, maskSize: '100% 100%', WebkitMaskSize: '100% 100%' },
      previous: {}
    }
  }
}

/**
 * Exhaustive CSS preview table paired 1:1 with FFmpeg xfade / custom filters.
 * Keeping incoming (`current`) and outgoing (`previous`) styles together avoids
 * drift between the two layers and enforces compile-time coverage of new effects.
 */
const transitionStyleBuilders: Record<TransitionEffect, StyleBuilder> = {
  fade: (p) => ({ current: { opacity: p * p * (3 - 2 * p) }, previous: {} }),
  dissolve: (p) => {
    const blur = `blur(${10 * p * (1 - p)}px)`
    return { current: { opacity: p, filter: blur }, previous: { filter: blur } }
  },
  fadewhite: (p) => ({
    // High peak multiplier washes dark gameplay frames to pure white at midpoint (p = 0.5).
    current: { opacity: p >= 0.5 ? 1 : 0, filter: `brightness(${1 + 24 * (1 - p)})` },
    previous: { filter: `brightness(${1 + 24 * p})` }
  }),
  fadeblack: (p) => ({
    current: { opacity: p >= 0.5 ? 1 : 0, filter: `brightness(${Math.max(0, 2 * p - 1)})` },
    previous: { filter: `brightness(${Math.max(0, 1 - 2 * p)})` }
  }),
  glitch: (p) => {
    const mask = glitchMaskImage(p)
    const shake = Math.round(Math.sin(p * 37) * 4 * Math.sin(p * Math.PI))
    const filter = `drop-shadow(${shake}px 0 0 #00f5ff) drop-shadow(${-shake}px 0 0 #ff2a6d)`
    return {
      current: { maskImage: mask, WebkitMaskImage: mask, transform: `translateX(${shake}px)`, filter },
      previous: { transform: `translateX(${-shake}px)`, filter }
    }
  },
  cyberglitch: (p) => {
    const mask = cyberpunkMaskImage('cyberglitch', p)
    const shake = Math.round(Math.sin(p * 43) * 5 * Math.sin(p * Math.PI))
    const filter = `drop-shadow(${shake}px 0 0 #00f5ff) drop-shadow(${-shake}px 0 0 #ff22b8)`
    return {
      current: { maskImage: mask, WebkitMaskImage: mask, transform: `translateX(${shake}px)`, filter },
      previous: { transform: `translateX(${-shake}px)`, filter }
    }
  },
  cyberscan: (p) => {
    const mask = cyberpunkMaskImage('cyberscan', p)
    return {
      current: { maskImage: mask, WebkitMaskImage: mask, filter: `drop-shadow(0 0 ${(Math.sin(Math.PI * p) * 10).toFixed(1)}px #00f0ff)` },
      previous: {}
    }
  },
  holowipe: (p, aspectRatio) => {
    const mask = cyberpunkMaskImage('holowipe', p, aspectRatio)
    return {
      current: { maskImage: mask, WebkitMaskImage: mask, filter: `drop-shadow(0 0 ${(Math.sin(Math.PI * p) * 8).toFixed(1)}px #22f2ff)` },
      previous: {}
    }
  },
  datamosh: (p) => {
    const burst = Math.sin(Math.PI * p)
    return {
      current: { opacity: p * p * (3 - 2 * p), transform: `scale(${(1 + burst * 0.14).toFixed(4)})`, filter: `drop-shadow(${(burst * 5).toFixed(1)}px 0 0 #ff24c8)` },
      previous: { transform: `scale(${(1 + burst * 0.18).toFixed(4)})`, filter: `blur(${(burst * 4).toFixed(2)}px)` }
    }
  },
  straydigitize: strayStyle('straydigitize'),
  straydefluxor: strayStyle('straydefluxor'),
  strayneon: strayStyle('strayneon'),
  straysentinel: strayStyle('straysentinel'),
  matrix: (p, aspectRatio) => {
    const mask = matrixMaskImage(p, aspectRatio)
    return { current: { maskImage: mask, WebkitMaskImage: mask }, previous: {} }
  },
  pullout: (p) => ({
    current: { opacity: p, transform: `scale(${pullOutScale(p).toFixed(4)})` },
    previous: { opacity: 1 - p * 0.35 }
  }),
  vortex: (p, aspectRatio) => {
    const twist = Math.sin(Math.PI * p)
    const angleRad = Math.PI * p
    const ratio = Number.isFinite(aspectRatio) && aspectRatio > 0 ? aspectRatio : 16 / 9
    const c = Math.abs(Math.cos(angleRad))
    const s = Math.abs(Math.sin(angleRad))
    // Match spin-transition cover scale so rotating +/-90deg never exposes uncovered corners.
    const cover = Math.max(c + s / ratio, c + s * ratio)
    return {
      current: { opacity: p, transform: `rotate(${(-180 * (1 - p)).toFixed(1)}deg) scale(${cover.toFixed(4)})`, filter: `blur(${(twist * 4).toFixed(2)}px)` },
      previous: { transform: `rotate(${(180 * p).toFixed(1)}deg) scale(${cover.toFixed(4)})`, filter: `blur(${(twist * 4).toFixed(2)}px)` }
    }
  },
  ripple: (p) => {
    const wave = Math.sin(Math.PI * p)
    return {
      current: { clipPath: `circle(${(p * 78).toFixed(2)}% at 50% 50%)`, filter: `blur(${(wave * 5).toFixed(2)}px)` },
      previous: { transform: `scale(${(1 + wave * 0.06).toFixed(4)})`, filter: `blur(${(wave * 4).toFixed(2)}px)` }
    }
  },
  shockwave: (p) => {
    const blast = Math.sin(Math.PI * p)
    return {
      current: { clipPath: `circle(${(p * 78).toFixed(2)}% at 50% 50%)`, filter: `brightness(${(1 + blast * 0.5).toFixed(2)})` },
      previous: { transform: `scale(${(1 + blast * 0.12).toFixed(4)})`, filter: `blur(${(blast * 6).toFixed(2)}px)` }
    }
  },
  hexshatter: (p) => {
    const mask = hexShatterMaskImage(p)
    return { current: { maskImage: mask, WebkitMaskImage: mask }, previous: {} }
  },
  nyancat: (p) => {
    const rightInset = clamp(1 - (p * 1.62 - 0.22), 0, 1) * 100
    return { current: { clipPath: `inset(0 ${rightInset.toFixed(2)}% 0 0)` }, previous: {} }
  },
  catlaser: (p) => {
    const glow = Math.sin(Math.PI * p)
    const edgeY = Math.min(1, (p * 1.45) / 0.72) * 100
    const midY = Math.max(0, Math.min(1, (p * 1.45) / 0.72 - 0.5)) * 100
    return {
      current: { clipPath: `polygon(0% 0%, 100% 0%, 100% ${edgeY.toFixed(1)}%, 50% ${midY.toFixed(1)}%, 0% ${edgeY.toFixed(1)}%)`, filter: `drop-shadow(0 0 ${(glow * 10).toFixed(1)}px #ff2a4a)` },
      previous: { filter: `brightness(${(1 + glow * 0.25).toFixed(2)})` }
    }
  },
  catclaw: (p) => {
    const mask = catClawMaskImage(p)
    const glow = Math.sin(Math.PI * p)
    return { current: { maskImage: mask, WebkitMaskImage: mask, filter: `drop-shadow(0 0 ${(glow * 8).toFixed(1)}px #ffae2b)` }, previous: {} }
  },
  cateye: (p, aspectRatio) => ({
    current: { clipPath: catEyeClipPath(p, aspectRatio), filter: `drop-shadow(0 0 ${(Math.sin(Math.PI * p) * 10).toFixed(1)}px #b8ff3c)` },
    previous: {}
  }),
  catpaw: (p, aspectRatio) => {
    const mask = catPawMaskImage(p, aspectRatio)
    return { current: { maskImage: mask, WebkitMaskImage: mask, filter: `drop-shadow(0 0 ${(Math.sin(Math.PI * p) * 8).toFixed(1)}px #ff85c0)` }, previous: {} }
  },
  cathead: (p, aspectRatio) => {
    const mask = catHeadMaskImage(p, aspectRatio)
    return { current: { maskImage: mask, WebkitMaskImage: mask, filter: `drop-shadow(0 0 ${(Math.sin(Math.PI * p) * 10).toFixed(1)}px #ff48d2)` }, previous: {} }
  },
  catpounce: (p) => {
    const { outgoing, incoming, incomingOpacity } = catPounceTransform(p)
    return {
      current: { opacity: incomingOpacity, transform: incoming },
      previous: { transform: outgoing }
    }
  },
  // FFmpeg xfade=wipeleft reveals incoming from the right; wiperight reveals from the left.
  wipeleft: (p) => ({ current: { clipPath: `inset(0 0 0 ${(1 - p) * 100}%)` }, previous: {} }),
  wiperight: (p) => ({ current: { clipPath: `inset(0 ${(1 - p) * 100}% 0 0)` }, previous: {} }),
  slideleft: (p) => ({
    current: { transform: `translateX(${(1 - p) * 100}%)` },
    previous: { transform: `translateX(${-p * 28}%)` }
  }),
  slideright: (p) => ({
    current: { transform: `translateX(${-(1 - p) * 100}%)` },
    previous: { transform: `translateX(${p * 28}%)` }
  }),
  slideup: (p) => ({
    current: { transform: `translateY(${(1 - p) * 100}%)` },
    previous: { transform: `translateY(${-p * 28}%)` }
  }),
  diagtl: (p) => ({ current: { clipPath: diagonalSlashClipPath(p) }, previous: {} }),
  radial: (p) => ({ current: { clipPath: radialClipPath(p) }, previous: {} }),
  circleopen: (p) => ({ current: { clipPath: `circle(${p * 75}% at 50% 50%)` }, previous: {} }),
  vertopen: (p) => {
    const inset = `${(1 - p) * 50}%`
    return { current: { clipPath: `inset(0 ${inset} 0 ${inset})` }, previous: {} }
  },
  horzopen: (p) => {
    const inset = `${(1 - p) * 50}%`
    return { current: { clipPath: `inset(${inset} 0 ${inset} 0)` }, previous: {} }
  },
  zoomin: (p) => ({
    current: { opacity: p, transform: `scale(${0.72 + p * 0.28})` },
    previous: { filter: `brightness(${1 - p * 0.3})`, transform: `scale(${1 + p * 0.08})` }
  }),
  // FFmpeg squeezeh collapses into a horizontal band (scaleY); squeezev collapses into a vertical band (scaleX).
  squeezeh: (p) => ({
    current: { opacity: p, transform: `scaleY(${Math.max(0.01, p)})` },
    previous: { opacity: 1 - p, transform: `scaleY(${Math.max(0.01, 1 - p)})` }
  }),
  squeezev: (p) => ({
    current: { opacity: p, transform: `scaleX(${Math.max(0.01, p)})` },
    previous: { opacity: 1 - p, transform: `scaleX(${Math.max(0.01, 1 - p)})` }
  }),
  pixelize: (p) => {
    const peak = 1 - Math.abs(2 * p - 1)
    const filter = `blur(${(peak * 10).toFixed(2)}px) contrast(${(1 + peak * 0.45).toFixed(2)})`
    return { current: { opacity: p, filter }, previous: { filter } }
  },
  hblur: (p) => ({
    current: { opacity: p, filter: `blur(${(1 - p) * 18}px)` },
    previous: { filter: `blur(${p * 12}px)` }
  }),
  spin: (p, aspectRatio) => ({
    current: spinStyle(p, true, aspectRatio),
    previous: spinStyle(p, false, aspectRatio)
  })
}

export function transitionStyles(
  transition: Pick<ActiveTransition, 'effect' | 'progress'>,
  canvas?: Pick<EditSession['canvas'], 'width' | 'height'>
): TransitionStyles {
  const progress = clamp(transition.progress, 0, 1)
  const aspectRatio = canvas && canvas.height > 0 ? canvas.width / canvas.height : 16 / 9
  return transitionStyleBuilders[transition.effect](progress, aspectRatio)
}

export function transitionPreviewAtOutputTime(
  session: EditSession,
  outputTime: number
): TransitionPreview | null {
  const position = positionAtOutputTime(session.segments, outputTime)
  const active = transitionAtOutputTime(session.segments, outputTime)
  if (!active || !position) return null
  const previous = session.segments[active.previousSegmentIndex]
  if (!previous) return null
  const previousSource = sourceForSegment(session, previous)
  const currentSource = sourceForSegment(session, position.segment)
  if (!previousSource || !currentSource) return null
  const styles = transitionStyles(active, session.canvas)
  const rangeStyle = videoRangeStyleAtTime(session.videoTransitions ?? [], outputTime)
  const merge = (style: CSSProperties): CSSProperties => ({
    ...rangeStyle,
    ...style,
    opacity: (typeof rangeStyle.opacity === 'number' ? rangeStyle.opacity : 1) *
      (typeof style.opacity === 'number' ? style.opacity : 1),
    filter: [rangeStyle.filter, style.filter].filter(Boolean).join(' ') || undefined
  })
  return {
    active,
    currentSourceTime: position.sourceTime,
    currentPath: currentSource.playbackPath,
    currentPlaybackRate: isFreezeSegment(position.segment) ? 0 : (position.segment.playbackRate ?? 1),
    previousPath: previousSource.playbackPath,
    previousPlaybackRate: isFreezeSegment(previous) ? 0 : (previous.playbackRate ?? 1),
    // Continue past the cut using available source footage; never rewind the tail.
    previousSourceTime: isFreezeSegment(previous)
      ? previous.sourceTime
      : Math.min(previousSource.metadata.duration - 1 / previousSource.metadata.fps,
        previous.sourceEnd + active.progress * active.duration * (previous.playbackRate ?? 1)),
    styles: { current: merge(styles.current), previous: merge(styles.previous) }
  }
}
