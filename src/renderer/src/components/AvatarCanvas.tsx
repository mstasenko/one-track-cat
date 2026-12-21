import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { AvatarOverlay, EditSession } from '@shared/types'
import { createAvatarRenderer, type AvatarRenderer } from '../avatar/webgl'
import { applyAvatarSettings } from '../avatar/speech'
import {
  avatarRenderKey,
  avatarTimelineKey,
  getAppliedAvatarPreview,
  subscribeAvatarPreviews,
  type AppliedAvatarPreview
} from '../model/avatar-overlay'
import { useMediaUrl } from './useMediaUrl'
import { mediaSource, overlayNeedsResync } from './preview-media'
import { overlayAnimationStyle } from './overlay-animation'

interface AvatarCanvasProps {
  session: EditSession
  overlay: AvatarOverlay
  outputTime: number
  playing: boolean
}

const PREVIEW_CANVAS_SIZE = 512

function previewTargetTime(video: HTMLVideoElement, expected: number, fallbackDuration: number): number {
  const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : fallbackDuration
  return Math.min(expected, duration)
}

function AppliedAvatarVideo({
  applied,
  overlay,
  outputTime,
  playing
}: {
  applied: AppliedAvatarPreview
  overlay: AvatarOverlay
  outputTime: number
  playing: boolean
}): React.JSX.Element {
  const videoRef = useRef<HTMLVideoElement>(null)
  const expected = Math.max(0, Math.min(overlay.duration, outputTime - overlay.start))

  const sync = (video: HTMLVideoElement): void => {
    const target = previewTargetTime(video, expected, overlay.duration)
    const needsSeek = playing
      ? overlayNeedsResync(video.currentTime, target, 'visual')
      : Math.abs(video.currentTime - target) > 0.001
    if (needsSeek) video.currentTime = target
    if (playing) {
      if (video.paused) void video.play().catch(() => undefined)
    } else video.pause()
  }

  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    sync(video)
  })

  return (
    <video
      ref={videoRef}
      className="avatar-preview-canvas"
      src={mediaSource(applied.url)}
      aria-label={overlay.name}
      muted
      playsInline
      preload="auto"
      style={overlayAnimationStyle(overlay, outputTime)}
      onLoadedMetadata={(event) => sync(event.currentTarget)}
    />
  )
}

function StaticAvatarCanvas({
  overlay,
  outputTime
}: {
  overlay: AvatarOverlay
  outputTime: number
}): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const rendererRef = useRef<AvatarRenderer | null>(null)
  const loadedPhotoUrlRef = useRef<string | null>(null)
  const photoUrl = useMediaUrl(overlay.path)
  const [coatPath, setCoatPath] = useState<string | undefined>(undefined)
  const coatUrl = useMediaUrl(coatPath)
  const [renderEpoch, setRenderEpoch] = useState(0)
  const [contextGeneration, setContextGeneration] = useState(0)
  const [contextLost, setContextLost] = useState(false)

  useEffect(() => {
    let active = true
    void window.otc.avatar?.defaults().then((defaults) => {
      if (active) setCoatPath(defaults.coatPath)
    }).catch(() => undefined)
    return () => { active = false }
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const onLost = (event: Event): void => {
      event.preventDefault()
      setContextLost(true)
    }
    const onRestored = (): void => {
      setContextLost(false)
      setContextGeneration((g) => g + 1)
    }
    canvas.addEventListener('webglcontextlost', onLost)
    canvas.addEventListener('webglcontextrestored', onRestored)
    return () => {
      canvas.removeEventListener('webglcontextlost', onLost)
      canvas.removeEventListener('webglcontextrestored', onRestored)
    }
  }, [])

  const initialPhotoReady = Boolean(photoUrl)
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !coatUrl || !photoUrl || contextLost) return
    let active = true
    let created: AvatarRenderer | null = null
    const startPhoto = photoUrl
    void createAvatarRenderer(canvas, { photoUrl: startPhoto, coatUrl, preserveDrawingBuffer: false })
      .then((renderer) => {
        if (!active) {
          renderer.dispose()
          return
        }
        created = renderer
        rendererRef.current = renderer
        loadedPhotoUrlRef.current = startPhoto
        setRenderEpoch((n) => n + 1)
      })
      .catch(() => undefined)
    return () => {
      active = false
      rendererRef.current = null
      loadedPhotoUrlRef.current = null
      created?.dispose()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coatUrl, initialPhotoReady, contextLost, contextGeneration])

  useEffect(() => {
    const renderer = rendererRef.current
    if (!renderer || !photoUrl || loadedPhotoUrlRef.current === photoUrl) return
    let active = true
    void renderer.setPhoto(photoUrl).then((cat) => {
      if (!active || !cat) return
      loadedPhotoUrlRef.current = photoUrl
      setRenderEpoch((n) => n + 1)
    }).catch(() => undefined)
    return () => { active = false }
  }, [photoUrl, renderEpoch])

  // Draw static styled pose ONLY when portrait or appearance changes (never on playback ticks!).
  useEffect(() => {
    const renderer = rendererRef.current
    if (!renderer || contextLost || renderer.isContextLost()) return
    const pose = applyAvatarSettings({ yaw: 0, pitch: 0, roll: 0, open: 0 }, overlay.avatar, 0)
    renderer.draw(pose, true)
  }, [renderEpoch, contextLost, overlay.avatar])

  return (
    <canvas
      ref={canvasRef}
      className="avatar-preview-canvas"
      width={PREVIEW_CANVAS_SIZE}
      height={PREVIEW_CANVAS_SIZE}
      aria-label={overlay.name}
      style={overlayAnimationStyle(overlay, outputTime)}
    />
  )
}

export function AvatarCanvas({ session, overlay, outputTime, playing }: AvatarCanvasProps): React.JSX.Element {
  const speechMode = overlay.avatar.speechMode ?? 'ai'
  const timelineKey = avatarTimelineKey(session, overlay.start, overlay.duration, speechMode)
  const renderKey = avatarRenderKey(timelineKey, overlay)
  const applied = useSyncExternalStore(
    subscribeAvatarPreviews,
    () => getAppliedAvatarPreview(overlay.id, renderKey),
    () => null
  )
  if (applied) {
    return <AppliedAvatarVideo applied={applied} overlay={overlay} outputTime={outputTime} playing={playing} />
  }
  return <StaticAvatarCanvas overlay={overlay} outputTime={outputTime} />
}
