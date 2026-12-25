import { execFileSync } from 'node:child_process'
import { compileRuntimeBytecode, shippedSitePackage } from './voice-pack-runtime.mjs'
import { createHash } from 'node:crypto'
import { access, chmod, copyFile, cp, mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { voicePackLayout, voicePackManifest } from './voice-pack-layout.mjs'

// Package a qualified torch-free environment, never the conversion environment
// or its weights. Building in a new directory also leaves the dev pack untouched.
const cache = resolve(process.argv[2] ?? 'dist/voice-release-validation/cache')
const output = resolve(process.argv[3] ?? 'dist/voice-pack-release')
const archive = resolve(process.argv[4] ?? 'release/otc-voice-pack.zip')
if (!output.startsWith(resolve('dist') + sep)) throw new Error('Voice pack output must be a child of dist/')
const sourcePython = join(cache, 'venv/bin/python')
const helper = join(cache, 'voxcpm2_tts_helper.py')
if (createHash('sha256').update(await readFile(helper)).digest('hex') !== '8dcaf5e9964f876921d24362fea2e2db7117a6facfcaa2c0082cc4600d2d243f') {
  throw new Error('VoxCPM adapter does not match the reviewed revision')
}
// These contracts use fake models: no downloads or GPU access. The voice test checks the adapter that is packed below.
const testEnv = { ...process.env, otc_VOICE_ADAPTER: helper }
for (const test of ['test_narration_vad.py', 'test_narration_voice.py', 'test_narration_worker.py', 'test_narration_separator.py']) {
  // TorchAudio comparisons qualify conversion only; the runtime DSP contracts use no models.
  const selected = test === 'test_narration_separator.py' ? ['SeparatorDSPTests'] : []
  execFileSync(sourcePython, ['-B', join('scripts', test), ...selected], { stdio: 'inherit', env: testEnv })
}
const layout = voicePackLayout(sourcePython)
const packages = join(cache, `venv/lib/python${layout.version}/site-packages`)
for (const name of ['torch', 'nncf', 'transformers', 'vllm']) {
  if (await access(join(packages, name)).then(() => true, () => false)) throw new Error(`Build environment contains ${name}`)
}
await mkdir(output) // Refuse to merge into a stale or occupied build.
const pack = join(output, 'voice-pack')
const runtime = join(pack, 'runtime')
await mkdir(join(runtime, 'bin'), { recursive: true })
await mkdir(join(runtime, 'lib'), { recursive: true })
await copyFile(await realpath(sourcePython), join(runtime, 'bin/python'))
await chmod(join(runtime, 'bin/python'), 0o755)
// setup-python interpreters need their shared library; never retain its toolcache RPATH.
if (layout.library?.includes('.so')) {
  const library = await realpath(join(layout.libdir, layout.library))
  await copyFile(library, join(runtime, 'lib', basename(library)))
}
execFileSync('patchelf', ['--set-rpath', '$ORIGIN/../lib', join(runtime, 'bin/python')])
const excluded = new Set(['__pycache__', 'site-packages', 'test', 'tests', 'ensurepip', 'idlelib', 'tkinter'])
const filter = (path) => !path.split(sep).some((part) => excluded.has(part))
await cp(layout.stdlib, join(runtime, `lib/python${layout.version}`), { recursive: true, dereference: true, filter })
await cp(packages, join(runtime, `lib/python${layout.version}/site-packages`), { recursive: true, dereference: true, filter: shippedSitePackage })
// Debian's site.py otherwise uses dist-packages, while venv wheels use
// site-packages. Pin relative import roots; never borrow host/user packages.
await writeFile(join(runtime, 'bin/python._pth'), [
  '../..', `../lib/python${layout.version}`, `../lib/python${layout.version}/lib-dynload`,
  `../lib/python${layout.version}/site-packages`, 'import site', ''
].join('\n'))
compileRuntimeBytecode(join(runtime, 'bin/python'), join(runtime, 'lib'))
// What voice-pack-runtime.mjs leaves out must stay out and its bytecode load, in the build and in the extracted archive.
const runtimeCheck = 'import importlib.util,os; assert importlib.util.find_spec("openvino_telemetry") is None; ' +
  'assert os.path.isfile(importlib.util.find_spec("numpy").cached)'
execFileSync(join(runtime, 'bin/python'), ['-I', '-B', '-c', runtimeCheck], { cwd: '/', stdio: 'inherit' })
for (const name of ['narration_worker.py', 'narration_separator.py', 'narration_voice.py', 'narration_vad.py', 'avatar_speaker.py', 'avatar_ov_gpu.py']) {
  await copyFile(join('scripts', name), join(pack, name))
}
await copyFile(helper, join(pack, 'voxcpm2_tts_helper.py'))
await copyFile('assets/voice/sources.json', join(pack, 'sources.json'))
await copyFile('assets/voice/NOTICE.md', join(pack, 'NOTICE.md'))
await copyFile(join(cache, 'runtime-provenance.json'), join(pack, 'runtime-provenance.json'))
await mkdir(join(pack, 'licenses'))
await copyFile('assets/voice/LICENSE-Whisper-MIT.txt', join(pack, 'licenses/Whisper.txt'))
await copyFile('assets/voice/LICENSE-Silero-VAD-MIT.txt', join(pack, 'licenses', 'Silero-VAD.txt'))
for (const [name, source] of Object.entries({ VoxCPM: join(cache, 'VoxCPM/LICENSE'),
  ClearerVoice: join(cache, 'ClearerVoice-Studio/LICENSE'), Python: join(cache, 'Python-LICENSE.txt') })) {
  await copyFile(source, join(pack, 'licenses', `${name}.txt`))
}
// -I, a different cwd, and no venv config prove this runtime relocates without
// PYTHONHOME/PYTHONPATH or the builder's system-installed Python packages.
execFileSync(join(runtime, 'bin/python'), ['-I', '-B', '-c',
  'import importlib.util,openvino,openvino_genai,numpy,scipy,soundfile,librosa,narration_worker; assert importlib.util.find_spec("torch") is None'
], { cwd: '/', stdio: 'inherit' })
await writeFile(join(pack, 'manifest.json'), voicePackManifest(layout))
await mkdir(dirname(archive), { recursive: true })
if (await access(archive).then(() => true, () => false)) throw new Error('Voice pack archive already exists; choose a new archive path')
execFileSync('zip', ['-q', '-r', archive, 'voice-pack'], { cwd: output, stdio: 'inherit' })
// Verify the shipped ZIP after extraction, not just the pre-archive build directory.
const extracted = join(output, 'extracted')
await mkdir(extracted)
execFileSync('unzip', ['-q', archive, '-d', extracted])
execFileSync(join(extracted, 'voice-pack/runtime/bin/python'), ['-I', '-B', '-c',
  'import importlib.util,openvino,openvino_genai,numpy,scipy,soundfile,librosa,narration_worker; assert importlib.util.find_spec("torch") is None'
], { cwd: '/', stdio: 'inherit' })
execFileSync(join(extracted, 'voice-pack/runtime/bin/python'), ['-I', '-B', '-c', runtimeCheck], { cwd: '/', stdio: 'inherit' })
await rm(extracted, { recursive: true })
console.log(`Created ${archive} (${(await stat(archive)).size} bytes); no model weights included.`)
