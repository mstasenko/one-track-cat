import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const { compileRuntimeBytecode, shippedSitePackage } = createRequire(import.meta.url)('../scripts/voice-pack-runtime.mjs') as {
  compileRuntimeBytecode: (python: string, library: string) => void
  shippedSitePackage: (path: string) => boolean
}
let root = ''
afterEach(() => { if (root) rmSync(root, { recursive: true, force: true }) })

describe('voice pack runtime', () => {
  it('leaves out OpenVINO telemetry and stale bytecode but keeps the stub that replaces it', () => {
    const packages = '/cache/venv/lib/python3.14/site-packages'
    for (const path of ['openvino_telemetry', 'openvino_telemetry/backend/backend_ga4.py', 'openvino_telemetry-2025.2.0.dist-info/RECORD',
      'numpy/__pycache__/__init__.cpython-314.pyc']) expect(shippedSitePackage(join(packages, path))).toBe(false)
    for (const path of ['openvino/tools/ovc/telemetry_stub.py', 'openvino/tools/ovc/telemetry_utils.py', 'openvino_genai/__init__.py',
      'numpy/__init__.py']) expect(shippedSitePackage(join(packages, path))).toBe(true)
  })

  it('compiles the library to unchecked bytecode and leaves the worker scripts as source', () => {
    root = mkdtempSync(join(tmpdir(), 'otc-voice-bytecode-'))
    const library = join(root, 'runtime/lib/python3/site-packages')
    mkdirSync(join(library, 'numpy'), { recursive: true })
    writeFileSync(join(library, 'numpy/__init__.py'), 'value = 1\n')
    writeFileSync(join(root, 'narration_worker.py'), 'import numpy\n')
    compileRuntimeBytecode('python3', join(root, 'runtime/lib'))
    const cache = join(library, 'numpy/__pycache__')
    const [compiled, ...others] = readdirSync(cache)
    expect(others).toEqual([])
    // PEP 552 flags: bit 0 hash-based, bit 1 check the source. Unchecked survives the new file times of an extracted archive.
    expect(readFileSync(join(cache, compiled ?? '')).readUInt32LE(4)).toBe(1)
    expect(readdirSync(root).sort()).toEqual(['narration_worker.py', 'runtime'])
    // Python loads it without reading the source again: an edited source is not noticed, so packs are replaced whole.
    writeFileSync(join(library, 'numpy/__init__.py'), 'value = 2\n')
    const code = 'import sys; sys.path.insert(0, sys.argv[1]); import numpy; print(numpy.value)'
    expect(execFileSync('python3', ['-I', '-B', '-c', code, library], { encoding: 'utf8' }).trim()).toBe('1')
  })
})
