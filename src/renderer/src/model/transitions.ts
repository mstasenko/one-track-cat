import type { CSSProperties } from 'react'
import { smoothstep } from '@shared/focus-zoom'
import type { EditSession, LegacyTransitionEffect, SourceSegment, VideoTransition } from '@shared/types'
import { isRunnerTransition } from '@shared/transitions/registry'
import { spinTransform } from '@shared/spin-transition'
import {
  catClawMaskImage, catEyeClipPath, catHeadMaskImage, catPawMaskImage, catPounceTransform, cyberpunkMaskImage, glitchMaskImage, codeRainMaskImage,
  pullOutScale, alleyMaskImage
} from '@shared/creative-transitions'
import { alleyProgress, type AlleyTransitionEffect } from '@shared/alley-transitions'
import { hexShatterMaskImage } from '@shared/shader-transitions'
import { joinFootage, joinFrames, segmentOutputDuration, timelineDuration } from '@shared/segment-time'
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
  /** Opacity and blur of an Intro or Outro over the join, which export applies to the mixed picture. */
  range: CSSProperties
}

/**
 * Source time of the outgoing picture export mixes at `outputTime`: output frame n of the outgoing segment, counted on the
 * frame plan, up to the last picture of the footage its join keeps (joinFootage) and of the file.
 */
function outgoingSourceTime(session: EditSession, index: number, outputTime: number): number {
  const previous = session.segments[index]
  const source = previous && sourceForSegment(session, previous)
  if (!previous || isFreezeSegment(previous) || !source) return 0
  const { fps } = session.canvas
  const rate = previous.playbackRate ?? 1
  const frame = Math.floor(outputTime * fps + 1e-6) - Math.round(timelineDuration(session.segments.slice(0, index)) * fps)
  const lastPicture = 1 / (source.metadata.fps > 0 ? source.metadata.fps : fps)
  const footageEnd = previous.sourceEnd + joinFootage(session.segments[index + 1]) * rate
  return Math.min(previous.sourceStart + frame / fps * rate, footageEnd - lastPicture, source.metadata.duration - lastPicture)
}

/**
 * The join on screen at `outputTime`, on the export's frame plan (joinFrames): it covers the same frames as the export,
 * and `duration` is its snapped length. Its first frame can snap up to half a frame before the cut, so the segment after
 * the one at `outputTime` is checked too.
 */
export function transitionAtOutputTime(
  segments: SourceSegment[],
  outputTime: number,
  fps: number
): ActiveTransition | null {
  const position = positionAtOutputTime(segments, outputTime)
  if (!position) return null
  const candidates = [
    [position.segmentIndex, position.outputStart],
    [position.segmentIndex + 1, position.outputStart + segmentOutputDuration(position.segment)]
  ] as const
  for (const [index, start] of candidates) {
    const segment = segments[index]
    const plan = joinFrames(segments, index, start, fps)
    if (!plan || !segment || isFreezeSegment(segment) || !segment.transition) continue
    const frame = outputTime * fps - plan.first
    // Frame f is on screen from f / fps; the epsilon keeps a time exactly on a frame on that frame.
    if (frame + 1e-6 < 0 || frame + 1e-6 >= plan.frames) continue
    return { ...segment.transition, duration: plan.frames / fps, previousSegmentIndex: index - 1, progress: clamp(frame / plan.frames, 0, 1) }
  }
  return null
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

function alleyStyle(effect: AlleyTransitionEffect): StyleBuilder {
  return (p, aspectRatio) => {
    const q = alleyProgress(p)
    if (q <= 1 / 32) return { current: { opacity: 0 }, previous: {} }
    if (q >= 31 / 32) return { current: { opacity: 1 }, previous: {} }
    const mask = alleyMaskImage(effect, q, aspectRatio)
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
const transitionStyleBuilders: Record<LegacyTransitionEffect, StyleBuilder> = {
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
  pixeldigitize: alleyStyle('pixeldigitize'),
  uvburst: alleyStyle('uvburst'),
  alleyneon: alleyStyle('alleyneon'),
  scansweep: alleyStyle('scansweep'),
  coderain: (p, aspectRatio) => {
    const mask = codeRainMaskImage(p, aspectRatio)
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
  rainbowtrail: (p) => {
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
  // Runner effects are drawn by the WebGL canvas above both videos; this crossfade shows only without WebGL2.
  if (isRunnerTransition(transition.effect)) return transitionStyleBuilders.fade(progress, aspectRatio)
  return transitionStyleBuilders[transition.effect](progress, aspectRatio)
}

export function transitionPreviewAtOutputTime(
  session: EditSession,
  outputTime: number
): TransitionPreview | null {
  const position = positionAtOutputTime(session.segments, outputTime)
  const active = transitionAtOutputTime(session.segments, outputTime, session.canvas.fps)
  if (!active || !position) return null
  const previous = session.segments[active.previousSegmentIndex]
  const incoming = session.segments[active.previousSegmentIndex + 1]
  if (!previous || !incoming) return null
  const previousSource = sourceForSegment(session, previous)
  const currentSource = sourceForSegment(session, incoming)
  if (!previousSource || !currentSource) return null
  // In the half frame before the cut the playhead is still in the outgoing segment: the incoming one shows its first frame.
  const currentSourceTime = position.segment === incoming ? position.sourceTime : incoming.kind === 'freeze' ? incoming.sourceTime : incoming.sourceStart
  const styles = transitionStyles(active, session.canvas)
  const rangeStyle = videoRangeStyleAtTime(session.videoTransitions ?? [], outputTime, session.canvas)
  // Export fades the joined frame, so the range's opacity is one veil above both layers (TransitionOverlayCanvas); each
  // layer states its own opacity, which also overrides the range style the player spreads under it.
  const merge = (style: CSSProperties): CSSProperties => ({
    ...rangeStyle,
    ...style,
    opacity: style.opacity ?? 1,
    filter: [rangeStyle.filter, style.filter].filter(Boolean).join(' ') || undefined
  })
  return {
    active,
    currentSourceTime,
    currentPath: currentSource.playbackPath,
    currentPlaybackRate: isFreezeSegment(incoming) ? 0 : (incoming.playbackRate ?? 1),
    previousPath: previousSource.playbackPath,
    previousPlaybackRate: isFreezeSegment(previous) ? 0 : (previous.playbackRate ?? 1),
    previousSourceTime: isFreezeSegment(previous) ? previous.sourceTime : outgoingSourceTime(session, active.previousSegmentIndex, outputTime),
    styles: { current: merge(styles.current), previous: merge(styles.previous) },
    range: rangeStyle
  }
}
