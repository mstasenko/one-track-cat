import type { AvatarOverlay, EditSession } from '@shared/types'
import { evaluateScreenRoam, scheduleScreenRoam, type DroneBox } from '../avatar/drone-event'
import { SOLO_DRONE_FRACTION } from '../avatar/fit'
import { createAvatarRenderer } from '../avatar/webgl'
import {
  avatarInputPaths,
  avatarRenderFps,
  avatarTimelineKey,
  compactCacheKey,
  droneRoamDiskCacheKey,
  markPersistedAvatarPath,
  type AvatarRenderProgress
} from './avatar-preview-cache'
import { persistAvatarRender, throwIfSignalAborted } from './avatar-disk-cache'

const SOLO_DRONE_CANVAS_SIZE = 160
const MAX_ROAM_LONG_EDGE = 960

export interface DroneRoamBox extends DroneBox {
  pixelWidth: number
  pixelHeight: number
}

export interface RenderedDroneRoam {
  path: string
  start: number
  duration: number
  x: number
  y: number
  width: number
  height: number
}

function evenDim(value: number): number {
  return Math.max(2, Math.round(value / 2) * 2)
}

function droneSpriteSize(overlayHeight: number, scale: number, canvasWidth: number, canvasHeight: number): [number, number] {
  const height = overlayHeight * SOLO_DRONE_FRACTION * scale
  const width = height * (canvasHeight / Math.max(1, canvasWidth))
  return [width, height]
}

export function computeDroneRoamBox(overlay: AvatarOverlay, session: EditSession): DroneRoamBox | null {
  const box: DroneBox = { x: overlay.x, y: overlay.y, width: overlay.width, height: overlay.height }
  const roam = scheduleScreenRoam(overlay.duration, overlay.avatar.droneSeed, overlay.avatar.pet, box)
  if (!roam) return null

  let minX = roam.homeX
  let maxX = roam.homeX
  let minY = roam.homeY
  let maxY = roam.homeY
  const steps = 120
  const [maxW, maxH] = droneSpriteSize(overlay.height, 1.15, session.canvas.width, session.canvas.height)
  for (let i = 1; i < steps; i += 1) {
    const t = roam.start + (roam.duration * i) / steps
    const sample = evaluateScreenRoam(t, overlay.duration, overlay.avatar.droneSeed, overlay.avatar.pet, box)
    if (!sample) continue
    if (sample.x < minX) minX = sample.x
    if (sample.x > maxX) maxX = sample.x
    if (sample.y < minY) minY = sample.y
    if (sample.y > maxY) maxY = sample.y
  }
  const x0 = Math.max(0, minX - maxW * 0.5)
  const y0 = Math.max(0, minY - maxH * 0.5)
  const x1 = Math.min(1, maxX + maxW * 0.5)
  const y1 = Math.min(1, maxY + maxH * 0.5)
  const width = Math.max(0.01, x1 - x0)
  const height = Math.max(0.01, y1 - y0)
  const rawW = Math.max(2, width * session.canvas.width)
  const rawH = Math.max(2, height * session.canvas.height)
  const fit = Math.min(1, MAX_ROAM_LONG_EDGE / Math.max(rawW, rawH))
  return {
    x: x0,
    y: y0,
    width,
    height,
    pixelWidth: evenDim(rawW * fit),
    pixelHeight: evenDim(rawH * fit)
  }
}

export async function renderDroneRoamToWebm(
  overlay: AvatarOverlay,
  session: EditSession,
  options: { onProgress?: (progress: AvatarRenderProgress) => void; signal?: AbortSignal; leaseId?: string } = {}
): Promise<RenderedDroneRoam | null> {
  const api = window.otc.avatar
  if (!api) return null
  const box: DroneBox = { x: overlay.x, y: overlay.y, width: overlay.width, height: overlay.height }
  const roam = scheduleScreenRoam(overlay.duration, overlay.avatar.droneSeed, overlay.avatar.pet, box)
  const bbox = computeDroneRoamBox(overlay, session)
  if (!roam || !bbox) return null
  const { signal } = options
  throwIfSignalAborted(signal)
  const placed = (path: string): RenderedDroneRoam =>
    ({ path, start: overlay.start + roam.start, duration: roam.duration, x: bbox.x, y: bbox.y, width: bbox.width, height: bbox.height })

  const fps = avatarRenderFps(session, overlay.duration)
  const timelineKey = avatarTimelineKey(session, overlay.start, overlay.duration, overlay.avatar.speechMode ?? 'ai')
  const roamKey = await compactCacheKey(
    droneRoamDiskCacheKey(timelineKey, overlay, bbox, session.canvas, fps, roam.start, roam.duration)
  )
  const cacheOpts = {
    inputPaths: avatarInputPaths(overlay, session),
    ...(options.leaseId ? { leaseId: options.leaseId } : {})
  }
  if (api.lookupCached) {
    const cached = await api.lookupCached(roamKey, cacheOpts).catch(() => null)
    throwIfSignalAborted(signal)
    if (cached) {
      markPersistedAvatarPath(cached)
      return placed(cached)
    }
  }

  const [defaults] = await Promise.all([api.defaults()])
  const [photoUrl, coatUrl] = await Promise.all([
    window.otc.getPathUrl(overlay.path),
    window.otc.getPathUrl(defaults.coatPath)
  ])
  throwIfSignalAborted(signal)

  const totalFrames = Math.max(1, Math.ceil(roam.duration * fps))
  const glCanvas = document.createElement('canvas')
  glCanvas.width = SOLO_DRONE_CANVAS_SIZE
  glCanvas.height = SOLO_DRONE_CANVAS_SIZE
  const outCanvas = document.createElement('canvas')
  outCanvas.width = bbox.pixelWidth
  outCanvas.height = bbox.pixelHeight
  const ctx = outCanvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('2D canvas is unavailable for drone roam export')

  const renderer = await createAvatarRenderer(glCanvas, { photoUrl, coatUrl, preserveDrawingBuffer: true })
  // One roam frame: the drone rendered alone on the GL canvas, scaled into the roam box at its position at that time.
  const drawFrame = (localTime: number): void => {
    ctx.clearRect(0, 0, bbox.pixelWidth, bbox.pixelHeight)
    const sample = evaluateScreenRoam(localTime, overlay.duration, overlay.avatar.droneSeed, overlay.avatar.pet, box)
    if (!sample) return
    renderer.draw({ soloDrone: true, pet: overlay.avatar.pet, lighting: overlay.avatar.lighting, time: localTime, droneBank: sample.bank }, 0.5)
    const [droneW, droneH] = droneSpriteSize(overlay.height, sample.scale, session.canvas.width, session.canvas.height)
    const drawW = (droneW / bbox.width) * bbox.pixelWidth
    const drawH = (droneH / bbox.height) * bbox.pixelHeight
    const cx = ((sample.x - bbox.x) / bbox.width) * bbox.pixelWidth
    const cy = ((sample.y - bbox.y) / bbox.height) * bbox.pixelHeight
    ctx.drawImage(glCanvas, cx - drawW * 0.5, cy - drawH * 0.5, drawW, drawH)
  }
  let encodeId: string | null = null
  let pendingWrite: Promise<void> | null = null
  try {
    encodeId = await api.encodeStart({ width: bbox.pixelWidth, height: bbox.pixelHeight, fps })
    for (let i = 0; i < totalFrames; i += 1) {
      throwIfSignalAborted(signal)
      drawFrame(roam.start + Math.min(roam.duration - 1e-4, (i + 0.5) / fps))
      const imageData = ctx.getImageData(0, 0, bbox.pixelWidth, bbox.pixelHeight)
      const frame = new Uint8Array(imageData.data.buffer, imageData.data.byteOffset, imageData.data.byteLength)
      if (pendingWrite) {
        await pendingWrite
        pendingWrite = null
      }
      throwIfSignalAborted(signal)
      pendingWrite = api.encodeFrame(encodeId, frame)
    }
    if (pendingWrite) {
      await pendingWrite
      pendingWrite = null
    }
    const output = await api.encodeFinish(encodeId)
    encodeId = null
    if (signal?.aborted) {
      await api.releaseRendered?.([output]).catch(() => undefined)
      throw new Error('Avatar rendering cancelled')
    }
    // The cache keeps its own copy when it can; a failed store keeps the encoder's file.
    const finalPath = await persistAvatarRender(api, roamKey, output, cacheOpts)
    if (signal?.aborted) {
      if (finalPath === output) await api.releaseRendered?.([output]).catch(() => undefined)
      throw new Error('Avatar rendering cancelled')
    }
    return placed(finalPath)
  } catch (error) {
    if (pendingWrite) await pendingWrite.catch(() => undefined)
    if (encodeId) await api.encodeCancel(encodeId).catch(() => undefined)
    throw error
  } finally {
    renderer.dispose()
    glCanvas.width = 0
    glCanvas.height = 0
    outCanvas.width = 0
    outCanvas.height = 0
  }
}
