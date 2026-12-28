import type { RunnerTransitionEffect, TransitionEffect } from './transitions/registry'
import type { VideoDirectory } from './video-picker'
import type { OnlineTemplate, TemplateCategory, TemplateSource } from './online-templates'
import type { AvatarApi, AvatarOverlay } from './avatar-types'

export type {
  AvatarAiSpeechTrack,
  AvatarAiStatus,
  AvatarAnalysisRequest,
  AvatarAnalysisResult,
  AvatarApi,
  AvatarDefaults,
  AvatarDesk,
  AvatarEncodeOptions,
  AvatarGlasses,
  AvatarHat,
  AvatarLighting,
  AvatarModelDownloadProgress,
  AvatarMotionFrame,
  AvatarNeckwear,
  AvatarOverlay,
  AvatarPet,
  AvatarPresence,
  AvatarSettings,
  AvatarSpeechMode,
  AvatarSpeechRawFrame,
  AvatarSpeechTier,
  AvatarSwearSpan,
  AvatarThumbnailPreset,
  AvatarWordCue,
  AvatarWordCueKind
} from './avatar-types'

export interface MediaMetadata {
  path: string
  name: string
  size: number
  modifiedAt: number
  duration: number
  width: number
  height: number
  fps: number
  videoCodec: string
  hasAudio: boolean
  pixFmt?: string
  bitDepth?: number
  colorTransfer?: string
  colorPrimaries?: string
  colorSpace?: string
  colorRange?: string
  /** Counter-clockwise display rotation of the coded frames (90, 180 or 270), as ffprobe reports it; absent when upright. */
  rotation?: number
}

export interface AssetMetadata {
  duration: number
  hasAudio: boolean
  playbackPath?: string
}

export { legacyTransitionEffects, transitionEffects } from './transitions/registry'
export type { LegacyTransitionEffect, RunnerTransitionEffect, TransitionEffect } from './transitions/registry'

export interface VideoTransition {
  effect: TransitionEffect
  duration: number
}

export const videoSpeeds = [0.25, 0.5, 1, 2, 4] as const
export const focusZoomAmounts = [1.5, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const
export const freezeDurations = [0.5, 1, 2, 3, 4, 5] as const
export const textAnimationPresets = ['none', 'pop', 'fade', 'bounce', 'shake'] as const
export const mediaAnimationPresets = textAnimationPresets
export const audioFadeDurations = [0, 0.1, 0.25, 0.5, 1] as const
export const gameAudioLevels = [0.5, 0.3, 0.15] as const
export type VideoSpeed = typeof videoSpeeds[number]
export type FocusZoomAmount = typeof focusZoomAmounts[number]
export type FocusZoomMode = 'frame' | 'circle'
export type FreezeDuration = typeof freezeDurations[number]
export type TextAnimationPreset = typeof textAnimationPresets[number]
export type MediaAnimationPreset = TextAnimationPreset
export type AudioFadeDuration = typeof audioFadeDurations[number]
export type GameAudioLevel = typeof gameAudioLevels[number]

export interface AnimationTiming {
  duration?: number
  fadeIn?: number
  fadeOut?: number
}

export interface FocusZoomEffect {
  id: string
  start: number
  duration: number
  transitionDuration?: number
  mode?: FocusZoomMode
  zoom: FocusZoomAmount
  focusX: number
  focusY: number
}

export type ShortFrameDirection = 'left' | 'right'
// Leaves room to preserve the old 100 range moves as start/end points plus an initial anchor.
export const shortFrameMaxPoints = 201

export interface ShortFramePoint {
  id: string
  time: number
  position: number
}

/** Legacy saved/export schema; live sessions use ShortFramePoint. */
export interface ShortFrameMove {
  id: string
  start: number
  duration: number
  direction: ShortFrameDirection
}

export type FaceBlurDetail = 'standard' | 'small'
export type FaceBlurStyle = 'pixelate' | 'blur' | 'mask'
export const faceBlurMaxEffects = 100
export const faceBlurMaxHoldSeconds = 2

export interface FaceBlurEffect {
  id: string
  start: number
  duration: number
  sensitivity: number
  detail: FaceBlurDetail
  holdSeconds: number
  strength: number
  style: FaceBlurStyle
}

export type FaceBlurSettings = Omit<FaceBlurEffect, 'id' | 'start' | 'duration'>

export interface InsertTransitions {
  into?: VideoTransition
  back?: VideoTransition
}

export { legacyTransitionEffects as videoRangeTransitionEffects } from './transitions/registry'

export interface VideoRangeTransition {
  id: string
  start: number
  duration: number
  into?: VideoTransition
  out?: VideoTransition
}

export interface VideoSegment {
  kind?: 'video'
  id: string
  sourceId: string
  sourceStart: number
  sourceEnd: number
  /** Playback speed for this segment; omitted means normal speed. */
  playbackRate?: VideoSpeed
  /** Transition from the preceding segment into this segment. */
  transition?: VideoTransition
  /** Ordinary timeline segments copied by one Replay action share this ID. */
  replayGroupId?: string
}

interface FreezeSegment {
  kind: 'freeze'
  id: string
  sourceId: string
  sourceTime: number
  duration: number
  replayGroupId?: string
}

export type SourceSegment = VideoSegment | FreezeSegment

export interface ExportSource {
  id: string
  metadata: MediaMetadata
}

export interface TimelineSource extends ExportSource {
  playbackPath: string
  waveform: number[]
}

export interface ProjectCanvas {
  width: number
  height: number
  fps: number
  fit: 'contain' | 'cover'
  /** Legacy saved-project input; live sessions use shortFramePoints. */
  shortFramePosition?: number
}

export const upscaleTargetLongEdge = 3840
export const upscaleTargetFps = 60
export type UpscaleMode = 'turbo' | 'base'

export type UpscaleScope = 'all' | 'effects' | 'interpolate'

/** Export-only AI work selected by the user; the actual needs are bounded by the canvas. */
export interface UpscaleOptions {
  mode?: UpscaleMode
  scope?: UpscaleScope
}

interface OverlayBase {
  id: string
  name: string
  start: number
  duration: number
  zIndex: number
}

export interface VisualOverlayBase extends OverlayBase {
  x: number
  y: number
  width: number
  height: number
  opacity: number
}

export interface TextOverlay extends VisualOverlayBase {
  type: 'text'
  /** Re-voice revision ID: captions keep their link when the audio is split by a cut. */
  narrationId?: string
  text: string
  fontFamily: string
  fontSize: number
  color: string
  outlineColor: string
  outlineWidth: number
  shadow: boolean
  align: 'left' | 'center' | 'right'
  animation?: TextAnimationPreset
  animationDuration?: number
  animationFadeIn?: number
  animationFadeOut?: number
  renderedTextBitmap?: RenderedTextBitmap
}

export interface RenderedTextBitmap {
  dataUrl: string
  x: number
  y: number
  anchorX: number
  anchorY: number
  width?: number
  height?: number
}

export interface ImageOverlay extends VisualOverlayBase {
  type: 'image'
  path: string
  animation?: MediaAnimationPreset
  animationDuration?: number
  animationFadeIn?: number
  animationFadeOut?: number
  renderedImageDataUrl?: string
}

interface GifOverlay extends VisualOverlayBase {
  type: 'gif'
  path: string
  playbackPath?: string
  sourceIn: number
  sourceDuration: number
}

interface AudioOverlaySettings {
  volume: number
  fadeIn?: AudioFadeDuration
  fadeOut?: AudioFadeDuration
  duckGameAudio?: boolean
  gameAudioLevel?: GameAudioLevel
}

interface VideoOverlay extends VisualOverlayBase, AudioOverlaySettings {
  type: 'video'
  path: string
  animation?: MediaAnimationPreset
  animationDuration?: number
  animationFadeIn?: number
  animationFadeOut?: number
  loop: boolean
  audioEnabled: boolean
  hasAudio: boolean
  sourceIn: number
  sourceDuration: number
}

export interface AudioOverlay extends OverlayBase, AudioOverlaySettings {
  type: 'audio'
  path: string
  sourceIn: number
  narration?: {
    draftId: string
    enabled: boolean
    invalidated?: boolean
    revisions?: string[]
    originals?: string[]
    /** Source-relative window owning edited transcript arrays; survives later cuts. */
    transcriptRange?: [number, number]
    voiceStyle?: import('./narration-api').NarrationVoiceStyle
    voiceId?: string
    customVoicePrompt?: string
    customVoiceSeed?: number
    levelVoice?: boolean
    backgroundVolume?: number
    slowdown?: number
    subtitles?: boolean
  }
}

export type Overlay = TextOverlay | ImageOverlay | GifOverlay | VideoOverlay | AudioOverlay | AvatarOverlay

export interface EditSession {
  canvas: ProjectCanvas
  sources: TimelineSource[]
  segments: SourceSegment[]
  overlays: Overlay[]
  selectedOverlayId: string | null
  playhead: number
  marks: number[]
  focusZooms: FocusZoomEffect[]
  faceBlurs?: FaceBlurEffect[]
  videoTransitions?: VideoRangeTransition[]
  shortFramePoints?: ShortFramePoint[]
}

export interface ExportRequest {
  canvas: ProjectCanvas
  sources: ExportSource[]
  outputPath: string
  segments: SourceSegment[]
  overlays: Overlay[]
  focusZooms?: FocusZoomEffect[]
  faceBlurs?: FaceBlurEffect[]
  videoTransitions?: VideoRangeTransition[]
  shortFramePoints?: ShortFramePoint[]
  /** Export-only AI upscaling/interpolation; never persisted as a project edit. */
  upscale?: UpscaleOptions
  /** Main process only: joins drawn by the transition runner into files it created; never read from the renderer. */
  renderedTransitions?: readonly RenderedTransition[]
}

export interface RenderedTransition {
  /** Id of the segment the join leads into: an id, not an index, so requests that drop segments (spans) keep it. */
  segmentId: string
  path: string
}

export interface TransitionFrameRequest {
  effect: RunnerTransitionEffect
  progress: number
  width: number
  height: number
  /** yuv420p of the outgoing picture stacked above the incoming one: width x 2*height. */
  pictures: Uint8Array
}

export interface FacePreviewRequest extends ExportRequest {
  previewRange?: [start: number, end: number]
}

export interface FacePreviewResult {
  url: string
  start: number
  end: number
}

export interface SavedSessionSnapshot {
  canvas: ProjectCanvas
  sources: ExportSource[]
  segments: SourceSegment[]
  overlays: Overlay[]
  selectedOverlayId: string | null
  playhead: number
  marks: number[]
  focusZooms?: FocusZoomEffect[]
  videoTransitions?: VideoRangeTransition[]
  faceBlurs?: FaceBlurEffect[]
  shortFramePoints?: ShortFramePoint[]
  /** Accepted only as an input to saved-project migration. */
  shortFrameMoves?: ShortFrameMove[]
}

export interface SavedSession extends SavedSessionSnapshot {
  history?: SavedSessionSnapshot[]
  future?: SavedSessionSnapshot[]
  /** Set only on a restored project that left something out; never saved. */
  restoreNotice?: string
}

/** session:load answers the restored project, or only a notice when the saved project could not be restored at all. */
export type LoadedSession = SavedSession | { restoreNotice: string }

export type JobKind = 'proxy' | 'export'

export type JobPhase = 'queued' | 'starting' | 'preparing' | 'masking' | 'upscaling' | 'encoding' | 'finalizing' | 'complete'
export type HardwareLabel = 'CPU' | 'iGPU' | 'dGPU'

export interface JobProgress {
  id: string
  kind: JobKind
  state: 'queued' | 'running' | 'completed' | 'cancelled' | 'failed'
  progress: number
  message: string
  phase?: JobPhase
  etaSeconds?: number
  hardwareLabel?: HardwareLabel
  encodingHardwareLabel?: HardwareLabel
}

export interface AssetItem {
  type: Exclude<Overlay['type'], 'text' | 'avatar'>
  name: string
  path: string
}

export interface GpuDiagnostics {
  hardwareAcceleration: boolean
  videoDecode: string
  gpuCompositing: string
}

export interface FacePackStatus {
  available: boolean
  message: string
}

export interface UpscalePackStatus extends FacePackStatus {
  downloadable?: boolean
  downloadBytes?: number
  nativeResolution?: boolean
}

export type UpscaleModelDownloadPhase = 'downloading' | 'verifying' | 'preparing'

export interface UpscaleModelDownloadProgress {
  phase: UpscaleModelDownloadPhase
  name: string
  downloadedBytes: number
  totalBytes: number
  percent: number
  bytesPerSecond: number | null
  etaSeconds: number | null
}

export interface otcApi {
  narration?: import('./narration-api').NarrationApi
  avatar?: AvatarApi
  openVideo: () => Promise<string | null>
  openVideoPath: (path: string) => Promise<string | VideoDirectory>
  listVideoDirectory: (directory?: string) => Promise<VideoDirectory>
  authorizeVideo: (path: string) => Promise<string>
  searchTemplates: (source: TemplateSource, category: TemplateCategory, query: string) => Promise<OnlineTemplate[]>
  importTemplate: (source: TemplateSource, id: string) => Promise<AssetItem>
  openTemplatePage: (source: TemplateSource, id: string) => Promise<void>
  openMedia: () => Promise<AssetItem | null>
  probe: (path: string) => Promise<MediaMetadata>
  probeAsset: (path: string) => Promise<AssetMetadata>
  waveform: (path: string) => Promise<number[]>
  scanAssets: () => Promise<AssetItem[]>
  chooseExportPath: (defaultName: string, path?: string) => Promise<string | null>
  exportVideo: (request: ExportRequest) => Promise<void>
  loadSession: () => Promise<LoadedSession | null>
  saveSession: (session: SavedSession) => Promise<void>
  resetSession: () => Promise<void>
  cancelJob: (id: string) => Promise<boolean>
  getGpuDiagnostics: () => Promise<GpuDiagnostics>
  facePackStatus: () => Promise<FacePackStatus>
  clearFaceCache: () => Promise<void>
  upscalePackStatus: (spatial?: boolean, mode?: UpscaleMode) => Promise<UpscalePackStatus>
  startModelDownload?: (mode?: UpscaleMode) => Promise<void>
  cancelModelDownload?: () => Promise<boolean>
  subscribeModelDownload?: (callback: (progress: UpscaleModelDownloadProgress) => void) => () => void
  previewFaces: (request: FacePreviewRequest) => Promise<string>
  restoreFacePreview: (request: ExportRequest) => Promise<FacePreviewResult[]>
  getPathUrl: (path: string) => Promise<string>
  getSvgDataUrl: (path: string) => Promise<string>
  getDroppedPath: (file: File) => Promise<string>
  onOpenPath: (callback: (path: string) => void) => () => void
  /** Called once the saved project is restored: later desktop opens arrive by onOpenPath, the one that waited is returned. */
  openReady: () => Promise<string | null>
  onResetProject: (callback: () => void) => () => void
  onJobProgress: (callback: (progress: JobProgress) => void) => () => void
  /** Export asks the renderer to draw runner transition frames; the callback returns NV12 bytes. */
  onTransitionFrame: (callback: (frame: TransitionFrameRequest) => Uint8Array | Promise<Uint8Array>) => () => void
  onSaveRequest: (callback: () => Promise<void>) => () => void
}
