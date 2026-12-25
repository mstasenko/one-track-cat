import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { BUILTIN_TILLY_ID, isBuiltinAvatarPhoto, type AvatarOverlay } from '../avatar-types'
import type { LoadedSession, MediaMetadata, Overlay, SavedSession, SavedSessionSnapshot } from '../types'
import { categoryFor } from './assets'
import { createProxy, probeAsset, probeMedia } from './media'
import type { SessionPathRegistry } from './path-registry'
import { loadSessionFile } from './session-state'
import { parseSavedSession } from './validation'

/** Copies a saved project that cannot be restored whole, before the next save replaces the only copy. */
async function keepUnrestored(path: string): Promise<string | undefined> {
  try {
    const key = createHash('sha256').update(await readFile(path)).digest('hex').slice(0, 12)
    const copy = join(dirname(path), `editor-state.unrestored-${key}.json`)
    await copyFile(path, copy, constants.COPYFILE_EXCL).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    })
    return copy
  } catch {
    return undefined
  }
}

/** What the current project lost on restore; undo entries drop silently instead. */
interface RestoreLosses {
  files: string[]
  portraits: string[]
}

async function unrestorable(path: string): Promise<LoadedSession> {
  // Nothing to open, so the editor starts empty: say so, and where the copy is, before the next save replaces the file.
  const copy = await keepUnrestored(path)
  return { restoreNotice: 'OneTrackCat could not restore the saved project: its video is missing or the project file is unreadable.' +
    (copy ? ` The project as saved is kept in ${copy}.` : '') }
}

/** Reauthorizes every file of the saved project and refreshes its metadata. */
export async function restoreSavedSession(path: string, paths: SessionPathRegistry): Promise<LoadedSession | null> {
  let saved: SavedSession | null
  try {
    saved = await loadSessionFile(path)
  } catch {
    return unrestorable(path)
  }
  if (!saved) return null
  try {
    const metadata = new Map<string, Promise<MediaMetadata>>()
    const gifPlaybackPaths = new Map<string, Promise<string | undefined>>()
    const lost: RestoreLosses = { files: [], portraits: [] }
    const session = await refreshSavedSnapshot(saved, paths, metadata, gifPlaybackPaths, lost)
    const [history, future] = await Promise.all([
      refreshSessionStack(saved.history, paths, metadata, gifPlaybackPaths),
      refreshSessionStack(saved.future, paths, metadata, gifPlaybackPaths)
    ])
    const restored = parseSavedSession({ ...session, history, future })
    if (!lost.files.length && !lost.portraits.length) return restored
    const copy = await keepUnrestored(path)
    const notice = [
      lost.files.length ? `Missing files were left out of the project: ${lost.files.join(', ')}.` : '',
      lost.portraits.length ? `Tilly stands in for portraits that were not found: ${lost.portraits.join(', ')}.` : '',
      copy ? `The project as saved is kept in ${copy}.` : ''
    ]
    return { ...restored, restoreNotice: notice.filter(Boolean).join(' ') }
  } catch {
    return unrestorable(path)
  }
}

async function refreshSavedSnapshot(
  snapshot: SavedSessionSnapshot,
  paths: SessionPathRegistry,
  metadata: Map<string, Promise<MediaMetadata>>,
  gifPlaybackPaths: Map<string, Promise<string | undefined>>,
  lost?: RestoreLosses
): Promise<SavedSessionSnapshot> {
  const sources = await Promise.all(snapshot.sources.map(async (source) => {
    let refreshed = metadata.get(source.metadata.path)
    if (!refreshed) {
      refreshed = paths.allowRead(source.metadata.path).then(probeMedia)
      metadata.set(source.metadata.path, refreshed)
    }
    return { id: source.id, metadata: await refreshed }
  }))
  const overlays = await Promise.all(snapshot.overlays.map(async (overlay): Promise<Overlay | null> => {
    if (overlay.type === 'text') return overlay
    // The current project drops an overlay whose file is gone and names it; an undo entry is dropped whole instead.
    if (lost) {
      return refreshOverlay(overlay, paths, gifPlaybackPaths, lost).catch(() => {
        lost.files.push(overlay.name)
        return null
      })
    }
    return refreshOverlay(overlay, paths, gifPlaybackPaths)
  }))
  return { ...snapshot, sources, overlays: overlays.filter((overlay) => overlay !== null) }
}

async function refreshOverlay(
  overlay: Exclude<Overlay, { type: 'text' }>,
  paths: SessionPathRegistry,
  gifPlaybackPaths: Map<string, Promise<string | undefined>>,
  lost?: RestoreLosses
): Promise<Overlay> {
  if (overlay.type === 'avatar') return refreshAvatarOverlay(overlay, paths, lost)
  const path = await paths.allowRead(overlay.path)
  if (overlay.type !== 'gif') return { ...overlay, path }
  let playbackPath = gifPlaybackPaths.get(path)
  if (!playbackPath) {
    playbackPath = trustedAssetMetadata(path, paths).then((item) => item.playbackPath)
    gifPlaybackPaths.set(path, playbackPath)
  }
  return { ...overlay, path, playbackPath: await playbackPath }
}

/** A file in a vanished AppImage mount is the bundled tilly.jpg that older versions saved by path, never a user's portrait. */
const appImageMount = /\/\.mount_[^/]+\//

async function refreshAvatarOverlay(overlay: AvatarOverlay, paths: SessionPathRegistry, lost?: RestoreLosses): Promise<AvatarOverlay> {
  const cleaned = { ...overlay }
  delete cleaned.renderedVideoPath
  if (isBuiltinAvatarPhoto(overlay.path)) return { ...cleaned, path: BUILTIN_TILLY_ID }
  // Tilly stands in so the project opens (an unreadable path cannot be authorized for preview or export). The next save
  // drops the custom path, so the notice names it and the kept copy holds it until the drive is back.
  const path = await paths.allowRead(overlay.path).catch(() => {
    if (!appImageMount.test(overlay.path)) lost?.portraits.push(overlay.path)
    return BUILTIN_TILLY_ID
  })
  return { ...cleaned, path }
}

async function refreshSessionStack(
  snapshots: SavedSessionSnapshot[] | undefined,
  paths: SessionPathRegistry,
  metadata: Map<string, Promise<MediaMetadata>>,
  gifPlaybackPaths: Map<string, Promise<string | undefined>>
): Promise<SavedSessionSnapshot[]> {
  const restored = await Promise.all((snapshots ?? []).map(async (snapshot) => {
    try {
      return await refreshSavedSnapshot(snapshot, paths, metadata, gifPlaybackPaths)
    } catch {
      // A missing file used only by an old undo entry must not hide the current project.
      return null
    }
  }))
  return restored.filter((snapshot): snapshot is SavedSessionSnapshot => snapshot !== null)
}

export async function trustedAssetMetadata(path: string, paths: SessionPathRegistry): Promise<Awaited<ReturnType<typeof probeAsset>>> {
  const metadata = await probeAsset(path)
  if (categoryFor(path) !== 'gif') return metadata
  const proxyPath = await createProxy(await probeMedia(path))
  return { ...metadata, playbackPath: await paths.allowRead(proxyPath) }
}
