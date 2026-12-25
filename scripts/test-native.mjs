import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { availableParallelism } from 'node:os'

// Native math tests, the Python worker contracts and the Flash source catalog: no OpenVINO SDK, pack build or GPU. The workers run on the voice
// pack's interpreter, so its numpy, SciPy and soundfile are used when the pack is installed.
const jobs = String(Math.max(1, availableParallelism() - 1))
const python = existsSync('dist/voice-pack/runtime/bin/python') ? 'dist/voice-pack/runtime/bin/python' : 'python3'
const run = (command, args, stdio = 'inherit') => spawnSync(command, args, { stdio, encoding: 'utf8' })
let passed = 0
let failed = 0

for (const [project, option] of [['face-blur', 'FACE_BLUR_MATH_ONLY'], ['upscale', 'UPSCALE_MATH_ONLY']]) {
  const build = `dist/native-tests/${project}`
  if (run('cmake', ['-S', `native/${project}`, '-B', build, `-D${option}=ON`, '-DCMAKE_BUILD_TYPE=Release'], ['inherit', 'ignore', 'inherit']).status !== 0
    || run('cmake', ['--build', build, '--parallel', jobs], ['inherit', 'ignore', 'inherit']).status !== 0) {
    failed += 1
    continue
  }
  const tests = run('ctest', ['--test-dir', build, '--output-on-failure', '--parallel', jobs], 'pipe')
  process.stdout.write(tests.stdout)
  process.stderr.write(tests.stderr)
  const summary = /(?:(\d+) tests failed |passed )out of (\d+)/.exec(tests.stdout)
  if (!summary) failed += 1
  else {
    const failCount = Number(summary[1] ?? 0)
    failed += failCount || (tests.status === 0 ? 0 : 1)
    passed += Number(summary[2]) - failCount
  }
}

// The Python suites print their own result lines. The pack interpreter ignores PYTHONPATH, so put scripts/ on the path here.
const pythonSuites = ['avatar_ai_worker', 'avatar_speaker', 'narration_vad', 'narration_voice', 'narration_worker', 'narration_separator',
  'worker_errors', 'flash_model_sources']
for (const suite of pythonSuites.map((name) => `test_${name}`)) {
  // TorchAudio comparisons qualify conversion only; the runtime DSP contracts use no models.
  const selected = suite === 'test_narration_separator' ? ['SeparatorDSPTests'] : []
  const code = `import runpy, sys; sys.path.insert(0, 'scripts'); sys.argv[1:] = ${JSON.stringify(selected)}; ` +
    `runpy.run_path('scripts/${suite}.py', run_name='__main__')`
  if (run(python, ['-B', '-c', code]).status !== 0) process.exitCode = 1
}
process.stdout.write(`Results: ${passed} passed, ${failed} failed, 0 skipped\n`)
if (failed) process.exitCode = 1
