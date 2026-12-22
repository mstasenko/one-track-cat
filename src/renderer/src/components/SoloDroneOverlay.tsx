import { useEffect, useRef, useState } from 'react'
import type { AvatarOverlay, ProjectCanvas } from '@shared/types'
import { evaluateScreenRoam, isDroneCompanion, type ScreenRoamSample } from '../avatar/drone-event'
import { createAvatarRenderer, type AvatarRenderer } from '../avatar/webgl'
import { useMediaUrl } from './useMediaUrl'

const SOLO_DRONE_CANVAS_SIZE = 160

function ActiveSoloDrone({
  overlay,
  canvas,
  localTime,
  sample
}: {
  overlay: AvatarOverlay
  canvas: ProjectCanvas
  localTime: number
  sample: ScreenRoamSample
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
    if (!renderer || renderer.isContextLost()) return
    renderer.draw({
      soloDrone: true,
      hat: overlay.avatar.hat,
      lighting: overlay.avatar.lighting,
      time: localTime,
      droneBank: sample.bank
    }, 0.5)
  }, [renderEpoch, overlay.avatar.hat, overlay.avatar.lighting, localTime, sample.bank])

  const droneHeight = overlay.height * 0.34 * sample.scale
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
  if (!isDroneCompanion(overlay.avatar.hat)) return null
  const localTime = Math.max(0, Math.min(overlay.duration, outputTime - overlay.start))
  const box = { x: overlay.x, y: overlay.y, width: overlay.width, height: overlay.height }
  const sample = evaluateScreenRoam(localTime, overlay.duration, overlay.avatar.droneSeed, overlay.avatar.hat, box)
  if (!sample) return null
  return <ActiveSoloDrone overlay={overlay} canvas={canvas} localTime={localTime} sample={sample} />
}
