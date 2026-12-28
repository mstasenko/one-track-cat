import type { AvatarItemId } from '@shared/avatar-items'
import type { Mesh } from './mesh'
import type { AvatarDesk, AvatarGlasses, AvatarHat, AvatarLighting, AvatarNeckwear, AvatarPet } from '@shared/types'

export type Vec2 = [number, number]
export type Vec3 = [number, number, number]
export type Vec4 = [number, number, number, number]
export type Transform3 = (point: Vec3) => Vec3
export type BodyTransform = (point: Vec3, mount?: number, hover?: boolean) => Vec3
export type AvatarGag =
  | 0 | 'drop' | 'bang' | 'question' | 'vein' | 'stars'
  | 'smugSparkle' | 'doubleDrop' | 'tears' | 'dots' | 'hearts' | 'orbitStars' | 'zzz'
  | 'sixSeven' | 'cinemaStars' | 'flames' | 'skull' | 'quotes' | 'thought' | 'cloud' | 'shockRing' | 'musicNote'
/**
 * A point dz units out of the face skin at head-space (x, y). `socket` is the distance from the eye opening as the face
 * skin uses it: under 22 the skin rises onto the eyeball; the default (100) is the skull without the eye bulge.
 */
export type SurfaceFn = (x: number, y: number, dz?: number, socket?: number) => Vec3

/** What an item's drawing function gets. `glass` is set in the transparent pass, which runs after the fur. */
export interface ItemContext {
  m: Mesh
  q: AvatarPose
  head: Transform3
  body: BodyTransform
  surface: SurfaceFn
  glass: boolean
  /**
   * Casts the item's light on the cat, its other items and the desk, through the lamps' own shading (illumination.ts).
   * - xf, p: the light's centre, p in the item's frame xf (e.g. the `at` of pets/kit.ts hover), so it moves with it.
   * - radius: the item's own body in that frame. Nothing inside it is lit, so the item never lights itself; beyond it
   *   the light peaks near 1.4 radius at about 0.46 power and falls off with the inverse square, so a bigger body
   *   reaches further.
   * - color: rgb, or the item's glow material itself so the light keeps the glow's colour and rhythm.
   * - power: 1 by default; animate it with the glow (a pulse, a flicker). 0 casts nothing.
   * One light per worn slot (hat, glasses, neckwear, pet): call it once per frame, in the opaque pass (glass false).
   * Glow and LED parts are not lit by it; a detached pet's light fades out with its roam.
   */
  light: (xf: Transform3, p: Vec3, radius: number, color: Vec3 | Vec4, power?: number) => void
}

/** The drawing function of one catalogue id. Only `glass` items are called again in the transparent pass. */
export interface ItemDraw {
  readonly draw: (c: ItemContext) => void
  readonly glass?: boolean
}

export type ItemDrawers = Partial<Record<AvatarItemId, ItemDraw>>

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
  pet: AvatarPet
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
  /** Share of a detached companion's light still on the cat (drone-event.ts: it fades as a roam leaves and returns). */
  droneLight?: number
  /** Seconds into a search drone's rare catch (drone-event.ts), set only while one runs: it locks on and flashes red. */
  droneCatch?: number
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
  /** Motion channels of a worn hat (fit.ts hatFrame): degrees about the band, and lift 0..1. */
  hatTilt?: number
  hatBob?: number
  /** Neckwear swing in degrees (fit.ts knotFrame and hangingP: ties, bows, scarves, bibs, ruffs). */
  clothSway?: number
  /** Wing beat of worn wings (celestial.ts wingFrame): + raises and spreads the tips (1 = about 60 units), - droops. */
  wingFlap?: number
  /** Paw gestures at a desk (desk.ts paws): lift of the viewer-left and right paw 0..1.2, and a side-to-side wave. */
  pawL?: number
  pawR?: number
  pawWave?: number
  /** Glint sweep across worn lenses (lenses.ts): 0 off, the streak crosses as the value rises and returns as it falls. */
  glint?: number
  turn?: number
  fluffScale?: number
  detail?: boolean
  gag?: AvatarGag
  gagU?: number
  gagSize?: number
  gagSide?: number
  stretch?: number
  shakeX?: number
  shakeY?: number
  stageZoom?: number
  stageFade?: number
  rageRim?: number
  hypeRim?: number
  thumbnailFrame?: boolean
  disableBackdrop?: boolean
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
