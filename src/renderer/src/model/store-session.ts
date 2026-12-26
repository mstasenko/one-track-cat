import type { EditSession, Overlay, SavedSession, SavedSessionSnapshot, VideoTransition } from '@shared/types'
import type { EditorState } from './editor-state'
import { isNarrationSubtitle } from './narration-subtitles'
import { clamp, marksAfterRemoval, removeOutputRange, timelineDuration } from './timeline'
import { timedRangesAfterRemoval } from './timed-ranges'
import { shortFramePointsAfterRemoval } from './short-frame'
import { fitVideoRangeTransition } from '@shared/video-range-transition'
import { reanchorVideoEndTransitions } from './video-range-transition'
import { legacyShortFrameMovesToPoints, normalizeShortFramePoints } from '@shared/short-frame'

let sessionWriteQueue: Promise<void> = Promise.resolve()

interface RetainedEditorData {
  editorState?: Partial<EditorState>
}

// Retain unsaved data across development reloads; actions use the new code.
export function retainEditorState(
  store: { getState(): EditorState; setState(state: Partial<EditorState>): unknown },
  hot: { data: RetainedEditorData; dispose(callback: (data: RetainedEditorData) => void): void }
): void {
  if (hot.data.editorState) store.setState(hot.data.editorState)
  hot.dispose((data) => {
    const { initialized, session, history, future, gesture, assets, gpu, job, busy, error } = store.getState()
    data.editorState = { initialized, session, history, future, gesture, assets, gpu, job, busy, error }
  })
}

export function queueSessionWrite(callback: () => Promise<void>): Promise<void> {
  const write = sessionWriteQueue.catch(() => undefined).then(callback)
  sessionWriteQueue = write
  return write
}

export function mutation(
  state: EditorState,
  update: (session: EditSession) => EditSession
): Partial<EditorState> {
  if (!state.session) return {}
  const previous = state.session
  let next = update(previous)
  if (next.segments !== previous.segments && previous.videoTransitions?.length) {
    const anchored = reanchorVideoEndTransitions(
      previous.videoTransitions,
      timelineDuration(previous.segments),
      next.videoTransitions ?? [],
      timelineDuration(next.segments)
    )
    next = { ...next, videoTransitions: anchored }
  }
  if (next.videoTransitions) {
    const fitted = next.videoTransitions.map(fitVideoRangeTransition)
    if (fitted.some((effect, index) => effect !== next.videoTransitions?.[index])) next = { ...next, videoTransitions: fitted }
  }
  const keys = new Set([...Object.keys(previous), ...Object.keys(next)]) as Set<keyof EditSession>
  const changed = next !== previous && [...keys].some((key) => {
    const nextValue = next[key]
    const previousValue = previous[key]
    return nextValue !== previousValue && JSON.stringify(nextValue) !== JSON.stringify(previousValue)
  })
  if (!changed) return {}
  return {
    session: next,
    // Session edits are immutable, so Undo can share large waveform/source arrays safely. An edit during a drag
    // ends the drag: one Undo step goes back to before it.
    history: [...state.history.slice(-49), state.gesture ?? previous],
    future: [],
    gesture: null
  }
}

export function sessionAfterMarkedRemoval(
  session: EditSession,
  start: number,
  end: number,
  cutTransition?: VideoTransition | null
): EditSession {
  const result = removeOutputRange(session.segments, session.overlays, start, end, cutTransition)
  const cutStart = start - result.overlap
  const duration = timelineDuration(result.segments)
  const usedIds = new Set(result.segments.map((segment) => segment.sourceId))
  const nextSources = session.sources.filter((source, index) => index === 0 || usedIds.has(source.id))
  const sources = nextSources.length === session.sources.length ? session.sources : nextSources
  return {
    ...session,
    sources,
    segments: result.segments,
    overlays: result.overlays,
    playhead: Math.min(cutStart, duration),
    marks: marksAfterRemoval(session.marks, cutStart, end, duration),
    focusZooms: timedRangesAfterRemoval(session.focusZooms, cutStart, end),
    ...(session.shortFramePoints === undefined ? {} : { shortFramePoints: shortFramePointsAfterRemoval(session.shortFramePoints, cutStart, end) }),
    ...(session.faceBlurs === undefined ? {} : { faceBlurs: timedRangesAfterRemoval(session.faceBlurs, cutStart, end) }),
    ...(session.videoTransitions === undefined ? {} : { videoTransitions: timedRangesAfterRemoval(session.videoTransitions, cutStart, end) }),
    selectedOverlayId: result.overlays.some((item) => item.id === session.selectedOverlayId) ? session.selectedOverlayId : null
  }
}

export function normalizeOverlay(overlay: Overlay, duration: number): Overlay {
  const overlayDuration = clamp(overlay.duration, 0.001, duration)
  const normalized = {
    ...overlay,
    start: clamp(overlay.start, 0, Math.max(0, duration - overlayDuration)),
    duration: overlayDuration
  }
  if (normalized.type === 'audio') return normalized
  const opacity = Number.isFinite(normalized.opacity) ? clamp(normalized.opacity, 0, 1) : 1
  return { ...normalized, opacity }
}

export function patchedOverlaySession(
  session: EditSession,
  id: string,
  patch: Partial<Overlay>
): EditSession {
  const duration = timelineDuration(session.segments)
  const index = session.overlays.findIndex((overlay) => overlay.id === id)
  const current = session.overlays[index]
  if (!current || isNarrationSubtitle(current)) return session
  const changed = { ...current, ...patch } as Overlay
  if (patch.duration !== undefined && patch.start === undefined) {
    changed.duration = Math.min(patch.duration, Math.max(0.001, duration - current.start))
  }
  const candidate = normalizeOverlay(changed, duration)
  if (JSON.stringify(candidate) === JSON.stringify(current)) return session
  const overlays = [...session.overlays]
  overlays[index] = candidate
  return { ...session, overlays }
}

function sanitizeSavedOverlay(overlay: Overlay, duration: number): Overlay {
  const normalized = normalizeOverlay(overlay, duration)
  if (normalized.type !== 'avatar' || !normalized.renderedVideoPath) return normalized
  const cleaned = { ...normalized }
  delete cleaned.renderedVideoPath
  return cleaned
}

function savedSnapshot(session: EditSession): SavedSessionSnapshot {
  const duration = timelineDuration(session.segments)
  return {
    canvas: session.canvas,
    sources: session.sources.map(({ id, metadata }) => ({ id, metadata })),
    segments: session.segments,
    overlays: session.overlays.map((overlay) => sanitizeSavedOverlay(overlay, duration)),
    selectedOverlayId: session.selectedOverlayId,
    playhead: session.playhead,
    marks: session.marks,
    focusZooms: session.focusZooms,
    ...(session.shortFramePoints === undefined ? {} : { shortFramePoints: session.shortFramePoints }),
    ...(session.videoTransitions === undefined ? {} : { videoTransitions: session.videoTransitions.map(fitVideoRangeTransition) }),
    ...(session.faceBlurs === undefined ? {} : { faceBlurs: session.faceBlurs })
  }
}

export function savedSession(
  session: EditSession,
  history: EditSession[] = [],
  future: EditSession[] = []
): SavedSession {
  return {
    ...savedSnapshot(session),
    history: history.slice(-50).map(savedSnapshot),
    future: future.slice(0, 50).map(savedSnapshot)
  }
}

async function restoredSession(
  saved: SavedSessionSnapshot,
  pathUrl: (path: string) => Promise<string>
): Promise<EditSession> {
  const sources = await Promise.all(saved.sources.map(async (source) => ({
    ...source,
    playbackPath: await pathUrl(source.metadata.path),
    waveform: []
  })))
  const duration = timelineDuration(saved.segments)
  const legacyInitial = saved.canvas.shortFramePosition
  const shortFramePoints = saved.shortFramePoints ?? normalizeShortFramePoints(
    legacyShortFrameMovesToPoints(
      saved.shortFrameMoves ?? [],
      legacyInitial ?? 0.5,
      legacyInitial !== undefined
    ).map((point) => ({ ...point, time: Math.min(point.time, duration) }))
  )
  const canvas = { ...saved.canvas }
  delete canvas.shortFramePosition
  const savedWithoutLegacy = { ...saved }
  delete savedWithoutLegacy.shortFrameMoves
  delete savedWithoutLegacy.shortFramePoints
  return {
    ...savedWithoutLegacy,
    selectedOverlayId: saved.overlays.some((overlay) => overlay.id === saved.selectedOverlayId && isNarrationSubtitle(overlay)) ? null : saved.selectedOverlayId,
    segments: saved.segments,
    canvas,
    sources,
    overlays: saved.overlays.map((overlay) => normalizeOverlay(overlay, duration)),
    focusZooms: saved.focusZooms ?? [],
    shortFramePoints,
    videoTransitions: saved.videoTransitions ?? [],
    ...(saved.faceBlurs === undefined ? {} : { faceBlurs: saved.faceBlurs })
  }
}

export async function restoredEditorState(saved: SavedSession): Promise<{
  session: EditSession
  history: EditSession[]
  future: EditSession[]
}> {
  const urls = new Map<string, Promise<string>>()
  const pathUrl = (path: string): Promise<string> => {
    const existing = urls.get(path)
    if (existing) return existing
    const pending = window.otc.getPathUrl(path)
    urls.set(path, pending)
    return pending
  }
  const { history: savedHistory = [], future: savedFuture = [], ...current } = saved
  const [session, history, future] = await Promise.all([
    restoredSession(current, pathUrl),
    Promise.all(savedHistory.map((snapshot) => restoredSession(snapshot, pathUrl))),
    Promise.all(savedFuture.map((snapshot) => restoredSession(snapshot, pathUrl)))
  ])
  return { session, history, future }
}
