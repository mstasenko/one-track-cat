import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

interface Layout { version: string, openvino: string }
const { voicePackLayout, voicePackManifest } = createRequire(import.meta.url)('../scripts/voice-pack-layout.mjs') as {
  voicePackLayout: (python: string) => Layout
  voicePackManifest: (layout: Layout) => string
}
let root = ''
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

describe('voice pack layout', () => {
  it('records the OpenVINO version installed for the build interpreter', () => {
    root = mkdtempSync(join(tmpdir(), 'otc-voice-layout-'))
    // A bare venv with only package metadata: what importlib.metadata reads, without the package itself.
    execFileSync('python3', ['-m', 'venv', '--without-pip', join(root, 'venv')])
    const python = join(root, 'venv/bin/python')
    const site = execFileSync(python, ['-I', '-c', 'import sysconfig; print(sysconfig.get_path("purelib"))'], { encoding: 'utf8' }).trim()
    mkdirSync(join(site, 'openvino-9.8.7.dist-info'))
    writeFileSync(join(site, 'openvino-9.8.7.dist-info/METADATA'), 'Metadata-Version: 2.1\nName: openvino\nVersion: 9.8.7\n')
    const layout = voicePackLayout(python)
    expect(layout.openvino).toBe('9.8.7')
    expect(JSON.parse(voicePackManifest(layout))).toMatchObject({ python: layout.version, openvino: '9.8.7' })
  })
})
