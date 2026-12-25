import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { AvatarOverlay, ProjectCanvas } from '@shared/types'
import { evaluateScreenRoam, roamsScreen, type ScreenRoamSample } from '../avatar/drone-event'
import { SOLO_DRONE_FRACTION } from '../avatar/fit'
import { createAvatarRenderer, type AvatarRenderer } from '../avatar/webgl'
import { avatarItemPreview, subscribeAvatarItemPreview } from '../model/avatar-item-preview'
import { useMediaUrl } from './useMediaUrl'

const SOLO_DRONE_CANVAS_SIZE = 160

function ActiveSoloDrone({
  overlay,
  canvas,
  localTime,
  sample,
  pet
}: {
  overlay: AvatarOverlay
  canvas: ProjectCanvas
  localTime: number
  sample: ScreenRoamSample
  pet: AvatarOverlay['avatar']['pet'] | null
}): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const rendererRef = useRef<AvatarRenderer | null>(null)
  const photoUrl = useMediaUrl(overlay.path)
  const [coatPath, setCoatPath] = useState<string | undefined>(undefined)
  const coatUrl = useMediaUrl(coatPath)
  const [renderEpoch, setRenderEpoch] = useState(0)

  useEffect(() => {
    let active = true
    void window.otc.avatar?.defaults().then((defaults) => {
      if (active) setCoatPath(defaults.coatPath)
    }).catch(() => undefined)
    return () => { active = false }
  }, [])

  useEffect(() => {
    const el = canvasRef.current
    if (!el || !coatUrl || !photoUrl) return
    let active = true
    let created: AvatarRenderer | null = null
    void createAvatarRenderer(el, { photoUrl, coatUrl, preserveDrawingBuffer: false })
      .then((renderer) => {
        if (!active) { renderer.dispose(); return }
        created = renderer
        rendererRef.current = renderer
        setRenderEpoch((n) => n + 1)
      })
      .catch(() => undefined)
    return () => {
      active = false
      rendererRef.current = null
      created?.dispose()
    }
  }, [coatUrl, photoUrl])

  useEffect(() => {
    const renderer = rendererRef.current
    if (!renderer || renderer.isContextLost() || !pet) return
    renderer.draw({
      soloDrone: true,
      pet,
      lighting: overlay.avatar.lighting,
      time: localTime,
      droneBank: sample.bank
    }, 0.5)
  }, [renderEpoch, pet, overlay.avatar.lighting, localTime, sample.bank])

  const droneHeight = overlay.height * SOLO_DRONE_FRACTION * sample.scale
  const droneWidth = droneHeight * (canvas.height / Math.max(1, canvas.width))
  return (
    <canvas
      ref={canvasRef}
      className="solo-drone-overlay"
      width={SOLO_DRONE_CANVAS_SIZE}
      height={SOLO_DRONE_CANVAS_SIZE}
      aria-hidden="true"
      style={{
        position: 'absolute',
        left: `${sample.x * 100}%`,
        top: `${sample.y * 100}%`,
        width: `${droneWidth * 100}%`,
        height: `${droneHeight * 100}%`,
        transform: 'translate(-50%, -50%)',
        visibility: pet ? undefined : 'hidden',
        opacity: overlay.opacity,
        zIndex: 11 + overlay.zIndex,
        pointerEvents: 'none'
      }}
    />
  )
}

export function SoloDroneOverlay({
  overlay,
  canvas,
  outputTime
}: {
  overlay: AvatarOverlay
  canvas: ProjectCanvas
  outputTime: number
}): React.JSX.Element | null {
  const preview = useSyncExternalStore(subscribeAvatarItemPreview, () => avatarItemPreview(overlay.id), () => null)
  const localTime = Math.max(0, Math.min(overlay.duration, outputTime - overlay.start))
  const box = { x: overlay.x, y: overlay.y, width: overlay.width, height: overlay.height }
  const sample = evaluateScreenRoam(localTime, overlay.duration, overlay.avatar.droneSeed, overlay.avatar.pet, box)
  if (!sample) return null
  // The live cat draws a pet the item picker points at as detached during the roam (AvatarCanvas), so this overlay
  // roams that one; a pointed-at pet that does not roam (none, or a grounded one) hides it. The roam window and the
  // mounted canvas follow the chosen pet only: pointing at items never creates or disposes a WebGL context.
  const pet = preview?.pet ?? overlay.avatar.pet
  return <ActiveSoloDrone overlay={overlay} canvas={canvas} localTime={localTime} sample={sample} pet={roamsScreen(pet) ? pet : null} />
}
