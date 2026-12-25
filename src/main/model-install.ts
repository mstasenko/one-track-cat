import { statfs } from 'node:fs/promises'
import { downloadModelManifest, missingModelArtifactBytes, modelManifestArtifacts, type ModelArtifactDownloader,
  type ModelDownloadProgressCallback, type ModelManifest } from './model-download'

export interface ModelInstallOptions {
  /** Bytes the caller writes besides the downloads, such as assembled or prepared models. */
  extraBytes?: number
  /** Free space kept beyond everything written. */
  reserveBytes: number
  spaceError: (requiredBytes: number) => string
  onProgress?: ModelDownloadProgressCallback
  downloader?: ModelArtifactDownloader
}

/**
 * Download what `manifest` is missing under `root`, after checking that the missing bytes, `extraBytes` and
 * `reserveBytes` are free there. Nothing to write needs no space check. Returns the bytes that were missing.
 */
export async function installModelManifest(manifest: ModelManifest, root: string, signal: AbortSignal,
  options: ModelInstallOptions): Promise<number> {
  // A manifest filtered down to nothing (all of its files assembled already) has nothing to download.
  const artifacts = manifest.artifacts.length ? modelManifestArtifacts(manifest, root) : []
  const missing = await missingModelArtifactBytes(artifacts, signal)
  const written = missing + (options.extraBytes ?? 0)
  if (written > 0) {
    const required = written + options.reserveBytes
    const disk = await statfs(root, { bigint: true })
    if (disk.bavail * disk.bsize < BigInt(required)) throw new Error(options.spaceError(required))
  }
  if (missing > 0) await downloadModelManifest(manifest, root, signal, options.onProgress, options.downloader)
  return missing
}
