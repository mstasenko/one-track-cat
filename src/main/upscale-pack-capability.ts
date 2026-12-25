import { lstat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { cancelled, isAborted, runPackWorker, type UpscalePackWorker } from './upscale-pack-worker'

const nativeResolutionCapability = 'native-resolution'
const maxCachedEntries = 32
const capabilityCache = new Map<string, boolean>()

async function runtimeBinaryIdentity(executable: string): Promise<string | undefined> {
  try {
    const files = [executable, join(dirname(executable), 'otc-upscale.bin')]
    const identities: string[][] = []
    for (const path of files) {
      const info = await lstat(path, { bigint: true })
      if (!info.isFile()) return undefined
      identities.push([path, info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].map(String))
    }
    return JSON.stringify(identities)
  } catch {
    return undefined
  }
}

export async function verifyNativeResolutionCapability(
  executable: string,
  worker?: UpscalePackWorker,
  signal = new AbortController().signal
): Promise<boolean> {
  if (isAborted(signal)) throw cancelled()
  const before = worker ? undefined : await runtimeBinaryIdentity(executable)
  if (isAborted(signal)) throw cancelled()
  if (!worker) {
    if (!before) return false
    const cached = capabilityCache.get(before)
    if (cached !== undefined) return cached
  }
  let supported: boolean
  try {
    await (worker ?? runPackWorker)(executable, ['--verify-capability', nativeResolutionCapability], signal)
    supported = true
  } catch (error) {
    if (isAborted(signal) || error instanceof Error && error.name === 'AbortError') throw error
    supported = false
  }
  if (worker || !before) return supported
  const after = await runtimeBinaryIdentity(executable)
  if (isAborted(signal)) throw cancelled()
  if (after !== before) return false
  if (capabilityCache.size >= maxCachedEntries) capabilityCache.clear()
  capabilityCache.set(before, supported)
  return supported
}
