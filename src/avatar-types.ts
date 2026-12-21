import type { MediaAnimationPreset, ProjectCanvas, ExportSource, SourceSegment, VisualOverlayBase } from './types'

export const avatarHats = [
  'none', 'beanie', 'cap', 'crown',
  'witch', 'santa', 'antlers', 'party',
  'wizard-sorting', 'stray-b12'
] as const

export const avatarGlasses = [
  'none', 'round', 'shades', 'star',
  'wizard-round', 'stray-visor', 'cyber-hud'
] as const

export const avatarNeckwear = [
  'none', 'bowtie', 'tie', 'bat-bowtie',
  'scarf', 'gold-bowtie', 'wizard-scarf', 'wizard-tie', 'stray-harness'
] as const

export const avatarDesks = ['gaming', 'none'] as const
export const avatarLightings = ['studio', 'christmas', 'cyberpunk', 'wizard'] as const
export const avatarSpeechModes = ['standard', 'ai'] as const

export type AvatarHat = typeof avatarHats[number]
export type AvatarGlasses = typeof avatarGlasses[number]
export type AvatarNeckwear = typeof avatarNeckwear[number]
export type AvatarDesk = typeof avatarDesks[number]
export type AvatarLighting = typeof avatarLightings[number]
export type AvatarSpeechMode = typeof avatarSpeechModes[number]

export interface AvatarOption<T extends string> {
  value: T
  label: string
}

export const avatarHatOptions: readonly AvatarOption<AvatarHat>[] = [
  { value: 'none', label: 'None' },
  { value: 'beanie', label: 'Knit Beanie' },
  { value: 'cap', label: 'Baseball Cap' },
  { value: 'crown', label: 'Royal Crown' },
  { value: 'witch', label: 'Halloween Witch Hat' },
  { value: 'santa', label: 'Christmas Santa Hat' },
  { value: 'antlers', label: 'Christmas Reindeer Antlers' },
  { value: 'party', label: 'New Year Party Hat' },
  { value: 'wizard-sorting', label: 'Wizard Sorting Hat' },
  { value: 'stray-b12', label: 'Stray B-12 Drone' }
]

export const avatarGlassesOptions: readonly AvatarOption<AvatarGlasses>[] = [
  { value: 'none', label: 'None' },
  { value: 'round', label: 'Round Glasses' },
  { value: 'shades', label: 'Dark Shades' },
  { value: 'star', label: 'New Year Star Glasses' },
  { value: 'wizard-round', label: 'Wizard Round & Scar' },
  { value: 'stray-visor', label: 'Stray Neon Visor' },
  { value: 'cyber-hud', label: 'Cyberpunk AR HUD' }
]

export const avatarNeckwearOptions: readonly AvatarOption<AvatarNeckwear>[] = [
  { value: 'none', label: 'None' },
  { value: 'bowtie', label: 'Red Bowtie' },
  { value: 'tie', label: 'Silk Tie' },
  { value: 'bat-bowtie', label: 'Halloween Bat Bowtie' },
  { value: 'scarf', label: 'Winter Knit Scarf' },
  { value: 'gold-bowtie', label: 'New Year Gold Bowtie' },
  { value: 'wizard-scarf', label: 'Wizard House Scarf' },
  { value: 'wizard-tie', label: 'Wizard House Tie' },
  { value: 'stray-harness', label: 'Stray Harness & Backpack' }
]

export const avatarDeskOptions: readonly AvatarOption<AvatarDesk>[] = [
  { value: 'gaming', label: 'Gaming Desk (Keyboard & Mouse)' },
  { value: 'none', label: 'No Desk' }
]

export const avatarLightingOptions: readonly AvatarOption<AvatarLighting>[] = [
  { value: 'studio', label: 'Studio (Clean)' },
  { value: 'christmas', label: 'Christmas Lights' },
  { value: 'cyberpunk', label: 'Cyberpunk Neon' },
  { value: 'wizard', label: 'Wizard Candlelight' }
]

export const avatarSpeechModeOptions: readonly AvatarOption<AvatarSpeechMode>[] = [
  { value: 'ai', label: 'Precise' },
  { value: 'standard', label: 'Basic' }
]

export interface AvatarSettings {
  hat: AvatarHat
  glasses: AvatarGlasses
  neckwear: AvatarNeckwear
  desk: AvatarDesk
  lighting: AvatarLighting
  expressionStrength: number
  headMotion: number
  pawReactivity: number
  fluffiness: number
  /** Use optional local OpenVINO speech models (Silero VAD + Wav2Vec2 + SUPERB SER). */
  speechMode?: AvatarSpeechMode
}

export const defaultAvatarSettings: AvatarSettings = {
  hat: 'none',
  glasses: 'none',
  neckwear: 'none',
  desk: 'gaming',
  lighting: 'studio',
  expressionStrength: 1,
  headMotion: 1,
  pawReactivity: 1,
  fluffiness: 1,
  speechMode: 'ai'
}

function pickRandom<T>(items: readonly T[], random: () => number): T {
  const index = Math.min(items.length - 1, Math.max(0, Math.floor(random() * items.length)))
  return items[index] as T
}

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
  for (let attempt = 0; attempt < 4; attempt += 1) {
    let hat = pickRandom(avatarHats, random)
    const glasses = pickRandom(avatarGlasses, random)
    const neckwear = pickRandom(avatarNeckwear, random)
    if (hat === 'none' && glasses === 'none' && neckwear === 'none') {
      hat = pickRandom(nonEmptyHats, random)
    }
    const desk = pickRandom(avatarDesks, random)
    const lighting = pickRandom(avatarLightings, random)
    const sameLook =
      hat === current.hat &&
      glasses === current.glasses &&
      neckwear === current.neckwear &&
      desk === current.desk &&
      lighting === current.lighting
    if (sameLook && attempt < 3) continue
    return {
      ...current,
      hat,
      glasses,
      neckwear,
      desk,
      lighting,
      expressionStrength: randomStepped(0.85, 1.3, 0.05, random),
      headMotion: randomStepped(0.8, 1.25, 0.05, random),
      pawReactivity: randomStepped(0.8, 1.25, 0.05, random),
      fluffiness: randomStepped(0.8, 1.35, 0.05, random)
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
  releaseRendered?: (paths: string[]) => Promise<void>
}
