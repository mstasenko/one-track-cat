import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { ensureAvatarAiModels, getAvatarAiStatus, loadAvatarModelManifest } from './avatar-models'
import { resolveElevatedAvatarNode, runAvatarAiWorker } from './avatar-ai-worker'
import * as exportEncoder from './export-encoder'
import * as intelDevice from './intel-device'
import { mainNarrationSpans } from './avatar-profanity'

const SOURCES_PATH = join(__dirname, '../../assets/avatar/sources.json')

describe('avatar AI models & worker', () => {
  it('loads and validates the pinned Apache-2.0/MIT avatar model manifest', async () => {
    const manifest = await loadAvatarModelManifest(SOURCES_PATH)
    expect(manifest.modelId).toBe('otc-avatar-models')
    expect(manifest.artifacts.map((a) => a.path)).toEqual([
      'vad/model.onnx',
      'ctc/model_fp16.onnx',
      'ctc/vocab.json',
      'ser/model_fp16.onnx',
      'ser/config.json',
      'speaker/model_fp16.onnx'
    ])
  })

  it('reports runtime/model status and downloads verified artifacts via custom downloader', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'otc-avatar-models-test-'))
    try {
      const payload = Buffer.from('verified-model-bytes')
      const sha256 = createHash('sha256').update(payload).digest('hex')
      const testManifest = join(dir, 'sources.json')
      await writeFile(testManifest, JSON.stringify({
        format: 1,
        modelId: 'otc-avatar-models',
        artifacts: [{
          path: 'vad/model.onnx',
          bytes: payload.length,
          sha256,
          url: 'https://example.com/vad.onnx'
        }]
      }))
      const root = join(dir, 'models')
      const before = await getAvatarAiStatus({ root, sourcesPath: testManifest, runtimePack: dir, separatorPath: join(dir, 'missing.xml') })
      expect(before.runtimeAvailable).toBe(true)
      expect(before.modelsInstalled).toBe(false)
      expect(before.missingBytes).toBe(payload.length)
      expect(before.separatorAvailable).toBe(false)

      const events: string[] = []
      await ensureAvatarAiModels(new AbortController().signal, (p) => events.push(p.phase), {
        root,
        sourcesPath: testManifest,
        downloader: async (artifacts, _signal, onProgress) => {
          for (const artifact of artifacts) {
            await writeFile(artifact.destination, payload)
            onProgress?.({
              phase: 'downloading',
              name: artifact.name,
              downloadedBytes: payload.length,
              totalBytes: payload.length,
              percent: 100,
              bytesPerSecond: 1000,
              etaSeconds: 0
            })
          }
        }
      })
      expect(events).toContain('ready')

      const after = await getAvatarAiStatus({ root, sourcesPath: testManifest, runtimePack: dir, separatorPath: join(dir, 'missing.xml') })
      expect(after.modelsInstalled).toBe(true)
      expect(after.missingBytes).toBe(0)

      const noRuntime = await getAvatarAiStatus({ root, sourcesPath: testManifest, runtimePack: null, separatorPath: join(dir, 'missing.xml') })
      expect(noRuntime.runtimeAvailable).toBe(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('runs the avatar AI worker protocol with a fake Python stub and extracts swear spans', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'otc-avatar-worker-test-'))
    try {
      await mkdir(join(dir, 'runtime', 'bin'), { recursive: true })
      const stubPython = join(dir, 'runtime', 'bin', 'python')
      await writeFile(stubPython, `#!/usr/bin/env node
const fs = require('node:fs');
const send = (msg) => fs.writeSync(1, JSON.stringify(msg) + '\\n');
send({ ready: true, hardware: 'CPU' });
const buffer = Buffer.alloc(4096);
const msg = JSON.parse(buffer.toString('utf8', 0, fs.readSync(0, buffer)));
if (msg.action !== 'analyze') process.exit(1);
send({ progress: { stage: 'Analyzing', fraction: 0.5 } });
send({
    result: {
      frameRate: 100,
      hardware: 'CPU',
      separated: false,
      mainVoice: [1000, 250, 0],
      vad: [1000, 1000, 500],
      seal: [900, 0, 0],
      open: [0, 800, 200],
      spread: [0, 200, 100],
      round: [0, 600, 100],
      hap: [400, 400, 400],
      ang: [100, 100, 100],
      sad: [0, 0, 0],
      words: [
        { start: 0.1, end: 0.4, text: 'OH' },
        { start: 0.5, end: 0.9, text: 'SHIT' }
      ]
    }
});
`, { mode: 0o755 })
      const progressStages: string[] = []
      const track = await runAvatarAiWorker({
        packDir: dir,
        modelsDir: dir,
        audioPath: join(dir, 'dummy.f32'),
        workerScript: join(dir, 'unused.py'),
        cpuOnly: true,
        onProgress: (stage) => progressStages.push(stage)
      })
      expect(progressStages).toEqual(['Analyzing'])
      expect(track.mainVoice).toEqual([1, 0.25, 0])
      const clean = { start: 0, end: 0.01, word: 'hell' }
      const muted = { start: 0.01, end: 0.03, word: 'damn' }
      expect(mainNarrationSpans([clean, muted], track)).toEqual([clean])
      expect(mainNarrationSpans([muted])).toEqual([muted])
      expect(track.vad).toEqual([1, 1, 0.5])
      expect(track.seal).toEqual([0.9, 0, 0])
      expect(track.open).toEqual([0, 0.8, 0.2])
      expect(track.swearSpans).toEqual([{ start: 0.5, end: 0.9, word: 'shit' }])

      // An exception without text, such as MemoryError(), ends the analysis although the worker stays alive.
      await writeFile(stubPython, `#!/usr/bin/env node
const fs = require('node:fs');
fs.writeSync(1, JSON.stringify({ ready: true, hardware: 'CPU' }) + '\\n');
fs.readSync(0, Buffer.alloc(4096));
fs.writeSync(1, JSON.stringify({ error: '' }) + '\\n');
setTimeout(() => undefined, 60_000);
`, { mode: 0o755 })
      await expect(runAvatarAiWorker({
        packDir: dir, modelsDir: dir, audioPath: join(dir, 'dummy.f32'), workerScript: join(dir, 'unused.py'), cpuOnly: true
      })).rejects.toThrow('Avatar AI worker failed')

      await writeFile(stubPython, '#!/usr/bin/env node\nprocess.stderr.write("boom\\n"); process.exit(2);\n', { mode: 0o755 })
      await expect(runAvatarAiWorker({
        packDir: dir,
        modelsDir: dir,
        audioPath: join(dir, 'dummy.f32'),
        workerScript: join(dir, 'unused.py'),
        cpuOnly: true
      })).rejects.toThrow(/boom/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('skips pkexec when an accessible discrete Intel GPU is present and elevates otherwise', async () => {
    const nodesSpy = vi.spyOn(exportEncoder, 'accessibleIntelDecodeDevices')
    const labelSpy = vi.spyOn(exportEncoder, 'hardwareLabelForRenderNode')
    const restrictedSpy = vi.spyOn(intelDevice, 'restrictedIntelRenderNode')
    try {
      expect(await resolveElevatedAvatarNode(true)).toBeUndefined()
      expect(nodesSpy).not.toHaveBeenCalled()

      nodesSpy.mockResolvedValue(['/dev/dri/renderD129', '/dev/dri/renderD128'])
      labelSpy.mockImplementation((node) => Promise.resolve(node === '/dev/dri/renderD129' ? 'dGPU' : 'iGPU'))
      restrictedSpy.mockResolvedValue('/dev/dri/renderD130')
      expect(await resolveElevatedAvatarNode(false)).toBeUndefined()
      expect(restrictedSpy).not.toHaveBeenCalled()

      // Only iGPU accessible while a discrete node is restricted -> still elevates.
      nodesSpy.mockResolvedValue(['/dev/dri/renderD128'])
      expect(await resolveElevatedAvatarNode(false)).toBe('/dev/dri/renderD130')
      expect(restrictedSpy).toHaveBeenCalledOnce()
    } finally {
      nodesSpy.mockRestore()
      labelSpy.mockRestore()
      restrictedSpy.mockRestore()
    }
  })
})
