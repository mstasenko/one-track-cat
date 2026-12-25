import { expect, test, _electron as electron } from '@playwright/test'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  click, completeVideoPicker, dismissHardwareWarningIfNeeded, e2eEnvironment, main, mediaDuration, seekTimeline, startExport, syntheticVideo, videoFrame
} from './support'

function meanBrightness(frame: Buffer): number {
  return frame.reduce((sum, value) => sum + value, 0) / Math.max(1, frame.length)
}

test('Runner transitions are drawn by the app window into the export', async () => {
  test.setTimeout(150_000)
  const directory = mkdtempSync(join(tmpdir(), 'otc-transition-export-'))
  const input = syntheticVideo(directory)
  const output = join(directory, 'iris.mp4')
  const app = await electron.launch({ args: [main, input], env: e2eEnvironment({ otc_E2E_VIDEO: input, otc_E2E_OUTPUT: output }) })
  try {
    const page = await app.firstWindow()
    await dismissHardwareWarningIfNeeded(page)
    await expect(page.getByText('game.mp4', { exact: true })).toBeVisible()
    await seekTimeline(page, 0.5)
    await click(page.getByRole('button', { name: 'Video', exact: true }))
    await page.getByLabel('Into inserted video').selectOption('iris-blades')
    await page.getByLabel('Back to timeline').selectOption('iris-blades')
    await page.getByLabel('Transition duration').selectOption('1')
    await click(page.getByRole('button', { name: 'Select video', exact: true }))
    await completeVideoPicker(page)
    const segments = page.locator('.source-segment')
    await expect(segments).toHaveCount(3)
    await expect(segments.nth(1)).toHaveAttribute('data-transition', 'iris-blades')

    await startExport(page)
    await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeEnabled({ timeout: 120_000 })
    await expect.poll(() => existsSync(output), { timeout: 5_000 }).toBe(true)
    // 6 s split at 3 s around a 6 s insert; each 1 s join takes its outgoing handle from the clip before it: 2 + 5 + 3 s,
    // joins at 2-3 s and 7-8 s.
    expect(mediaDuration(output)).toBeCloseTo(10, 1)
    // Half way through a join the iris is shut: dark blades only, where a fallback crossfade would stay bright.
    expect(meanBrightness(videoFrame(output, 2.5))).toBeLessThan(45)
    expect(meanBrightness(videoFrame(output, 7.5))).toBeLessThan(45)
    expect(meanBrightness(videoFrame(output, 1.5))).toBeGreaterThan(60)
    expect(meanBrightness(videoFrame(output, 5))).toBeGreaterThan(60)
  } finally {
    await app.evaluate(({ app }) => app.exit(0)).catch(() => undefined)
    rmSync(directory, { recursive: true, force: true })
  }
})
