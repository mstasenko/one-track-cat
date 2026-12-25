import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { requireUpscalePack, upscalePackStatus } from './upscale-pack'
import { verifyNativeResolutionCapability } from './upscale-pack-capability'

const tempDirs: string[] = []

async function makePack(
  extraManifest: Record<string, unknown>,
  script = '#!/bin/sh\n'
): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'otc-pack-cap-'))
  tempDirs.push(dir)
  await writeFile(join(dir, 'manifest.json'), JSON.stringify({
    format: 2,
    model: 'flashvsr-plus-rife-v4.25-v5',
    openvino: '2026.5.1-23908-ab249a03430',
    modes: ['turbo', 'base'],
    ...extraManifest
  }))
  for (const exec of ['otc-upscale', 'otc-upscale.bin']) {
    await writeFile(join(dir, exec), script)
    await chmod(join(dir, exec), 0o755)
  }
  for (const file of ['rife.xml', 'rife.bin', 'rife_warp.xml', 'rife_warp.cl']) {
    await writeFile(join(dir, file), 'stub')
  }
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) await rm(dir, { recursive: true, force: true })
  }
})

describe('upscale-pack nativeResolution capability gate (B4)', () => {
  it('treats an older format-2 manifest without nativeResolution as compatible with RIFE only, not native zooms', async () => {
    const oldDir = await makePack({})
    expect(await upscalePackStatus({ directory: oldDir, spatial: false })).toEqual({
      available: true, message: '', nativeResolution: false
    })
    const rifePack = await requireUpscalePack({ directory: oldDir, spatial: false })
    expect(rifePack.nativeResolution).toBe(false)
    await expect(requireUpscalePack({ directory: oldDir, spatial: false, nativeResolution: true }))
      .rejects.toThrow(/updated Upscale pack/)
  })

  it('admits nativeResolution packs only when the worker binary passes --verify-capability', async () => {
    const passScript = '#!/bin/sh\n[ "$1" = "--verify-capability" ] && [ "$2" = "native-resolution" ]\n'
    const newDir = await makePack({ nativeResolution: true }, passScript)
    expect(await upscalePackStatus({ directory: newDir, spatial: false })).toEqual({
      available: true, message: '', nativeResolution: true
    })
    const pack = await requireUpscalePack({ directory: newDir, spatial: false, nativeResolution: true })
    expect(pack.nativeResolution).toBe(true)
    expect(await verifyNativeResolutionCapability(join(newDir, 'otc-upscale'))).toBe(true)

    const staleDir = await makePack({ nativeResolution: true }, '#!/bin/sh\nexit 1\n')
    expect(await upscalePackStatus({ directory: staleDir, spatial: false })).toEqual({
      available: true, message: '', nativeResolution: false
    })
    await expect(requireUpscalePack({ directory: staleDir, spatial: false, nativeResolution: true }))
      .rejects.toThrow(/updated Upscale pack/)
  })

  it('handles missing binaries and propagates cancellation in capability checks', async () => {
    const dir = await makePack({ nativeResolution: true })
    expect(await verifyNativeResolutionCapability(join(dir, 'missing-exe'))).toBe(false)
    const aborted = new AbortController()
    aborted.abort()
    await expect(verifyNativeResolutionCapability(join(dir, 'otc-upscale'), undefined, aborted.signal))
      .rejects.toMatchObject({ name: 'AbortError' })
    const abortError = Object.assign(new Error('cancelled'), { name: 'AbortError' })
    await expect(verifyNativeResolutionCapability(join(dir, 'otc-upscale'), () => Promise.reject(abortError)))
      .rejects.toMatchObject({ name: 'AbortError' })
    expect(await verifyNativeResolutionCapability(join(dir, 'otc-upscale'), () => Promise.resolve())).toBe(true)
  })
})
