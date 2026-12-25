import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ProjectCanvas, TransitionEffect } from '@shared/types'
import { evaluateRichCatPixel, isRichCatTransition } from '@shared/cat-transitions'
import type { TransitionPreview } from '../model/transitions'
import type { ActiveRangeTransition } from '../model/video-range-transition'
import { frameProgress, isRunnerTransition } from '@shared/transitions/registry'
import { createWebGlTransitionRenderer, isGpuTransitionEffect, type WebGlTransitionRenderer } from './transition-webgl'
import type { PreviewAudioMixer } from './usePreviewAudioMixer'

interface TransitionVideoProps {
  preview: TransitionPreview | null
  fit: 'contain' | 'cover'
  objectPosition?: string
  className?: string
  playing?: boolean
  preloadPath?: string
  preloadTime?: number
  preloadRate?: number
  showFallback?: boolean
  audibleFallback?: boolean
  fallbackGain?: number
  audioCutTime?: number
  audioClockRef?: React.RefObject<HTMLVideoElement | null>
  mixer?: PreviewAudioMixer
  mediaRef?: React.RefObject<HTMLVideoElement | null>
  onPresentedTime?: (sourceTime: number, path: string) => void
}

function TransitionVideo({ side, preview, fit, objectPosition, className, playing = false, preloadPath = '', preloadTime = 0, preloadRate = 0, showFallback = false, audibleFallback = false, fallbackGain = 1, audioCutTime, audioClockRef, mixer, mediaRef, onPresentedTime }: TransitionVideoProps & {
  side: 'current' | 'previous'
}): React.JSX.Element | null {
  const videoRef = useRef<HTMLVideoElement>(null)
  const path = preview?.[`${side}Path`] ?? preloadPath
  const hasMedia = Boolean(path)
  const active = Boolean(preview) || showFallback
  const sourceTime = preview?.[`${side}SourceTime`] ?? preloadTime
  const rate = preview?.[`${side}PlaybackRate`] ?? preloadRate
  const [ready, setReady] = useState(false)
  const latestTime = useRef(sourceTime)
  const pendingSeekTime = useRef<number | null>(null)
  const onPresentedTimeRef = useRef(onPresentedTime)
  useLayoutEffect(() => {
    latestTime.current = sourceTime
    onPresentedTimeRef.current = onPresentedTime
  }, [sourceTime, onPresentedTime])
  const markReady = (): void => {
    const video = videoRef.current
    const tolerance = playing ? 0.25 : 0.001
    const target = pendingSeekTime.current
    const matchesSeek = target === null || Boolean(video && (playing && rate > 0
      ? video.currentTime >= target - tolerance
      : Math.abs(video.currentTime - target) <= tolerance))
    const decoded = Boolean(video && !video.seeking && video.readyState >= 2 && matchesSeek)
    if (decoded) pendingSeekTime.current = null
    setReady(decoded)
  }

  useEffect(() => {
    const video = videoRef.current
    return video && mixer ? mixer.register(video) : undefined
  }, [mixer, hasMedia])

  useLayoutEffect(() => {
    const video = videoRef.current
    return () => {
      if (video && !video.paused) video.pause()
    }
  }, [path])

  useEffect(() => {
    const video = videoRef.current
    if (video && mixer) mixer.setGain(video, 0)
  }, [mixer, path])

  useEffect(() => {
    const video = videoRef.current
    if (!video || !mixer) return
    if (!audibleFallback || !playing || rate <= 0) {
      mixer.setGain(video, 0)
      return
    }
    if (audioCutTime !== undefined) {
      // The primary decoder replaces both sources at the join. Finish the fade
      // before either decoder reaches it, including a late-starting fallback:
      // schedule it now, not after a pending play(), which lets the clip's abrupt
      // end through at full gain (and replays an ended element from zero).
      const clockTime = Math.max(video.currentTime, audioClockRef?.current?.currentTime ?? video.currentTime)
      const delay = (audioCutTime - clockTime) / rate - 0.01
      mixer.setGain(video, 0, delay, 0.01)
      return
    }

    // Fade in on the audio clock now, not once play() settles: the element's samples can flow long before its promise
    // does, and at a cut that wait was most of the silence. The mixer's startup gate ramps the first samples that
    // follow silence, as a paused or seeking element gives, so an early fade cannot click.
    mixer.setGain(video, fallbackGain)
    void video.play().catch(() => undefined)
  }, [path, playing, rate, audibleFallback, fallbackGain, audioCutTime, audioClockRef, mixer])

  useLayoutEffect(() => {
    const video = videoRef.current
    if (!video || !path) return
    const seek = (): void => {
      if (Math.abs(video.currentTime - latestTime.current) > (playing ? 0.25 : 0.001)) {
        setReady(false)
        pendingSeekTime.current = latestTime.current
        video.currentTime = latestTime.current
      } else {
        pendingSeekTime.current = null
        setReady(video.readyState >= 2)
      }
      if (playing && rate > 0) {
        video.playbackRate = rate
        void video.play().catch(() => undefined)
      } else video.pause()
    }
    if (video.readyState >= 1) seek()
    else {
      setReady(false)
      video.addEventListener('loadedmetadata', seek, { once: true })
      return () => video.removeEventListener('loadedmetadata', seek)
    }
  }, [path, playing, rate, active, preview?.active.previousSegmentIndex])

  useEffect(() => {
    const video = videoRef.current
    // Park inactive preloaders, but let a retained playing audio tail finish its
    // fade. Seeking that tail back to its captured handoff time makes it click.
    if (video && (!playing || (!active && rate <= 0)) && video.readyState >= 1 && Math.abs(video.currentTime - sourceTime) > 0.001) {
      setReady(false)
      pendingSeekTime.current = sourceTime
      video.currentTime = sourceTime
    }
  }, [active, playing, rate, sourceTime])

  useEffect(() => {
    const video = videoRef.current
    if (!video || !path || !playing || !onPresentedTimeRef.current) return
    let callbackId = 0
    let activeCallback = true
    const publish = (_now: number, metadata: VideoFrameCallbackMetadata): void => {
      if (!activeCallback) return
      // Keep this callback armed during preload. Some recordings begin with a
      // non-zero media timestamp, which must be known before a short transition starts.
      onPresentedTimeRef.current?.(metadata.mediaTime, path)
      callbackId = video.requestVideoFrameCallback(publish)
    }
    callbackId = video.requestVideoFrameCallback(publish)
    return () => {
      activeCallback = false
      video.cancelVideoFrameCallback(callbackId)
    }
  }, [path, playing])

  if (!path) return null
  const transitionStyle = preview?.styles[side]
  return (
    <video
      ref={(video) => { videoRef.current = video; if (mediaRef) mediaRef.current = video }}
      className={className}
      crossOrigin="anonymous"
      src={path}
      style={{
        objectFit: fit,
        objectPosition,
        ...transitionStyle,
        visibility: !active || ready ? 'visible' : 'hidden',
        ...(!active ? { opacity: 0 } : {})
      }}
      data-transition={preview?.active.effect}
      onLoadedData={markReady}
      onCanPlay={markReady}
      onPlaying={markReady}
      onSeeked={markReady}
      onTimeUpdate={markReady}
      muted={!mixer}
      preload="auto"
      playsInline
      aria-label={`${side === 'current' ? 'Incoming' : 'Outgoing'} transition video`}
    />
  )
}

export function OutgoingTransitionVideo(props: TransitionVideoProps): React.JSX.Element | null {
  return <TransitionVideo side="previous" {...props} />
}

export function IncomingTransitionVideo(props: TransitionVideoProps): React.JSX.Element | null {
  return <TransitionVideo side="current" {...props} />
}

/**
 * Draws visually rich RGBA overlays (code rain, rainbow trail, laser eyes, claw
 * streaks, cat eye, paw stamp, neon cat) AND full-resolution GPU WebGL shaders
 * (Vortex swirl, Liquid ripple, Shockwave ring, Cyberpunk glitch, Cyber laser
 * scan, Hologram dissolve, Neon warp) directly over the main player.
 */
export function TransitionOverlayCanvas({ preview, rangeTransition, canvas, outgoingVideoRef, incomingVideoRef, fit = 'contain', shortPosition }: {
  preview: TransitionPreview | null
  rangeTransition?: ActiveRangeTransition | null
  canvas: Pick<ProjectCanvas, 'width' | 'height'> & Partial<Pick<ProjectCanvas, 'fps'>>
  outgoingVideoRef?: React.RefObject<HTMLVideoElement | null>
  incomingVideoRef?: React.RefObject<HTMLVideoElement | null>
  fit?: 'contain' | 'cover'
  shortPosition?: number
}): React.JSX.Element | null {
  const effect = preview?.active.effect ?? rangeTransition?.effect
  const richOverlay = Boolean(effect && isRichCatTransition(effect))
  const gpuShader = isGpuTransitionEffect(effect)
  const active = richOverlay || gpuShader
  const portrait = canvas.height > canvas.width
  const pixelated = effect === 'rainbowtrail' || effect === 'coderain'
  const longEdge = effect === 'rainbowtrail' ? 96 : effect === 'coderain' ? 128 : 160
  const shortEdge = effect === 'rainbowtrail' ? 54 : effect === 'coderain' ? 72 : 90
  const width = portrait ? shortEdge : longEdge
  const height = portrait ? longEdge : shortEdge
  const progress = !preview ? (rangeTransition?.progress ?? 0)
    : isRunnerTransition(effect) ? frameProgress(preview.active.progress, preview.active.duration, canvas.fps) : preview.active.progress
  const rangeDirection = preview ? undefined : rangeTransition?.direction
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const imageRef = useRef<ImageData | null>(null)
  const glRef = useRef<{ element: HTMLCanvasElement; renderer: WebGlTransitionRenderer | null; lost: boolean } | null>(null)
  const gpuParamsRef = useRef<{
    effect: TransitionEffect
    progress: number
    canvas: { width: number; height: number }
    fit: 'contain' | 'cover'
    shortPosition?: number
    rangeDirection?: 'in' | 'out'
    outgoingVideoRef?: React.RefObject<HTMLVideoElement | null>
    incomingVideoRef?: React.RefObject<HTMLVideoElement | null>
  } | null>(null)
  useLayoutEffect(() => {
    gpuParamsRef.current = gpuShader
      ? { effect, progress, canvas: { width: canvas.width, height: canvas.height }, fit, shortPosition, rangeDirection, outgoingVideoRef, incomingVideoRef }
      : null
  })

  const drawGpuFrame = (): void => {
    const element = canvasRef.current
    const params = gpuParamsRef.current
    if (!element || !params || !isGpuTransitionEffect(params.effect)) return
    if (glRef.current?.element === element && glRef.current.lost) return
    if (glRef.current?.element !== element) {
      glRef.current?.renderer?.dispose()
      glRef.current = { element, renderer: createWebGlTransitionRenderer(element), lost: false }
    }
    glRef.current.renderer?.render({
      effect: params.effect,
      progress: params.progress,
      canvas: params.canvas,
      fit: params.fit,
      shortPosition: params.shortPosition,
      outgoing: params.rangeDirection === 'in' ? 'black' : (params.rangeDirection === 'out' ? params.incomingVideoRef : params.outgoingVideoRef)?.current ?? null,
      incoming: params.rangeDirection === 'out' ? 'black' : params.incomingVideoRef?.current ?? null
    })
  }

  useEffect(() => {
    if (!gpuShader) return
    const element = canvasRef.current
    if (!element) return
    const onContextLost = (event: Event): void => {
      event.preventDefault()
      glRef.current?.renderer?.dispose()
      glRef.current = { element, renderer: null, lost: true }
    }
    const onContextRestored = (): void => {
      glRef.current = null
      drawGpuFrame()
    }
    let lastWidth = element.clientWidth
    let lastHeight = element.clientHeight
    const resizeObserver = typeof ResizeObserver === 'function'
      ? new ResizeObserver(() => {
        if (element.clientWidth === lastWidth && element.clientHeight === lastHeight) return
        lastWidth = element.clientWidth
        lastHeight = element.clientHeight
        drawGpuFrame()
      })
      : null
    element.addEventListener('webglcontextlost', onContextLost)
    element.addEventListener('webglcontextrestored', onContextRestored)
    resizeObserver?.observe(element)
    return () => {
      element.removeEventListener('webglcontextlost', onContextLost)
      element.removeEventListener('webglcontextrestored', onContextRestored)
      resizeObserver?.disconnect()
      glRef.current?.renderer?.dispose()
      glRef.current = null
    }
  }, [gpuShader])

  useEffect(() => {
    if (!gpuShader) return
    const outVideo = rangeDirection ? null : outgoingVideoRef?.current
    const inVideo = incomingVideoRef?.current
    outVideo?.addEventListener('seeked', drawGpuFrame)
    outVideo?.addEventListener('loadeddata', drawGpuFrame)
    inVideo?.addEventListener('seeked', drawGpuFrame)
    inVideo?.addEventListener('loadeddata', drawGpuFrame)
    return () => {
      outVideo?.removeEventListener('seeked', drawGpuFrame)
      outVideo?.removeEventListener('loadeddata', drawGpuFrame)
      inVideo?.removeEventListener('seeked', drawGpuFrame)
      inVideo?.removeEventListener('loadeddata', drawGpuFrame)
    }
  }, [gpuShader, rangeDirection, outgoingVideoRef, incomingVideoRef])

  useEffect(() => {
    if (!active || !effect) return
    const element = canvasRef.current
    if (!element) return
    const aspect = canvas.height > 0 ? canvas.width / canvas.height : 16 / 9
    if (isRichCatTransition(effect)) {
      const context = element.getContext('2d')
      if (!context) return
      if (imageRef.current?.width !== width || imageRef.current.height !== height) {
        imageRef.current = context.createImageData(width, height)
      }
      const image = imageRef.current
      const data = image.data
      let offset = 0
      for (let y = 0; y < height; y += 1) {
        const v = (y + 0.5) / height
        for (let x = 0; x < width; x += 1) {
          const u = (x + 0.5) / width
          const sample = evaluateRichCatPixel(effect, u, v, progress, aspect)
          data[offset] = sample.r
          data[offset + 1] = sample.g
          data[offset + 2] = sample.b
          data[offset + 3] = Math.min(255, Math.round(sample.a * 255))
          offset += 4
        }
      }
      context.putImageData(image, 0, 0)
      return
    }
    if (isGpuTransitionEffect(effect)) drawGpuFrame()
  }, [active, effect, progress, rangeDirection, width, height, canvas.width, canvas.height, fit, outgoingVideoRef, incomingVideoRef, shortPosition])

  // An Intro or Outro over a join applies to the joined picture once, as export does to the mixed frame: the layers (or a
  // shader join's opaque canvas) take its blur, its fade is one black veil above everything, and an Outro's own black
  // layer (Cat Pounce) sits above the join as well. Without a join the black layer stays under the range's overlay.
  const rangeOpacity = typeof preview?.range.opacity === 'number' ? preview.range.opacity : 1
  const above = preview ? { zIndex: 3 } : {}
  const veils = <>
    {rangeTransition?.blackVeilStyle && <div className="preview-range-black-veil" style={{ ...rangeTransition.blackVeilStyle, ...above }} />}
    {rangeOpacity < 1 && <div className="preview-range-black-veil" style={{ opacity: 1 - rangeOpacity, zIndex: 3 }} />}
  </>
  if (!active || !effect) return veils
  return (
    <>
      <canvas
        key={gpuShader ? 'gl' : '2d'}
        ref={canvasRef}
        width={width}
        height={height}
        data-transition-overlay={effect}
        className={`preview-transition-overlay${pixelated ? ' pixelated' : ''}`}
        style={gpuShader && preview?.range.filter ? { filter: preview.range.filter } : undefined}
      />
      {veils}
    </>
  )
}
