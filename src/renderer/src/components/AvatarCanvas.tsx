import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { avatarCanvasExpansion, avatarExpandedSize } from '@shared/avatar-types'
import type { AvatarOverlay, EditSession } from '@shared/types'
import { createAvatarRenderer, type AvatarRenderer } from '../avatar/webgl'
import { evaluateScreenRoam, roamsScreen } from '../avatar/drone-event'
import {
  avatarFullPreviewKey,
  getAppliedAvatarPreview,
  hydrateCachedAvatarPreview,
  noteLatestOverlayKey,
  subscribeAvatarPreviews,
  type AppliedAvatarPreview
} from '../model/avatar-overlay'
import { avatarItemPreview, subscribeAvatarItemPreview } from '../model/avatar-item-preview'
import { useAvatarCoatUrl, useMediaUrl } from './useMediaUrl'
import { mediaSource, overlayNeedsResync } from './preview-media'
import { overlayAnimationStyle } from './overlay-animation'
import { useAvatarStageDraw } from './useAvatarStageDraw'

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

function avatarElementStyle(overlay: AvatarOverlay, outputTime: number, bypassAnimation = false): React.CSSProperties {
  const base = bypassAnimation ? {} : overlayAnimationStyle(overlay, outputTime)
  const { xPad, topPad } = avatarCanvasExpansion(overlay.avatar.neckwear)
  if (xPad === 0 && topPad === 0) return base
  return {
    ...base,
    position: 'absolute',
    left: `${-xPad * 100}%`,
    top: `${-topPad * 100}%`,
    width: `${(1 + 2 * xPad) * 100}%`,
    height: `${(1 + topPad) * 100}%`,
    pointerEvents: 'none'
  }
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
      key={applied.url}
      ref={videoRef}
      className="avatar-preview-canvas"
      src={mediaSource(applied.url)}
      aria-label={overlay.name}
      muted
      playsInline
      preload="auto"
      style={avatarElementStyle(overlay, outputTime)}
      onLoadedMetadata={(event) => sync(event.currentTarget)}
    />
  )
}

function StaticAvatarCanvas({
  overlay,
  chosenPet,
  outputTime,
  playing,
  turning
}: {
  overlay: AvatarOverlay
  chosenPet: AvatarOverlay['avatar']['pet']
  outputTime: number
  playing: boolean
  /** The wardrobe points at an item: the cat turns and talks, wherever the playhead is (PreviewOverlays keeps it shown). */
  turning: boolean
}): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const rendererRef = useRef<AvatarRenderer | null>(null)
  const loadedPhotoUrlRef = useRef<string | null>(null)
  const photoUrl = useMediaUrl(overlay.path)
  const coatUrl = useAvatarCoatUrl()
  const [renderEpoch, setRenderEpoch] = useState(0)
  const [contextGeneration, setContextGeneration] = useState(0)
  const [contextLost, setContextLost] = useState(false)
  const { width, height } = avatarExpandedSize(overlay.avatar.neckwear, PREVIEW_CANVAS_SIZE)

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

  // SoloDroneOverlay draws the roaming pet; the cat must not keep a second one at home meanwhile. It roams only while
  // the chosen pet roams (and then shows a pointed-at roaming pet), so the roam follows the chosen pet.
  const localTime = Math.max(0, Math.min(overlay.duration, outputTime - overlay.start))
  const droneDetached = roamsScreen(overlay.avatar.pet) && evaluateScreenRoam(localTime, overlay.duration,
    overlay.avatar.droneSeed, chosenPet, { x: overlay.x, y: overlay.y, width: overlay.width, height: overlay.height }) !== null

  // A still picture when the portrait, the look or the roam state changes; a turning cat while the wardrobe points.
  useAvatarStageDraw(rendererRef, renderEpoch, overlay.avatar, droneDetached, turning, { width, height })

  // Entrance and exit animations would fade the cat out while the wardrobe shows it outside its span.
  return (
    <canvas
      ref={canvasRef}
      className="avatar-preview-canvas"
      width={width}
      height={height}
      aria-label={overlay.name}
      style={avatarElementStyle(overlay, outputTime, !playing || turning)}
    />
  )
}

export function AvatarCanvas({ session, overlay, outputTime, playing }: AvatarCanvasProps): React.JSX.Element {
  const renderKey = avatarFullPreviewKey(session, overlay)
  const applied = useSyncExternalStore(
    subscribeAvatarPreviews,
    () => getAppliedAvatarPreview(overlay.id, renderKey),
    () => null
  )
  const itemPreview = useSyncExternalStore(subscribeAvatarItemPreview, () => avatarItemPreview(overlay.id), () => null)
  // Memoized: the static canvas redraws whenever the avatar settings object changes, and playback re-renders every frame.
  const shown = useMemo(
    () => itemPreview ? { ...overlay, avatar: { ...overlay.avatar, ...itemPreview } } : overlay,
    [overlay, itemPreview]
  )
  // Cache keys come from the real overlay only: an item the picker points at is never applied or cached.
  useEffect(() => {
    noteLatestOverlayKey(overlay.id, renderKey)
    if (!applied) void hydrateCachedAvatarPreview(overlay, session)
  }, [applied, overlay, session, renderKey])
  // The applied video shows the chosen wardrobe; a pointed-at item is drawn live instead, on a turning cat.
  if (applied && !itemPreview) {
    return <AppliedAvatarVideo applied={applied} overlay={overlay} outputTime={outputTime} playing={playing} />
  }
  return <StaticAvatarCanvas overlay={shown} chosenPet={overlay.avatar.pet} outputTime={outputTime} playing={playing} turning={itemPreview !== null} />
}
