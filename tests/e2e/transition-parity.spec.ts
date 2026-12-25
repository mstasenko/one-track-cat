import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { build, type Rollup } from 'vite'
import { creativeTransitionFilters } from '../../src/creative-transitions'
import { runnerTransitions } from '../../src/transitions/catalog'
import { dismissHardwareWarningIfNeeded, e2eEnvironment, ffmpeg, main } from './support'

interface ParityResult {
  previewExportMean: number
  previewExportOutliers: number
  midDifference: number
  forward: boolean
  endpointsExact: boolean
  exportMs: number
}

// One test per runner entry, no per-entry code: the preview path and the export path (YUV planes in, NV12 out) draw the
// same pictures in the app's own WebGL2 (software GL in this suite); the preview converted to NV12 must equal the
// export, and the export path is timed at 1280x720.
let app: ElectronApplication
let page: Page

test.beforeAll(async () => {
  const output = await build({
    configFile: false, logLevel: 'error',
    resolve: { alias: { '@shared': resolve(import.meta.dirname, '../../src') } },
    build: { write: false, minify: false, lib: { entry: resolve(import.meta.dirname, 'transition-parity-page.ts'), formats: ['iife'], name: 'otcParity' } }
  }) as Rollup.RollupOutput[]
  const code = output[0]?.output[0]?.code
  if (!code) throw new Error('parity page did not build')
  app = await electron.launch({ args: [main], env: e2eEnvironment() })
  page = await app.firstWindow()
  await dismissHardwareWarningIfNeeded(page)
  // Evaluated through the debugger protocol, which the page's script policy does not govern.
  await page.evaluate(code)
})

test.afterAll(async () => { await app.close() })

for (const { id } of runnerTransitions) {
  test(`Runner transition ${id} previews as it exports`, async () => {
    for (const [width, height] of [[320, 180], [180, 320]] as const) {
      const result = await page.evaluate(([effect, w, h]) => (window as unknown as {
        otcRunParity: (effect: string, w: number, h: number, tw: number, th: number) => ParityResult
      }).otcRunParity(effect, w, h, 1280, 720), [id, width, height] as const)
      process.stdout.write(`${id} ${width}x${height}: preview/export mean ${result.previewExportMean.toFixed(2)}, ` +
        `${(100 * result.previewExportOutliers).toFixed(2)} % off by more than 8, ` +
        `effect ${result.midDifference.toFixed(1)}, export 1280x720 ${result.exportMs.toFixed(0)} ms\n`)
      expect(result.endpointsExact).toBe(true)
      expect(result.forward).toBe(true)
      // Rounding is the only expected difference (about 0.2); a flipped axis, a wrong matrix or a point-sampled chroma
      // plane gives several, a step that falls differently in the two paths shows as outliers.
      expect(result.previewExportMean).toBeLessThan(1)
      expect(result.previewExportOutliers).toBeLessThan(0.005)
      expect(result.midDifference).toBeGreaterThan(2)
      // Software GL on the gate's CPUs; a frame above this is far too slow for any GPU too.
      expect(result.exportMs).toBeLessThan(4000)
    }
  })
}

// Where a clip shows: only one clip changes (into its negative), and a patch of the preview must change or stay.
test('Runner transitions show each clip where their design puts it', async () => {
  const change = (effect: string, w: number, h: number, progress: number, clip: 'from' | 'to', u?: number, v?: number, r?: number): Promise<number> =>
    page.evaluate((args) => (window as unknown as { otcClipChange: (...a: typeof args) => number }).otcClipChange(...args),
      [effect, w, h, progress, clip, u, v, r] as const)
  for (const [width, height] of [[320, 180], [180, 320]] as const) {
    // Fogged glass has not started wiping at 0.25: nothing of the incoming clip shows, not even at a drip's lip.
    expect.soft(await change('fog-glass', width, height, 0.25, 'to')).toBe(0)
    // The Hazard stripes cut runs between opposite corners, so both clips show at 0.25 and at 0.75.
    for (const progress of [0.25, 0.75]) {
      expect.soft(await change('hazard-stripes', width, height, progress, 'to', 0.02, 0.22, 2)).toBeGreaterThan(64)
      expect.soft(await change('hazard-stripes', width, height, progress, 'from', 0.98, 0.78, 2)).toBeGreaterThan(64)
    }
  }
  // Rain on glass at 0.5: above a small bead (cell -8, -1 at 1280x720) its clear trail shows the outgoing clip sharp.
  expect.soft(await change('rain-glass', 1280, 720, 0.5, 'from', 0.2496, 0.4299, 1)).toBeGreaterThan(64)
})

interface PounceWindow {
  otcPounce: {
    setup: (width: number, height: number) => { from: string; to: string }
    show: (progress: number) => void
    compare: (exported: string, screenshot: string, centres: readonly (readonly [number, number])[]) =>
      Promise<{ mean: number; outliers: number; effect: number; patches: number[] }>
  }
}

/** The export graph of a join of `frames` frames between two still pictures, as yuv420p frames. */
function pounceExport(from: Buffer, to: Buffer, width: number, height: number, fps: number, frames: number): Buffer[] {
  // Both stills come as one two-frame stream: each is cut out, retimed from 0 and held for the whole join.
  const still = (index: number, label: string): string => `[s${index}]trim=start_frame=${index}:end_frame=${index + 1},` +
    `setpts=PTS-STARTPTS,fps=${fps},tpad=stop_mode=clone:stop=${frames - 1}${label}`
  const steps = creativeTransitionFilters('catpounce', '[a]', '[b]', 'o', 'i', '[mixed]', fps, frames / fps, width, height) ?? []
  const out = execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error',
    '-f', 'rawvideo', '-pix_fmt', 'yuv420p', '-s', `${width}x${height}`, '-r', String(fps), '-i', 'pipe:0',
    '-filter_complex', ['[0:v]split[s0][s1]', still(0, '[a]'), still(1, '[b]'), ...steps, '[mixed]null[out]'].join(';'),
    '-map', '[out]', '-frames:v', String(frames), '-f', 'rawvideo', 'pipe:1'], { input: Buffer.concat([from, to]), maxBuffer: 64 * 1024 ** 2 })
  const size = width * height * 1.5
  return Array.from({ length: out.length / size }, (_, index) => out.subarray(index * size, (index + 1) * size))
}

// The cat pounce keeps its FFmpeg graph (Intro and Outro draw it against black), so its export is held to the preview's
// CSS layers, captured from the window, within the runner's limits. Frames in the crouch (squash and tilt on the black
// stage) and in the leap (both clips scaled, the incoming one fading in). 4x4 luma patches catch a local error that the
// frame means hide: the top corners, where the black stage switches sides as the picture tilts, and the middle of the leap.
test('Cat pounce previews as it exports', async () => {
  const [width, height, fps, frames] = [320, 180, 30, 24] as const
  const centres = [[8, 4], [311, 4], [80, 90]] as const
  const pictures = await page.evaluate(([w, h]) => (window as unknown as PounceWindow).otcPounce.setup(w, h), [width, height] as const)
  const exported = pounceExport(Buffer.from(pictures.from, 'base64'), Buffer.from(pictures.to, 'base64'), width, height, fps, frames)
  expect(exported).toHaveLength(frames)
  for (const frame of [2, 4, 6, 8, 12, 16, 20]) {
    await page.evaluate((progress) => { (window as unknown as PounceWindow).otcPounce.show(progress) }, frame / frames)
    // The compositor shows a style change a frame or two later: wait for two equal captures.
    let shot = await page.screenshot({ clip: { x: 0, y: 0, width, height } })
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await new Promise((done) => setTimeout(done, 50))
      const next = await page.screenshot({ clip: { x: 0, y: 0, width, height } })
      if (next.equals(shot)) break
      shot = next
    }
    const result = await page.evaluate(([bytes, png, at]) => (window as unknown as PounceWindow).otcPounce.compare(bytes, png, at),
      [exported[frame]?.toString('base64') ?? '', shot.toString('base64'), centres] as const)
    process.stdout.write(`catpounce frame ${frame}/${frames}: preview/export mean ${result.mean.toFixed(2)}, ` +
      `${(100 * result.outliers).toFixed(2)} % off by more than 8, patches ${result.patches.map((v) => v.toFixed(2)).join(' ')}, ` +
      `effect ${result.effect.toFixed(1)}\n`)
    expect(result.mean, `frame ${frame}`).toBeLessThan(1)
    expect(result.outliers, `frame ${frame}`).toBeLessThan(0.005)
    // At most 1.4 here; a 16x16 block off by 32 at frame 16 gives 32 at (80,90) and passes both frame checks above.
    expect(Math.max(...result.patches), `frame ${frame}`).toBeLessThan(4)
    expect(result.effect, `frame ${frame}`).toBeGreaterThan(2)
  }
})
