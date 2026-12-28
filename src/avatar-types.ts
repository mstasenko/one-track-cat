import { avatarItem, avatarSlotIds, avatarSlotOptions, type AvatarSlotItem } from './avatar-items'
import { pickRandom } from './random-pick'
import type { MediaAnimationPreset, ProjectCanvas, ExportSource, SourceSegment, VisualOverlayBase } from './types'

export const avatarHats = avatarSlotIds('hat')
export const avatarGlasses = avatarSlotIds('glasses')
export const avatarNeckwear = avatarSlotIds('neckwear')
export const avatarPets = avatarSlotIds('pet')

export const avatarDesks = ['gaming', 'compact', 'slim', 'retro', 'split', 'trackball', 'neon', 'none'] as const
export const avatarLightings = ['studio', 'christmas', 'cyberpunk', 'wizard', 'alley-lights', 'angel-glow', 'demon-glow'] as const
export const avatarSpeechModes = ['standard', 'ai'] as const
export const avatarPresences = ['steady', 'dynamic', 'auto-duck'] as const
export const avatarThumbnailPresets = [
  'shocked', 'rage', 'smug', 'hyped', 'sweaty', 'cinema',
  'sixSeven', 'sus', 'cook', 'aura', 'skull',
  'sarcasm', 'mindblown', 'thinking', 'salty', 'nervous', 'disgust', 'vibing',
  'panic', 'cry', 'deadpan', 'love', 'scheme', 'dizzy', 'sleepy',
  'laugh', 'question', 'defeat', 'sneak'
] as const

export type AvatarHat = AvatarSlotItem<'hat'>
export type AvatarGlasses = AvatarSlotItem<'glasses'>
export type AvatarNeckwear = AvatarSlotItem<'neckwear'>
export type AvatarPet = AvatarSlotItem<'pet'>
export type AvatarDesk = typeof avatarDesks[number]
export type AvatarLighting = typeof avatarLightings[number]
export type AvatarSpeechMode = typeof avatarSpeechModes[number]
export type AvatarPresence = typeof avatarPresences[number]
export type AvatarThumbnailPreset = typeof avatarThumbnailPresets[number]

export interface AvatarCanvasExpansion {
  xPad: number
  topPad: number
}

const noCanvasExpansion: AvatarCanvasExpansion = { xPad: 0, topPad: 0 }

export function avatarCanvasExpansion(neckwear: AvatarNeckwear): AvatarCanvasExpansion {
  return avatarItem(neckwear)?.expand ?? noCanvasExpansion
}

function clampEvenSize(value: number): number {
  return Math.min(1024, Math.max(64, Math.round(value / 2) * 2))
}

export function avatarExpandedSize(neckwear: AvatarNeckwear, baseHeight = 512): { width: number; height: number } {
  const { xPad, topPad } = avatarCanvasExpansion(neckwear)
  const height = clampEvenSize(baseHeight)
  if (xPad === 0 && topPad === 0) return { width: height, height }
  const width = clampEvenSize((height * (1 + 2 * xPad)) / (1 + topPad))
  return { width, height }
}

export function avatarExpandedBox(
  box: { x: number; y: number; width: number; height: number },
  neckwear: AvatarNeckwear
): { x: number; y: number; width: number; height: number } {
  const { xPad, topPad } = avatarCanvasExpansion(neckwear)
  if (xPad === 0 && topPad === 0) {
    return { x: box.x, y: box.y, width: box.width, height: box.height }
  }
  return {
    x: box.x - box.width * xPad,
    y: box.y - box.height * topPad,
    width: box.width * (1 + 2 * xPad),
    height: box.height * (1 + topPad)
  }
}

export interface AvatarOption<T extends string> {
  value: T
  label: string
}

export const avatarHatOptions: readonly AvatarOption<AvatarHat>[] = avatarSlotOptions('hat')
export const avatarGlassesOptions: readonly AvatarOption<AvatarGlasses>[] = avatarSlotOptions('glasses')
export const avatarNeckwearOptions: readonly AvatarOption<AvatarNeckwear>[] = avatarSlotOptions('neckwear')
export const avatarPetOptions: readonly AvatarOption<AvatarPet>[] = avatarSlotOptions('pet')

export const avatarDeskOptions: readonly AvatarOption<AvatarDesk>[] = [
  { value: 'gaming', label: 'Gaming Desk (Keyboard & Mouse)' },
  { value: 'compact', label: 'Compact 60% Board & Small Mouse' },
  { value: 'slim', label: 'Low-Profile Board & Flat Mouse' },
  { value: 'retro', label: 'Retro Round Keys & Corded Mouse' },
  { value: 'split', label: 'Split Ergonomic Board & Vertical Mouse' },
  { value: 'trackball', label: 'Office Board & Trackball' },
  { value: 'neon', label: 'Glow Board & Puck Mouse' },
  { value: 'none', label: 'No Desk' }
]

export const avatarLightingOptions: readonly AvatarOption<AvatarLighting>[] = [
  { value: 'studio', label: 'Studio (Clean)' },
  { value: 'christmas', label: 'Christmas Lights' },
  { value: 'cyberpunk', label: 'Cyberpunk Neon' },
  { value: 'wizard', label: 'Wizard Candlelight' },
  { value: 'alley-lights', label: 'Alley Lights' },
  { value: 'angel-glow', label: 'Heavenly Glow' },
  { value: 'demon-glow', label: 'Hellfire Glow' }
]

export const avatarSpeechModeOptions: readonly AvatarOption<AvatarSpeechMode>[] = [
  { value: 'ai', label: 'Precise' },
  { value: 'standard', label: 'Basic' }
]

export const avatarPresenceOptions: readonly AvatarOption<AvatarPresence>[] = [
  { value: 'steady', label: 'Steady' },
  { value: 'dynamic', label: 'Dynamic Pop-In' },
  { value: 'auto-duck', label: 'Auto-Duck in Silence' }
]

export const avatarThumbnailPresetOptions: readonly AvatarOption<AvatarThumbnailPreset>[] = [
  { value: 'shocked', label: 'Shocked' },
  { value: 'rage', label: 'Rage' },
  { value: 'smug', label: 'Smug' },
  { value: 'hyped', label: 'Hyped' },
  { value: 'sweaty', label: 'Sweaty' },
  { value: 'cinema', label: 'Absolute Cinema' },
  { value: 'sixSeven', label: '6-7' },
  { value: 'sus', label: 'Sus (Side-Eye)' },
  { value: 'cook', label: 'Let Him Cook' },
  { value: 'aura', label: '+1000 Aura' },
  { value: 'skull', label: 'Ain’t No Way 💀' },
  { value: 'sarcasm', label: 'Sarcasm' },
  { value: 'mindblown', label: 'Mind Blown' },
  { value: 'thinking', label: 'Thinking' },
  { value: 'salty', label: 'Salty' },
  { value: 'nervous', label: 'Nervous' },
  { value: 'disgust', label: 'Disgust' },
  { value: 'vibing', label: 'Vibing' },
  { value: 'panic', label: 'Panic' },
  { value: 'cry', label: 'Cry' },
  { value: 'deadpan', label: 'Deadpan' },
  { value: 'love', label: 'Love' },
  { value: 'scheme', label: 'Scheme' },
  { value: 'dizzy', label: 'Dizzy' },
  { value: 'sleepy', label: 'Sleepy' },
  { value: 'laugh', label: 'Laugh' },
  { value: 'question', label: 'Confused (?)' },
  { value: 'defeat', label: 'Defeat' },
  { value: 'sneak', label: 'Sneaky' }
]

export interface AvatarSettings {
  hat: AvatarHat
  glasses: AvatarGlasses
  neckwear: AvatarNeckwear
  pet: AvatarPet
  desk: AvatarDesk
  lighting: AvatarLighting
  expressionStrength: number
  headMotion: number
  pawReactivity: number
  fluffiness: number
  /** Use optional local OpenVINO speech models (Silero VAD + Wav2Vec2 + SUPERB SER). */
  speechMode?: AvatarSpeechMode
  /** Automatic framing dynamics: steady, reaction pop-ins, or pop-ins plus silence ducking. */
  presence?: AvatarPresence
  /** Internal uint32 seed keeping the automatic once-per-video drone flight synced between preview and export. */
  droneSeed?: number
}

export function randomDroneSeed(random?: () => number): number {
  if (!random && typeof globalThis.crypto.getRandomValues === 'function') {
    const values = new Uint32Array(1)
    globalThis.crypto.getRandomValues(values)
    return values[0] ?? 0
  }
  const sample = (random ?? Math.random)()
  return Math.floor(Math.max(0, Math.min(0.999999999, sample)) * 0x100000000) >>> 0
}

export const defaultAvatarSettings: AvatarSettings = {
  hat: 'none',
  glasses: 'none',
  neckwear: 'none',
  pet: 'none',
  desk: 'gaming',
  lighting: 'studio',
  expressionStrength: 1,
  headMotion: 1,
  pawReactivity: 1,
  fluffiness: 1,
  speechMode: 'ai'
}

// Share of randomized looks with a pet, drawn apart from the hat: a pet stays a treat, most cats come without one. In
// the hat slot pets were a quarter of the rows, so about a quarter of looks had one (and then no hat).
const PET_CHANCE = 1 / 3

function randomStepped(min: number, max: number, step: number, random: () => number): number {
  const steps = Math.max(1, Math.round((max - min) / step))
  return Number((min + Math.min(steps, Math.floor(random() * (steps + 1))) * step).toFixed(2))
}

/** Generate a fresh randomized avatar wardrobe and natural tuning while preserving speechMode. */
export function randomizeAvatarSettings(
  current: AvatarSettings,
  random: () => number = Math.random
): AvatarSettings {
  const nonEmptyHats = avatarHats.filter((item) => item !== 'none')
  const pets = avatarPets.filter((item) => item !== 'none')
  // The desk carries the paw animation, so Randomize swaps its style but never removes it; 'none' stays a manual choice.
  const deskStyles = avatarDesks.filter((item) => item !== 'none')
  for (let attempt = 0; attempt < 4; attempt += 1) {
    let hat = pickRandom(avatarHats, random)
    const glasses = pickRandom(avatarGlasses, random)
    const neckwear = pickRandom(avatarNeckwear, random)
    if (hat === 'none' && glasses === 'none' && neckwear === 'none') {
      hat = pickRandom(nonEmptyHats, random)
    }
    const desk = pickRandom(deskStyles, random)
    const lighting = pickRandom(avatarLightings, random)
    const pet = random() < PET_CHANCE ? pickRandom(pets, random) : 'none'
    const sameLook =
      hat === current.hat &&
      glasses === current.glasses &&
      neckwear === current.neckwear &&
      pet === current.pet &&
      desk === current.desk &&
      lighting === current.lighting
    if (sameLook && attempt < 3) continue
    return {
      ...current,
      hat,
      glasses,
      neckwear,
      pet,
      desk,
      lighting,
      expressionStrength: randomStepped(0.85, 1.3, 0.05, random),
      headMotion: randomStepped(0.8, 1.25, 0.05, random),
      pawReactivity: randomStepped(0.8, 1.25, 0.05, random),
      fluffiness: randomStepped(0.8, 1.35, 0.05, random),
      droneSeed: randomDroneSeed(random)
    }
  }
  return { ...current }
}

export interface AvatarOverlay extends VisualOverlayBase {
  type: 'avatar'
  path: string
  avatar: AvatarSettings
  animation?: MediaAnimationPreset
  animationDuration?: number
  animationFadeIn?: number
  animationFadeOut?: number
  /** Export-only rendered transparent WebM path; stripped before saving sessions. */
  renderedVideoPath?: string
}

export interface AvatarAnalysisRequest {
  canvas: ProjectCanvas
  sources: ExportSource[]
  segments: SourceSegment[]
  /** Enabled narration overlays so the avatar tracks Re-voice audio when present. */
  overlays?: import('./types').Overlay[]
  range: [start: number, end: number]
  speechMode?: AvatarSpeechMode
}

export const BUILTIN_TILLY_ID = 'builtin:tilly'

export function isBuiltinAvatarPhoto(path: string): boolean {
  return path === BUILTIN_TILLY_ID
}

/** Mean luma change per motion frame that reads as a flash: it startles the avatar and counts as a cut for its pose. */
export const AVATAR_FLASH_DIFF = 72

export interface AvatarMotionFrame {
  dx: number
  dy: number
  localX: number
  localY: number
  diff: number
  action: number
  confidence: number
  cut: boolean
}

export interface AvatarSpeechRawFrame {
  time: number
  energy: number
  f0: number
  bands: [number, number, number, number, number, number]
}

export interface AvatarSwearSpan {
  start: number
  end: number
  word: string
}

export const avatarWordCueKinds = [
  'smug', 'panic', 'cry', 'deadpan', 'love', 'scheme',
  'sarcasm', 'thinking', 'salty', 'nervous', 'disgust', 'mindblown',
  'cinema', 'sixSeven', 'sus', 'cook', 'aura', 'skull', 'praise'
] as const
export type AvatarWordCueKind = typeof avatarWordCueKinds[number]

export interface AvatarWordCue {
  start: number
  end: number
  kind: AvatarWordCueKind
  /** True when supplied by sentence-level LLM mood tagging (e.g. Re-voice Qwen cleanup). */
  llm?: boolean
}

export interface AvatarAiSpeechTrack {
  frameRate: number
  hardware: 'CPU' | 'dGPU'
  separated: boolean
  /** Optional speaker ownership at frameRate. Absent for single or uncertain voices. */
  mainVoice?: number[]
  vad: number[]
  seal: number[]
  open: number[]
  spread: number[]
  round: number[]
  hap: number[]
  ang: number[]
  sad: number[]
  swearSpans: AvatarSwearSpan[]
  wordCues?: AvatarWordCue[]
}

export type AvatarSpeechTier = 'dsp' | 'voice-reused' | 'ai-precision'

export interface AvatarAiStatus {
  runtimeAvailable: boolean
  modelsInstalled: boolean
  missingBytes: number
  separatorAvailable: boolean
  message: string
}

export interface AvatarModelDownloadProgress {
  phase: 'downloading' | 'verifying' | 'ready' | 'error'
  percent: number
  etaSeconds?: number
  message: string
}

export interface AvatarAnalysisResult {
  sampleRate: number
  speechFrames: AvatarSpeechRawFrame[]
  motion: {
    fps: number
    width: number
    frames: AvatarMotionFrame[]
  }
  swearSpans?: AvatarSwearSpan[]
  wordCues?: AvatarWordCue[]
  aiTrack?: AvatarAiSpeechTrack
  speechTier?: AvatarSpeechTier
}

export interface AvatarDefaults {
  photoPath: string
  coatPath: string
}

export interface AvatarEncodeOptions {
  width: number
  height: number
  fps: number
}

export interface AvatarCacheOptions {
  inputPaths?: string[]
  leaseId?: string
  includeAiStamp?: boolean
}

export interface AvatarApi {
  defaults: () => Promise<AvatarDefaults>
  pickPhoto: () => Promise<string | null>
  aiStatus?: () => Promise<AvatarAiStatus>
  startAiDownload?: () => Promise<void>
  cancelAiDownload?: () => Promise<boolean>
  subscribeAiDownload?: (callback: (progress: AvatarModelDownloadProgress) => void) => () => void
  analyze: (request: AvatarAnalysisRequest) => Promise<AvatarAnalysisResult>
  encodeStart: (options: AvatarEncodeOptions) => Promise<string>
  encodeFrame: (encodeId: string, rgba: Uint8Array) => Promise<void>
  encodeFinish: (encodeId: string) => Promise<string>
  encodeCancel: (encodeId: string) => Promise<void>
  pinPreview?: (path: string) => Promise<boolean>
  unpinPreview?: (path: string) => Promise<void>
  releaseRendered?: (paths: string[]) => Promise<void>
  lookupCached?: (key: string, options?: AvatarCacheOptions) => Promise<string | null>
  storeCached?: (key: string, renderedPath: string, options?: AvatarCacheOptions) => Promise<string>
  releaseCacheLease?: (leaseId: string) => Promise<void>
  saveThumbnail?: (png: Uint8Array, preset?: AvatarThumbnailPreset) => Promise<string | null>
}
