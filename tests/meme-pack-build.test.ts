import { spawnSync } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

let root = ''
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

// A copy of the builder in its own project root, so dist/ is the test's.
function project(): string {
  root = mkdtempSync(join(tmpdir(), 'otc-meme-build-'))
  mkdirSync(join(root, 'scripts'))
  for (const name of ['build-meme-pack.mjs', 'meme-catalog.mjs']) copyFileSync(resolve('scripts', name), join(root, 'scripts', name))
  symlinkSync(resolve('node_modules'), join(root, 'node_modules'))
  mkdirSync(join(root, 'dist'))
  return root
}

function build(preload?: string): number | null {
  const args = [...(preload ? ['--import', preload] : []), join(root, 'scripts/build-meme-pack.mjs'), '--quiet']
  return spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' }).status
}

describe('meme pack builder', () => {
  it('keeps the existing pack when a download fails', () => {
    project()
    mkdirSync(join(root, 'dist/meme-pack'))
    writeFileSync(join(root, 'dist/meme-pack/manifest.json'), '{}\n')
    const offline = join(root, 'offline.mjs')
    writeFileSync(offline, "globalThis.fetch = () => Promise.reject(new Error('offline'))\n")
    expect(build(offline)).not.toBe(0)
    expect(existsSync(join(root, 'dist/meme-pack/manifest.json'))).toBe(true)
  })

  it.skipIf(!existsSync('dist/media-cache'))('writes an archive that only its owner can change', () => {
    project()
    cpSync(resolve('dist/media-cache'), join(root, 'dist/media-cache'), { recursive: true })
    expect(build()).toBe(0)
    expect(statSync(join(root, 'dist/otc-media-pack.zip')).mode & 0o777).toBe(0o644)
  }, 120_000)
})
