import { create } from 'zustand'
import { isNarrationSubtitle, withoutNarrationOverlay } from './narration-subtitles'
import { faceBlurMaxEffects } from '@shared/types'
import type { FaceBlurSettings } from '@shared/types'
import type { EditorState } from './editor-state'
import {
  clamp,
  defaultTextOverlay,
  deletionRange,
  markAtBoundary,
  timelineDuration,
  positionAtOutputTime,
  isFreezeSegment
} from './timeline'
import { applySpeedToOutputRange } from './speed'
import { addFocusZoom, removeFocusZoomFromRange } from './focus-zoom'
import { insertFreezeFrame, removeFreezeFrame } from './freeze'
import { insertReplay as insertReplayEdit, removeReplayAtPlayhead, replayEligibility } from './replay'
import { removeFaceBlurById, replaceFaceBlurRange, updateFaceBlurById } from './face-blur'
import { replaceVideoEndTransition } from './video-range-transition'
import { nudgeShortFrame } from './short-frame'
import { isShortCanvas } from '@shared/short-frame'
import { clearAppliedAvatarPreview } from './avatar-overlay'
import { mutation, normalizeOverlay, patchedOverlaySession, retainEditorState, sessionAfterMarkedRemoval } from './store-session'
import { projectActions } from './store-project'

export const useEditorStore = create<EditorState>((set, get) => {
  const { actions, loadWaveform } = projectActions(set, get)
  return {
  ...actions,
  initialized: false,
  session: null,
  keptProject: false,
  history: [],
  future: [],
  gesture: null,
  assets: [],
  gpu: null,
  job: null,
  busy: null,
  error: null,

  setPlayhead(time) {
    set((state) => {
      if (!state.session) return state
      const duration = timelineDuration(state.session.segments)
      return { session: { ...state.session, playhead: clamp(time, 0, duration) } }
    })
  },
  addMark() {
    set((state) => {
      if (!state.session) return state
      const duration = timelineDuration(state.session.segments)
      const mark = state.session.playhead
      const duplicate = state.session.marks.some((existing) => Math.abs(existing - mark) <= 0.0001)
      if (duplicate || mark <= 0.0001 || mark >= duration - 0.0001) return state
      return mutation(state, (session) => ({
        ...session,
        marks: [...session.marks, mark].sort((left, right) => left - right)
      }))
    })
  },
  clearMark(side) {
    set((state) => {
      if (!state.session) return state
      const boundary = markAtBoundary(state.session, side)
      if (boundary === undefined) return state
      const index = state.session.marks.findIndex((mark) => Math.abs(mark - boundary) <= 0.0001)
      if (index < 0) return state
      const marks = state.session.marks.filter((_mark, markIndex) => markIndex !== index)
      return mutation(state, (session) => ({ ...session, marks }))
    })
  },
  removeMarked(cutTransition) {
    set((state) => {
      if (!state.session) return state
      const range = deletionRange(state.session)
      if (!range) {
        const position = positionAtOutputTime(state.session.segments, state.session.playhead)
        return position && isFreezeSegment(position.segment)
          ? mutation(state, (session) => removeFreezeFrame(session, position.segment.id))
          : state
      }
      return mutation(state, (session) => sessionAfterMarkedRemoval(session, range[0], range[1], cutTransition))
    })
  },
  setSpeed(rate) {
    set((state) => {
      if (!state.session) return state
      const range = deletionRange(state.session)
      if (!range || range[1] - range[0] <= 0.0001) return state
      return mutation(state, (session) => applySpeedToOutputRange(session, range[0], range[1], rate))
    })
  },
  addFocusZoom(zoom, focusX, focusY, transitionDuration, mode) {
    set((state) => {
      if (!state.session) return state
      const range = deletionRange(state.session)
      if (!range) return state
      return mutation(state, (session) => addFocusZoom(session, range[0], range[1], zoom, focusX, focusY, transitionDuration, mode))
    })
  },
  nudgeShortFrame(direction) {
    set((state) => {
      if (!state.session || !isShortCanvas(state.session.canvas)) return state
      const next = nudgeShortFrame(state.session, direction)
      return next
        ? mutation(state, () => next)
        : { error: 'Short frame keyframe limit reached.' }
    })
  },
  removeFocusZoom() {
    set((state) => {
      if (!state.session) return state
      const range = deletionRange(state.session)
      return range ? mutation(state, (session) => removeFocusZoomFromRange(session, range[0], range[1])) : state
    })
  },
  applyVideoTransition(position, transition) {
    set((state) => {
      if (!state.session) return state
      const total = timelineDuration(state.session.segments)
      if (total <= 0.0001) return state
      return mutation(state, (session) => ({
        ...session,
        videoTransitions: replaceVideoEndTransition(
          session.videoTransitions ?? [], total, position, transition
        )
      }))
    })
  },
  applyFaceBlur(settings: FaceBlurSettings) {
    set((state) => {
      if (!state.session) return state
      const duration = timelineDuration(state.session.segments)
      const range = deletionRange(state.session) ?? [0, duration]
      if (range[1] - range[0] <= 0.0001) return state
      const nextFaceBlurs = replaceFaceBlurRange(state.session.faceBlurs ?? [], range[0], range[1], settings)
      if (nextFaceBlurs.length > faceBlurMaxEffects) {
        return { error: `Face blur limit reached. Remove an existing range before adding another.` }
      }
      return mutation(state, (session) => ({
        ...session,
        faceBlurs: nextFaceBlurs
      }))
    })
  },
  updateFaceBlurSettings(id, settings) {
    set((state) => {
      if (!state.session?.faceBlurs?.some((effect) => effect.id === id)) return state
      return mutation(state, (session) => ({
        ...session,
        faceBlurs: updateFaceBlurById(session.faceBlurs ?? [], id, settings)
      }))
    })
  },
  removeFaceBlur(id) {
    set((state) => {
      const current = state.session?.faceBlurs
      if (!current) return state
      const faceBlurs = removeFaceBlurById(current, id)
      return faceBlurs === current
        ? state
        : mutation(state, (session) => ({ ...session, faceBlurs }))
    })
  },
  insertFreeze(duration) {
    set((state) => mutation(state, (session) => insertFreezeFrame(session, session.playhead, duration)))
  },
  removeFreeze() {
    set((state) => {
      if (!state.session) return state
      const position = positionAtOutputTime(state.session.segments, state.session.playhead)
      if (!position || !isFreezeSegment(position.segment)) return state
      return mutation(state, (session) => removeFreezeFrame(session, position.segment.id))
    })
  },
  insertReplay() {
    set((state) => {
      if (!state.session) return state
      const eligibility = replayEligibility(state.session)
      if (!eligibility.range) return state
      const [start, end] = eligibility.range
      const replayed = insertReplayEdit(state.session, start, end)
      if (replayed.faceBlurs && replayed.faceBlurs.length > faceBlurMaxEffects) {
        return { error: 'Face blur limit reached. Remove an existing range before adding Replay.' }
      }
      return mutation(state, () => replayed)
    })
  },
  removeReplay() {
    set((state) => {
      if (!state.session || !replayEligibility(state.session).removableGroupId) return state
      return mutation(state, removeReplayAtPlayhead)
    })
  },
  setTextAnimation(id, preset) {
    set((state) => mutation(state, (session) => patchedOverlaySession(session, id, { animation: preset })))
  },
  addText() {
    set((state) => mutation(state, (session) => {
      const duration = timelineDuration(session.segments)
      const overlay = normalizeOverlay({
        ...defaultTextOverlay(session.playhead, session.overlays.length + 1),
        duration: Math.min(3, Math.max(0.1, duration - session.playhead))
      }, duration)
      return { ...session, overlays: [...session.overlays, overlay], selectedOverlayId: overlay.id }
    }))
  },
  selectOverlay(id) {
    set((state) => state.session && !state.session.overlays.some((overlay) => overlay.id === id && isNarrationSubtitle(overlay))
      ? { session: { ...state.session, selectedOverlayId: id } } : state)
  },
  updateOverlay(id, patch) {
    set((state) => mutation(state, (session) => patchedOverlaySession(session, id, patch)))
  },
  beginOverlayGesture() {
    set((state) => state.session && !state.gesture
      ? { gesture: state.session }
      : state)
  },
  updateOverlayGesture(id, patch) {
    // Moves after an Undo or Redo ended the drag stay out of the session, which has no history entry for them.
    set((state) => state.session && state.gesture
      ? { session: patchedOverlaySession(state.session, id, patch) }
      : state)
  },
  commitOverlayGesture() {
    set((state) => {
      if (!state.gesture || !state.session) return state
      if (JSON.stringify(state.gesture.overlays) === JSON.stringify(state.session.overlays)) {
        return { gesture: null }
      }
      return {
        gesture: null,
        history: [...state.history.slice(-49), state.gesture],
        future: []
      }
    })
  },

  cancelOverlayGesture() {
    set((state) => state.gesture
      ? { session: state.gesture, gesture: null }
      : state)
  },

  removeSelectedOverlay() {
    const removedId = get().session?.selectedOverlayId
    set((state) => mutation(state, (session) => ({
      ...session, overlays: withoutNarrationOverlay(session.overlays, session.selectedOverlayId), selectedOverlayId: null
    })))
    if (removedId && !get().session?.overlays.some((overlay) => overlay.id === removedId)) clearAppliedAvatarPreview(removedId)
  },

  undo() {
    if (get().gesture) { get().cancelOverlayGesture(); return } // Undo or Redo during a drag only abandons the drag.
    set((state) => {
      const previous = state.history.at(-1)
      if (!previous || !state.session) return state
      return {
        session: previous,
        gesture: null,
        history: state.history.slice(0, -1),
        future: [state.session, ...state.future].slice(0, 50)
      }
    })
    get().session?.sources.forEach(loadWaveform)
  },
  redo() {
    if (get().gesture) { get().cancelOverlayGesture(); return }
    set((state) => {
      const next = state.future[0]
      if (!next || !state.session) return state
      return {
        session: next,
        gesture: null,
        history: [...state.history, state.session].slice(-50),
        future: state.future.slice(1)
      }
    })
    get().session?.sources.forEach(loadWaveform)
  },

  setJob(job) {
    if (job.kind === 'export') set({ job })
  },
  showError(error) { set({ error }) },
  clearError() { set({ error: null }) }
  }
})
if (import.meta.hot?.data) {
  retainEditorState(useEditorStore, import.meta.hot)
}
