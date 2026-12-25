import type { StoreApi } from 'zustand'
import type { AssetItem, AssetMetadata, Overlay, TimelineSource } from '@shared/types'
import type { EditorState } from './editor-state'
import { createSession, makeId, primarySource, timelineDuration } from './timeline'
import { insertSourceAtOutputTime } from './segment-ranges'
import { chooseVideo } from './video-picker'
import { clearAvatarRendererCache, defaultAvatarOverlay, findOverlappingAvatar } from './avatar-overlay'
import { mutation, normalizeOverlay, queueSessionWrite, restoredEditorState } from './store-session'

type ProjectActions = Pick<EditorState,
  'initialize' | 'loadVideo' | 'openShort' | 'insertVideo' | 'resetProject' | 'addAvatar' | 'addAsset' | 'addExternalMedia'>

function assetOverlay(asset: AssetItem, metadata: AssetMetadata, playhead: number, remaining: number, zIndex: number): Overlay {
  const naturalDuration = metadata.duration > 0 ? metadata.duration : 3
  const duration = Math.min(remaining, asset.type === 'image' ? 3 : naturalDuration)
  const placed = { name: asset.name, path: asset.path, start: playhead, duration, zIndex }
  if (asset.type === 'audio') return { id: makeId('audio'), type: 'audio', ...placed, volume: 1, sourceIn: 0 }
  if (asset.type === 'video') {
    return {
      id: makeId('video'), type: 'video', ...placed, x: 0.6, y: 0.06, width: 0.34, height: 0.34,
      opacity: 1, loop: false, audioEnabled: false, hasAudio: metadata.hasAudio,
      volume: 1, sourceIn: 0, sourceDuration: naturalDuration
    }
  }
  const frame = { x: 0.62, y: 0.08, width: 0.3, height: 0.3, opacity: 1 }
  if (asset.type === 'gif') {
    return { id: makeId('gif'), type: 'gif', ...placed, playbackPath: metadata.playbackPath, ...frame, sourceIn: 0, sourceDuration: naturalDuration }
  }
  return { id: makeId('image'), type: 'image', ...placed, ...frame }
}

/**
 * The actions that wait on the main process. Opening, inserting a video or resetting starts a new project generation, so
 * an answer that arrives for the previous project (a probe, the saved session, avatar defaults) is dropped.
 * loadWaveform is shared with Undo and Redo, which can bring back a source whose waveform was never loaded.
 */
export function projectActions(set: StoreApi<EditorState>['setState'], get: StoreApi<EditorState>['getState']): {
  actions: ProjectActions
  loadWaveform: (source: TimelineSource) => void
} {
  let projectGeneration = 0

  const patchSource = (id: string, patch: Partial<TimelineSource>): void => set((state) => state.session ? {
    session: {
      ...state.session,
      sources: state.session.sources.map((source) => source.id === id ? { ...source, ...patch } : source)
    }
  } : state)

  const loadWaveform = (source: TimelineSource): void => {
    if (!source.metadata.hasAudio || source.waveform.length > 0) return
    void window.otc.waveform(source.metadata.path)
      .then((waveform) => patchSource(source.id, { waveform }))
      .catch(() => undefined)
  }

  const actions: ProjectActions = {
    async initialize() {
      if (get().initialized) return
      const generation = projectGeneration
      try {
        const [gpu, assets, saved] = await Promise.all([
          window.otc.getGpuDiagnostics(),
          window.otc.scanAssets(),
          window.otc.loadSession()
        ])
        const restored = saved && 'sources' in saved ? await restoredEditorState(saved) : null
        const restoreProject = generation === projectGeneration
        set({
          gpu,
          assets,
          initialized: true,
          ...(restoreProject
            ? { session: restored?.session ?? null, keptProject: saved !== null && !restored,
                history: restored?.history ?? [], future: restored?.future ?? [],
                ...(saved?.restoreNotice ? { error: saved.restoreNotice } : {}) }
            : {})
        })
        if (restoreProject) restored?.session.sources.forEach(loadWaveform)
      } catch {
        set({ initialized: true, error: 'OneTrackCat could not finish starting. Close it and try again.' })
      }
    },
    async loadVideo(providedPath, short = false) {
      let generation = projectGeneration
      try {
        const path = providedPath ?? await chooseVideo()
        if (!path) return
        generation = ++projectGeneration
        set({ busy: 'Opening video…', error: null })
        const [metadata, url] = await Promise.all([
          window.otc.probe(path),
          window.otc.getPathUrl(path)
        ])
        if (generation !== projectGeneration) return
        await window.otc.clearFaceCache()
        clearAvatarRendererCache()
        if (generation !== projectGeneration) return
        const session = createSession(metadata, short)
        const source = primarySource(session)
        source.playbackPath = url
        set({ session, history: [], future: [], gesture: null, busy: null })
        loadWaveform(source)
      } catch {
        if (generation === projectGeneration) {
          set({ busy: null, error: 'OneTrackCat could not open this video. Try another file.' })
        }
      }
    },
    async openShort() {
      await get().loadVideo(undefined, true)
    },
    async insertVideo(transitions = {}) {
      const generation = projectGeneration
      try {
        const path = await chooseVideo()
        if (!path || !get().session || generation !== projectGeneration) return
        set({ busy: 'Inserting video…', error: null })
        const [metadata, playbackPath] = await Promise.all([
          window.otc.probe(path),
          window.otc.getPathUrl(path)
        ])
        const sourceId = makeId('source')
        const source: TimelineSource = { id: sourceId, metadata, playbackPath, waveform: [] }
        if (generation !== projectGeneration) return
        set((state) => {
          if (!state.session) return { busy: null }
          return {
            ...mutation(state, (session) => insertSourceAtOutputTime(
              session,
              source,
              session.playhead,
              transitions
            )),
            busy: null
          }
        })
        loadWaveform(source)
      } catch {
        if (generation === projectGeneration) {
          set({ busy: null, error: 'OneTrackCat could not insert this video. Try another file.' })
        }
      }
    },
    async resetProject() {
      const generation = ++projectGeneration
      try {
        await queueSessionWrite(async () => {
          await window.otc.resetSession()
          clearAvatarRendererCache()
          if (generation === projectGeneration) {
            set({ session: null, keptProject: false, history: [], future: [], gesture: null, job: null, busy: null, error: null })
          }
        })
      } catch {
        if (generation === projectGeneration) set({ error: 'OneTrackCat could not reset this project. Try again.' })
      }
    },
    async addAvatar() {
      const current = get().session
      if (!current || findOverlappingAvatar(current)) return
      const generation = projectGeneration
      try {
        const defaults = await window.otc.avatar?.defaults()
        if (!defaults || generation !== projectGeneration) return
        set((state) => !state.session || findOverlappingAvatar(state.session) ? state : mutation(state, (session) => {
          const overlay = normalizeOverlay(defaultAvatarOverlay(session, defaults.photoPath), timelineDuration(session.segments))
          return { ...session, overlays: [...session.overlays, overlay], selectedOverlayId: overlay.id }
        }))
      } catch {
        if (generation === projectGeneration) set({ error: 'OneTrackCat could not add the 3D cat avatar.' })
      }
    },
    async addAsset(asset) {
      const session = get().session
      if (!session) return
      const generation = projectGeneration
      try {
        const metadata = await window.otc.probeAsset(asset.path)
        if (generation !== projectGeneration) return
        const remaining = Math.max(0.1, timelineDuration(session.segments) - session.playhead)
        const overlay = assetOverlay(asset, metadata, session.playhead, remaining, session.overlays.length + 1)
        set((state) => mutation(state, (current) => {
          const added = normalizeOverlay(overlay, timelineDuration(current.segments))
          return {
            ...current,
            overlays: [...current.overlays, added],
            selectedOverlayId: added.id
          }
        }))
      } catch {
        if (generation === projectGeneration) set({ error: 'OneTrackCat could not add this item. Try another file.' })
      }
    },
    async addExternalMedia() {
      const generation = projectGeneration
      try {
        const selection = await window.otc.openMedia()
        if (!selection || generation !== projectGeneration) return
        await get().addAsset({
          type: selection.type,
          name: selection.name,
          path: selection.path
        })
      } catch {
        if (generation === projectGeneration) set({ error: 'OneTrackCat could not add this item. Try another file.' })
      }
    }
  }
  return { actions, loadWaveform }
}
