import type {
  AssetItem,
  EditSession,
  FaceBlurSettings,
  FocusZoomAmount,
  FocusZoomMode,
  FreezeDuration,
  GpuDiagnostics,
  InsertTransitions,
  JobProgress,
  Overlay,
  ShortFrameDirection,
  TextAnimationPreset,
  VideoSpeed,
  VideoTransition
} from '@shared/types'
import type { MarkSide } from './timeline'

export interface EditorState {
  initialized: boolean
  session: EditSession | null
  /** The saved project could not be restored; its Re-voice audio and template media stay until another video opens. */
  keptProject: boolean
  history: EditSession[]
  future: EditSession[]
  gesture: EditSession | null
  assets: AssetItem[]
  gpu: GpuDiagnostics | null
  job: JobProgress | null
  busy: string | null
  error: string | null
  initialize: () => Promise<void>
  loadVideo: (path?: string, short?: boolean) => Promise<void>
  openShort: () => Promise<void>
  insertVideo: (transitions?: InsertTransitions) => Promise<void>
  resetProject: () => Promise<void>
  setPlayhead: (time: number) => void
  addMark: () => void
  clearMark: (side: MarkSide) => void
  removeMarked: (cutTransition?: VideoTransition | null) => void
  addText: () => void
  addAvatar: () => Promise<void>
  addAsset: (asset: AssetItem) => Promise<void>
  addExternalMedia: () => Promise<void>
  selectOverlay: (id: string | null) => void
  updateOverlay: (id: string, patch: Partial<Overlay>) => void
  beginOverlayGesture: () => void
  updateOverlayGesture: (id: string, patch: Partial<Overlay>) => void
  commitOverlayGesture: () => void
  cancelOverlayGesture: () => void
  removeSelectedOverlay: () => void
  setSpeed: (rate: VideoSpeed) => void
  addFocusZoom: (zoom: FocusZoomAmount, focusX: number, focusY: number, transitionDuration?: number, mode?: FocusZoomMode) => void
  nudgeShortFrame: (direction: ShortFrameDirection) => void
  removeFocusZoom: () => void
  applyVideoTransition: (position: 'start' | 'end', transition?: VideoTransition) => void
  applyFaceBlur: (settings: FaceBlurSettings) => void
  updateFaceBlurSettings: (id: string, settings: FaceBlurSettings) => void
  removeFaceBlur: (id: string) => void
  insertFreeze: (duration: FreezeDuration) => void
  removeFreeze: () => void
  insertReplay: () => void
  removeReplay: () => void
  setTextAnimation: (id: string, preset: TextAnimationPreset) => void
  undo: () => void
  redo: () => void
  setJob: (progress: JobProgress) => void
  showError: (message: string) => void
  clearError: () => void
}
