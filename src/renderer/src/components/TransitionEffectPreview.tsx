import { useEffect, useRef, useState } from 'react'
import type { ProjectCanvas, TransitionEffect } from '@shared/types'
import { evaluateRichCatPixel, isRichCatTransition, type RichCatTransitionEffect } from '@shared/cat-transitions'
import { evaluateCyberpunkPixel, isCyberpunkTransition, type CyberpunkTransitionEffect } from '@shared/cyberpunk-transitions'
import { evaluateShaderPixel, isShaderTransition, type ShaderTransitionEffect } from '@shared/shader-transitions'
import { isAlleyTransition, alleyChannel, alleyGrid, alleySampler, type AlleyTransitionEffect } from '@shared/alley-transitions'
import { isRunnerTransition, type RunnerTransitionEffect } from '@shared/transitions/registry'
import { transitionStyles } from '../model/transitions'
import { drawRunnerCard, runnerCardAvailable, type CardPicture } from './runner-card'
import { videoRangeStyleAtTime } from '../model/video-range-transition'

export interface TransitionEffectPreviewProps {
  effect: TransitionEffect | 'none'
  label: string
  /** 'clip' previews clip-to-clip joins (Insert video); 'range' previews in/out against black/blur (Video transition). */
  mode: 'clip' | 'range'
  direction?: 'in' | 'out'
  fromLabel?: string
  toLabel?: string
  /** Keeps Timeline blue and Inserted green when previewing "Back to timeline". */
  swapScenes?: boolean
  duration?: number
  canvas?: Pick<ProjectCanvas, 'width' | 'height'>
}

const HOLD_START_MS = 350
const HOLD_END_MS = 450
const LANDSCAPE_CANVAS = { width: 16, height: 9 } as const

/** Maps loop elapsed time to a [0, 1] transition progress with brief pauses at both ends. */
function previewLoopProgress(elapsedMs: number, activeMs: number): number {
  const totalMs = HOLD_START_MS + activeMs + HOLD_END_MS
  const phase = ((elapsedMs % totalMs) + totalMs) % totalMs
  if (phase <= HOLD_START_MS) return 0
  if (phase >= HOLD_START_MS + activeMs) return 1
  return (phase - HOLD_START_MS) / activeMs
}

function sampleSceneA(u: number, v: number): readonly [number, number, number] {
  const grid = ((Math.floor(u * 10) + Math.floor(v * 6)) & 1) * 14
  return [36 + u * 45 + grid, 50 + v * 36 + grid, 78 + (1 - u) * 35 + grid]
}

function sampleSceneB(u: number, v: number): readonly [number, number, number] {
  const stripe = Math.sin((u + v) * 18) * 12
  return [22 + v * 40 + stripe, 92 + u * 55 + stripe, 84 + (1 - v) * 45 + stripe]
}

function wrapMirror(value: number): number {
  const mod = ((value % 2) + 2) % 2
  return mod <= 1 ? mod : 2 - mod
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

type CanvasTransitionEffect =
  | ShaderTransitionEffect | RichCatTransitionEffect | CyberpunkTransitionEffect | AlleyTransitionEffect | 'pixelize'

function isCanvasTransition(effect: string): effect is CanvasTransitionEffect {
  return effect === 'pixelize' || isShaderTransition(effect) || isRichCatTransition(effect) || isCyberpunkTransition(effect) || isAlleyTransition(effect)
}

const BLACK_RGB: readonly [number, number, number] = [0, 0, 0]

/** Real per-pixel Canvas 2D renderer mirroring both UV shaders and rich RGBA cat/code-rain overlays. */
function ShaderPreviewCanvas({ effect, progress, portrait, swapScenes, blackSide }: {
  effect: CanvasTransitionEffect
  progress: number
  portrait: boolean
  swapScenes: boolean
  blackSide?: 'from' | 'to'
}): React.JSX.Element {
  const alley = isAlleyTransition(effect)
  const pixelated = effect === 'rainbowtrail' || effect === 'coderain' || alley
  const [sw, sh] = alleyGrid(portrait ? 9 / 16 : 16 / 9)
  const longEdge = effect === 'rainbowtrail' ? 96 : effect === 'coderain' ? 128 : 144
  const shortEdge = effect === 'rainbowtrail' ? 54 : effect === 'coderain' ? 72 : 81
  const width = alley ? sw : portrait ? shortEdge : longEdge
  const height = alley ? sh : portrait ? longEdge : shortEdge
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const imageRef = useRef<ImageData | null>(null)
  useEffect(() => {
    const context = canvasRef.current?.getContext('2d')
    if (!context) return
    if (imageRef.current?.width !== width || imageRef.current.height !== height) {
      imageRef.current = context.createImageData(width, height)
    }
    const image = imageRef.current
    const data = image.data
    const richCat = isRichCatTransition(effect)
    const cyber = isCyberpunkTransition(effect)
    const shader = isShaderTransition(effect)
    const aspect = width / height
    const alleySample = isAlleyTransition(effect) ? alleySampler(effect, progress, aspect) : null
    const sampleFrom = blackSide === 'from' ? () => BLACK_RGB : swapScenes ? sampleSceneB : sampleSceneA
    const sampleTo = blackSide === 'to' ? () => BLACK_RGB : swapScenes ? sampleSceneA : sampleSceneB
    let offset = 0
    for (let y = 0; y < height; y += 1) {
      const v = (y + 0.5) / height
      for (let x = 0; x < width; x += 1) {
        const u = (x + 0.5) / width
        if (alleySample) {
          const s = alleySample(x, y)
          const a = sampleFrom(u, v)
          const b = sampleTo(u, v)
          data[offset] = alleyChannel(Math.round(a[0]), Math.round(b[0]), s.mix, s.r, s.a)
          data[offset + 1] = alleyChannel(Math.round(a[1]), Math.round(b[1]), s.mix, s.g, s.a)
          data[offset + 2] = alleyChannel(Math.round(a[2]), Math.round(b[2]), s.mix, s.b, s.a)
        } else if (richCat) {
          const sample = evaluateRichCatPixel(effect, u, v, progress, aspect)
          const a = sampleFrom(u, v)
          const b = sampleTo(u, v)
          const baseR = a[0] * (1 - sample.mix) + b[0] * sample.mix
          const baseG = a[1] * (1 - sample.mix) + b[1] * sample.mix
          const baseB = a[2] * (1 - sample.mix) + b[2] * sample.mix
          data[offset] = Math.min(255, Math.round(baseR * (1 - sample.a) + sample.r * sample.a))
          data[offset + 1] = Math.min(255, Math.round(baseG * (1 - sample.a) + sample.g * sample.a))
          data[offset + 2] = Math.min(255, Math.round(baseB * (1 - sample.a) + sample.b * sample.a))
        } else if (cyber) {
          const s = evaluateCyberpunkPixel(effect, u, v, progress, aspect)
          const aR = sampleFrom(wrapMirror(u + s.duR), wrapMirror(v + s.dvR))[0]
          const aG = sampleFrom(wrapMirror(u + s.duG), wrapMirror(v + s.dvG))[1]
          const aB = sampleFrom(wrapMirror(u + s.duB), wrapMirror(v + s.dvB))[2]
          const bR = sampleTo(wrapMirror(u + s.duR), wrapMirror(v + s.dvR))[0]
          const bG = sampleTo(wrapMirror(u + s.duG), wrapMirror(v + s.dvG))[1]
          const bB = sampleTo(wrapMirror(u + s.duB), wrapMirror(v + s.dvB))[2]
          const br = aR * (1 - s.mix) + bR * s.mix
          const bg = aG * (1 - s.mix) + bG * s.mix
          const bb = aB * (1 - s.mix) + bB * s.mix
          data[offset] = Math.min(255, Math.round(br * (1 - s.a) + s.r * s.a))
          data[offset + 1] = Math.min(255, Math.round(bg * (1 - s.a) + s.g * s.a))
          data[offset + 2] = Math.min(255, Math.round(bb * (1 - s.a) + s.b * s.a))
        } else if (effect === 'pixelize') {
          const env = Math.sin(Math.PI * progress)
          const rows = 1 / (0.005 + env * 0.095)
          const gx = Math.max(4, Math.floor(rows * aspect + 0.5))
          const gy = Math.max(4, Math.floor(rows + 0.5))
          const su = env > 0.005 ? (Math.floor(u * gx) + 0.5) / gx : u
          const sv = env > 0.005 ? (Math.floor(v * gy) + 0.5) / gy : v
          const m = progress * progress * (3 - 2 * progress)
          const a = sampleFrom(su, sv)
          const b = sampleTo(su, sv)
          data[offset] = Math.min(255, Math.round(a[0] * (1 - m) + b[0] * m))
          data[offset + 1] = Math.min(255, Math.round(a[1] * (1 - m) + b[1] * m))
          data[offset + 2] = Math.min(255, Math.round(a[2] * (1 - m) + b[2] * m))
        } else if (shader) {
          const { du, dv, mix, flash } = evaluateShaderPixel(effect, u, v, progress, aspect)
          const su = wrapMirror(u + du)
          const sv = wrapMirror(v + dv)
          const a = sampleFrom(su, sv)
          const b = sampleTo(su, sv)
          const boost = flash * 180
          data[offset] = Math.min(255, Math.round(a[0] * (1 - mix) + b[0] * mix + boost))
          data[offset + 1] = Math.min(255, Math.round(a[1] * (1 - mix) + b[1] * mix + boost))
          data[offset + 2] = Math.min(255, Math.round(a[2] * (1 - mix) + b[2] * mix + boost))
        }
        data[offset + 3] = 255
        offset += 4
      }
    }
    context.putImageData(image, 0, 0)
  }, [effect, progress, width, height, swapScenes, blackSide])
  return <canvas ref={canvasRef} className={`transition-preview-canvas${pixelated ? ' pixelated' : ''}`} width={width} height={height} />
}

const scenePictures = new Map<string, CardPicture>()

/** The two sample scenes as pictures, made once per card size so the card context keeps one texture of each. */
function scenePicture(scene: 'a' | 'b', width: number, height: number): CardPicture {
  const key = `${scene}:${width}x${height}`
  let picture = scenePictures.get(key)
  if (!picture) {
    const rgba = new Uint8Array(width * height * 4)
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const color = (scene === 'a' ? sampleSceneA : sampleSceneB)((x + 0.5) / width, (y + 0.5) / height)
        rgba.set([...color.map((channel) => Math.max(0, Math.min(255, Math.round(channel)))), 255], (y * width + x) * 4)
      }
    }
    picture = { width, height, rgba }
    scenePictures.set(key, picture)
  }
  return picture
}

/** Runner transitions drawn by the runner itself, as the player and export draw them, between the two sample scenes. */
function RunnerPreviewCanvas({ effect, progress, portrait, swapScenes, onFail }: {
  effect: RunnerTransitionEffect
  progress: number
  portrait: boolean
  swapScenes: boolean
  onFail: (effect: RunnerTransitionEffect) => void
}): React.JSX.Element {
  const [width, height] = portrait ? [81, 144] : [144, 81]
  const canvasRef = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if (!canvasRef.current) return
    const [from, to] = swapScenes ? ['b', 'a'] as const : ['a', 'b'] as const
    if (!drawRunnerCard(canvasRef.current, effect, progress, scenePicture(from, width, height), scenePicture(to, width, height))) onFail(effect)
  }, [effect, progress, width, height, swapScenes, onFail])
  return <canvas ref={canvasRef} className="transition-preview-canvas" data-runner-card={effect} width={width} height={height} />
}

function SceneCard({ variant, badge }: { variant: 'a' | 'b' | 'black'; badge: string }): React.JSX.Element {
  return (
    <div className={`transition-preview-card transition-preview-card-${variant}`}>
      <span className="transition-preview-badge">{badge}</span>
      {variant !== 'black' && (
        <div className="transition-preview-hud" aria-hidden="true">
          <span />
          <span />
        </div>
      )}
    </div>
  )
}

function rangeCaption(effect: TransitionEffect, direction: 'in' | 'out'): string {
  if (effect === 'hblur') return direction === 'out' ? 'Sharp → Blurred' : 'Blurred → Sharp'
  return direction === 'out' ? 'Clip → Black' : 'Black → Clip'
}

type SceneVariant = 'a' | 'b' | 'black'

/** The two cards and the caption: a range preview puts the clip against black, a clip preview shows both scenes. */
function sceneCards(
  effect: TransitionEffect,
  { mode, direction = 'in', fromLabel = 'Timeline', toLabel = 'Inserted', swapScenes = false }: TransitionEffectPreviewProps
): { caption: string; blackSide?: 'from' | 'to'; fromVariant: SceneVariant; toVariant: SceneVariant; fromText: string; toText: string } {
  const caption = mode === 'range' ? rangeCaption(effect, direction) : `${fromLabel} → ${toLabel}`
  const blackSide: 'from' | 'to' | undefined = mode === 'range' ? (direction === 'in' ? 'from' : 'to') : undefined
  const fromVariant: SceneVariant = blackSide === 'from' ? 'black' : swapScenes ? 'b' : 'a'
  const toVariant: SceneVariant = blackSide === 'to' ? 'black' : swapScenes ? 'a' : 'b'
  const fromText = blackSide === 'from' ? 'Black' : mode === 'range' ? 'Clip' : fromLabel
  const toText = blackSide === 'to' ? 'Black' : mode === 'range' ? 'Clip' : toLabel
  return { caption, blackSide, fromVariant, toVariant, fromText, toText }
}

/**
 * Floating live preview of the currently selected transition effect, reusing the
 * exact CSS / pixel-shader math used in the main player and FFmpeg export.
 */
export function TransitionEffectPreview(props: TransitionEffectPreviewProps): React.JSX.Element | null {
  const { effect, label, mode, direction = 'in', swapScenes = false, duration = 1, canvas } = props
  const reducedMotion = prefersReducedMotion()
  const [animatedProgress, setAnimatedProgress] = useState(0)
  const progress = reducedMotion ? 0.5 : animatedProgress
  const rawDuration = Number.isFinite(duration) ? duration : 1
  const activeMs = Math.round(Math.min(Math.max(rawDuration, 0.55), 1.6) * 1000)
  const portrait = Boolean(canvas && canvas.height > canvas.width)
  const stageCanvas = portrait ? { width: 9, height: 16 } : LANDSCAPE_CANVAS
  // The card context is made when the picker opens (this preview mounts with it), never on a hover; an effect that fails
  // to draw falls back to the crossfade.
  const [runnerCards] = useState(runnerCardAvailable)
  const [failedCard, setFailedCard] = useState<RunnerTransitionEffect | null>(null)

  useEffect(() => {
    if (effect === 'none' || reducedMotion) return
    let frameId = 0
    let startedAt: number | null = null
    const tick = (now: number): void => {
      startedAt ??= now
      setAnimatedProgress(previewLoopProgress(now - startedAt, activeMs))
      frameId = requestAnimationFrame(tick)
    }
    frameId = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frameId)
  }, [effect, mode, direction, activeMs, swapScenes, reducedMotion])

  if (effect === 'none') return null

  const simpleRange = mode === 'range' && (effect === 'fade' || effect === 'dissolve' || effect === 'hblur')
  const usePixelShader = !simpleRange && isCanvasTransition(effect)
  const runnerCard = mode === 'clip' && isRunnerTransition(effect) && runnerCards && failedCard !== effect
  const clipStyles = !simpleRange && !usePixelShader && !runnerCard ? transitionStyles({ effect, progress }, stageCanvas) : null
  const rangeStyle = simpleRange
    ? videoRangeStyleAtTime([{
      id: 'transition-preview',
      start: 0,
      duration: 1,
      ...(direction === 'out'
        ? { out: { effect, duration: 1 } }
        : { into: { effect, duration: 1 } })
    }], progress)
    : undefined
  const { caption, blackSide, fromVariant, toVariant, fromText, toText } = sceneCards(effect, props)

  return (
    <aside className="asset-hover-card transition-effect-card" aria-label={`Preview of ${label}`}>
      <strong title={label}>{label}</strong>
      <div className={`transition-preview-stage${portrait ? ' portrait' : ''}`}>
        {usePixelShader ? (
          <ShaderPreviewCanvas effect={effect} progress={progress} portrait={portrait} swapScenes={swapScenes} blackSide={blackSide} />
        ) : runnerCard && isRunnerTransition(effect) ? (
          <RunnerPreviewCanvas effect={effect} progress={progress} portrait={portrait} swapScenes={swapScenes} onFail={setFailedCard} />
        ) : clipStyles ? (
          <>
            <div className="transition-preview-layer" style={clipStyles.previous}>
              <SceneCard variant={fromVariant} badge={fromText} />
            </div>
            <div className="transition-preview-layer" style={clipStyles.current}>
              <SceneCard variant={toVariant} badge={toText} />
            </div>
          </>
        ) : (
          <div className="transition-preview-layer" style={rangeStyle}>
            <SceneCard variant="a" badge="Clip" />
          </div>
        )}
      </div>
      <div className="transition-preview-footer">
        <span>{caption}</span>
        <div className="transition-preview-bar" aria-hidden="true">
          <div style={{ width: `${Math.round(progress * 100)}%` }} />
        </div>
      </div>
    </aside>
  )
}
