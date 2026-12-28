import type { AvatarSettings, AvatarThumbnailPreset } from '@shared/avatar-types'
import { sculpt } from './character'
import { react, type ReactionKind } from './direction'
import { Mesh } from './mesh'
import { neutralPose } from './profiles'
import type { AvatarPose } from './types'
import { createAvatarRenderer, type AvatarRenderer } from './webgl'

export const THUMBNAIL_SIZE = 1024
export const THUMBNAIL_MARGIN = 32

export interface RenderAvatarThumbnailOptions {
  photoUrl: string
  coatUrl: string
  settings: AvatarSettings
  preset: AvatarThumbnailPreset
  signal?: AbortSignal
}

type CuratedThumbnailPreset = 'shocked' | 'rage' | 'smug' | 'hyped' | 'sweaty' | 'cinema'
type ReactionThumbnailPreset = Exclude<AvatarThumbnailPreset, CuratedThumbnailPreset>

const PRESET_POSES: Record<CuratedThumbnailPreset, Partial<AvatarPose>> = {
  shocked: {
    yaw: -9, pitch: -7, roll: -7, open: 0.94, round: 0.87, bounce: 1.15, crane: -0.35,
    wow: 0.95, exclaim: 1, pupil: 0.55, brow: 0.52, earL: -0.8, earR: -0.72,
    gag: 'bang', gagU: 0.35, gagSize: 1, gagSide: -1, stretch: 0.065
  },
  rage: {
    yaw: 12, pitch: 7, roll: 5, open: 0.96, spread: 0.6, crane: 0.75,
    sass: 0.7, brow: -0.58, pupil: -0.24, earL: -0.9, earR: -0.9,
    gag: 'vein', gagU: 0.35, gagSize: 1, gagSide: -1, rageRim: 1, stretch: -0.045
  },
  smug: {
    yaw: -18, pitch: -5, roll: 10, open: 0.08, spread: 0.65,
    sass: 0.83, blinkL: 0.18, blinkR: 0.54, gazeX: 0.3, brow: 0.28, earL: 0.55, earR: -0.24,
    gag: 'stars', gagU: 0.35, gagSize: 0.65, gagSide: -1
  },
  hyped: {
    yaw: -12, pitch: -6, roll: 8, open: 0.8, spread: 0.92, bounce: 1.35, crane: 0.47,
    hype: 0.95, pupil: 0.24, brow: 0.32, earL: 0.51, earR: 0.51,
    gag: 'stars', gagU: 0.35, gagSize: 1, gagSide: -1, hypeRim: 1, stretch: 0.055
  },
  sweaty: {
    yaw: 14, pitch: 6, roll: -6, open: 0.26, round: 0.28, crane: 1.12,
    sass: 0.57, brow: -0.28, pupil: 0.18, blinkL: 0.15, blinkR: 0.13, earL: -0.47, earR: -0.57,
    gag: 'drop', gagU: 0.35, gagSize: 1.12, gagSide: -1
  },
  cinema: {
    yaw: 0, pitch: -6, roll: 0, open: 0.14, spread: 0.36, pawL: 1.15, pawR: 1.15, pawWave: 0,
    hype: 0.45, wow: 0.38, pupil: 0.35, brow: 0.34, earL: 0.46, earR: 0.46,
    gag: 'cinemaStars', gagU: 0.35, gagSize: 0.92, gagSide: -1, hypeRim: 0.9
  }
}

function isCuratedPreset(preset: AvatarThumbnailPreset): preset is CuratedThumbnailPreset {
  return Object.hasOwn(PRESET_POSES, preset)
}

export function thumbnailPose(settings: AvatarSettings, preset: AvatarThumbnailPreset): Partial<AvatarPose> {
  const base: AvatarPose = {
    ...neutralPose,
    hat: settings.hat,
    glasses: settings.glasses,
    neckwear: settings.neckwear,
    pet: settings.pet,
    desk: settings.desk,
    lighting: settings.lighting,
    fluffScale: settings.fluffiness,
    time: 2.5,
    expressionStrength: 1,
    headMotion: 1,
    thumbnailFrame: true,
    disableBackdrop: true,
    shakeX: 0,
    shakeY: 0,
    stageZoom: 0,
    stageFade: 0
  }
  if (isCuratedPreset(preset)) return { ...base, ...PRESET_POSES[preset] }
  // Sample reaction at peak hold (d = 0.48 s, u = 0.375 hits peak sixSeven paws, vibing tilt, and full 3-part gags).
  const kind: ReactionKind = preset satisfies ReactionThumbnailPreset
  const time = 2.48
  const cue = { kind, time: 2.0, peak: 2.34, end: 3.28, side: 1, source: 'thumbnail', featured: true, strength: 1 }
  return { ...react({ ...base, time }, time, cue), time, gagSide: -1, shakeX: 0, shakeY: 0, stageZoom: 0, stageFade: 0 }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error('Thumbnail rendering cancelled')
}

async function blobToBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') return new Uint8Array(await blob.arrayBuffer())
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) resolve(new Uint8Array(reader.result))
      else reject(new Error('Failed to read avatar thumbnail PNG bytes'))
    }
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read avatar thumbnail PNG bytes'))
    reader.readAsArrayBuffer(blob)
  })
}

function canvasToPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob && blob.size > 0) resolve(blob)
      else reject(new Error('Failed to encode 1024x1024 avatar thumbnail PNG'))
    }, 'image/png')
  }).then(blobToBytes)
}

export async function renderAvatarThumbnailPng(options: RenderAvatarThumbnailOptions): Promise<Uint8Array> {
  throwIfAborted(options.signal)
  const canvas = document.createElement('canvas')
  canvas.width = THUMBNAIL_SIZE
  canvas.height = THUMBNAIL_SIZE
  let renderer: AvatarRenderer | null = null
  try {
    renderer = await createAvatarRenderer(canvas, {
      photoUrl: options.photoUrl,
      coatUrl: options.coatUrl,
      preserveDrawingBuffer: true,
      loseContextOnDispose: true
    })
    throwIfAborted(options.signal)
    if (!renderer.cat || renderer.isContextLost()) {
      throw new Error('WebGL2 context unavailable for avatar thumbnail render')
    }
    const pose = thumbnailPose(options.settings, options.preset)
    const mesh = new Mesh()
    mesh.detail = 1
    sculpt(mesh, renderer.cat, pose)
    if (mesh.n * 16 > mesh.vertices.length || mesh.count > mesh.indices.length) {
      mesh.detail = 0.75
      sculpt(mesh, renderer.cat, pose)
    }
    if (mesh.n * 16 > mesh.vertices.length || mesh.count > mesh.indices.length) {
      throw new Error('Avatar thumbnail mesh exceeded capacity')
    }
    renderer.drawPrepared(mesh, pose)
    throwIfAborted(options.signal)
    const png = await canvasToPngBytes(canvas)
    throwIfAborted(options.signal)
    return png
  } finally {
    renderer?.dispose()
    canvas.width = 0
    canvas.height = 0
  }
}
