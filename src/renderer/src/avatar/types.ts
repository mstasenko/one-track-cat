import type { AvatarDesk, AvatarGlasses, AvatarHat, AvatarLighting, AvatarMotionFrame, AvatarNeckwear } from '@shared/types'

export type Vec2 = [number, number]
export type Vec3 = [number, number, number]
export type Vec4 = [number, number, number, number]
export type Transform3 = (point: Vec3) => Vec3
export type BodyTransform = (point: Vec3, mount?: number, hover?: boolean) => Vec3
export type SurfaceFn = (x: number, y: number, dz?: number) => Vec3

export interface CatChest {
  coverage: number
  offset: Vec2
  color: string
}

export interface CatShape {
  aspect: number
  earHeight: number
  earSpread: number
  muzzleWidth: number
  // Fullness and taper are independent 0..1 weights. Higher taper narrows the jaw.
  cheekFullness?: number
  taper?: number
  earWidth?: number
  fold?: number
  eyeOpenness?: number
}

export interface CatCoat {
  coatType: 'hairless' | 'sleek' | 'plush' | 'longhair'
  plushness: number
  shagginess: number
  sheen: number
  bare: number
}

export interface CatPhotoSource {
  data: Uint8ClampedArray | Uint8Array
  w: number
  h: number
  x: number
  y: number
  d: number
  side: number
}

export interface CatProfile {
  found: boolean
  eyes: [{ x: number; y: number }, { x: number; y: number }]
  markings: number[][][]
  side: number
  fluff: number
  lengthScale: number
  density: number
  earTips: [Vec2, Vec2]
  eyeSpan: number
  // Outline width in sampled pixels, including the visible ruff.
  faceWidth: number
  fur: string
  cheek: string
  innerEar: string
  nose: string
  iris: string
  measuredIris: string
  chest: CatChest
  shape: CatShape
  coat?: CatCoat
  source?: CatPhotoSource
}

export interface AvatarPose {
  desk: AvatarDesk
  lighting: AvatarLighting
  hat: AvatarHat
  glasses: AvatarGlasses
  neckwear: AvatarNeckwear
  time: number
  mouseX: number
  mouseY: number
  bank: number
  click: number
  key: number
  nextKey: number
  reach: number
  press: number
  lift: number
  crane: number
  droneX: number
  droneY: number
  droneZ: number
  droneOffset?: Vec3
  droneBank?: Vec3
  droneDetached?: boolean
  soloDrone?: boolean
  exclaim: number
  pupil: number
  open: number
  spread: number
  round: number
  blink: number
  blinkL: number
  blinkR: number
  hype: number
  wow: number
  sass: number
  brow: number
  earL: number
  earR: number
  gazeX: number
  gazeY: number
  yaw: number
  pitch: number
  roll: number
  breath: number
  bounce: number
  follow: number
  coverMouth?: number
  shy?: number
  yawn?: number
  curious?: number
  action?: number
  cut?: boolean
  expressionStrength?: number
  headMotion?: number
  ripple?: number
  turn?: number
  fluffScale?: number
  detail?: boolean
}

export interface AvatarMotionTrack {
  fps: number
  frames: Pick<AvatarMotionFrame, 'dx' | 'dy' | 'action' | 'localX' | 'localY'>[]
}

export interface GameControlPose {
  mouseX: number
  mouseY: number
  bank: number
  click: number
  action: number
  focus: number
  cut?: boolean
  key: number
  nextKey: number
  reach: number
  press: number
  lift: number
}
