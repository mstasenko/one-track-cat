import { expect, test, _electron as electron } from '@playwright/test'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { click, dismissHardwareWarningIfNeeded, e2eEnvironment, hover, main, moveMouse, seekTimeline, syntheticVideo } from './support'

let app: ElectronApplication | undefined
let directory: string | undefined

test.afterEach(async () => {
  await app?.evaluate(({ app: electronApp }) => electronApp.exit(0)).catch(() => undefined)
  if (directory) rmSync(directory, { recursive: true, force: true })
  app = undefined
  directory = undefined
})

// A page clip, not locator.screenshot(): headless GNOME does not always send the frame callbacks its stability check waits
// for, and now and then not even the one a page screenshot waits for (30 s once under load); a second try gets one.
async function avatarShot(page: Page, avatar: Locator): Promise<Buffer> {
  const clip = await avatar.boundingBox()
  if (!clip) throw new Error('Avatar is not visible')
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await page.screenshot({ clip, timeout: 7_500 })
    } catch (error) {
      if (attempt >= 4) throw error
    }
  }
}

/**
 * Counts the stage cat's pictures, one per renderer draw, so the tests wait for a drawn frame rather than for a timer:
 * under load the software WebGL draw lands late, and while an item is pointed at the cat never stands still.
 */
async function countStageDraws(page: Page): Promise<void> {
  await page.evaluate(() => {
    const counter = window as unknown as { stageDraws: number }
    counter.stageDraws = 0
    const prototype = WebGL2RenderingContext.prototype
    const drawElements = Object.getOwnPropertyDescriptor(prototype, 'drawElements')?.value as typeof prototype.drawElements
    let counting = false
    Object.defineProperty(prototype, 'drawElements', {
      configurable: true,
      writable: true,
      value: function (this: WebGL2RenderingContext, ...args: Parameters<typeof drawElements>): void {
        if (!counting && this.canvas instanceof HTMLCanvasElement && this.canvas.matches('.preview-stage canvas.avatar-preview-canvas')) {
          counting = true
          queueMicrotask(() => { counting = false; counter.stageDraws += 1 })
        }
        drawElements.apply(this, args)
      }
    })
  })
}

const stageDraws = (page: Page): Promise<number> => page.evaluate(() => (window as unknown as { stageDraws: number }).stageDraws)

/** Waits until the stage cat has drawn `count` pictures more than `since`, and gives the new total. */
async function drawnSince(page: Page, since: number, count = 1): Promise<number> {
  await expect.poll(() => stageDraws(page), { timeout: 15_000 }).toBeGreaterThanOrEqual(since + count)
  return stageDraws(page)
}

/** Waits for `count` animation frames of the page. */
async function pageFrames(page: Page, count: number): Promise<void> {
  await page.evaluate((frames) => new Promise<void>((resolve) => {
    let left = frames
    const step = (): void => { left -= 1; if (left > 0) requestAnimationFrame(step); else resolve() }
    requestAnimationFrame(step)
  }), count)
}

/** With `span`, the avatar covers only the marked part of the video between those timeline fractions. */
async function openWithAvatar(black: boolean, span?: readonly [number, number]): Promise<{ page: Page, avatar: Locator }> {
  directory = mkdtempSync(join(tmpdir(), 'otc-item-preview-'))
  app = await electron.launch({
    args: [main, syntheticVideo(directory, black)],
    env: e2eEnvironment({ otc_CPU_ONLY: '1', otc_E2E_COMPACT: '1', otc_E2E_GPU_OFF: '1' })
  })
  const page = await app.firstWindow()
  await dismissHardwareWarningIfNeeded(page)
  await expect(page.getByText(black ? 'black.mp4' : 'game.mp4', { exact: true })).toBeVisible({ timeout: 15_000 })
  await countStageDraws(page)
  if (span) {
    for (const fraction of span) {
      await seekTimeline(page, fraction)
      await click(page.getByRole('button', { name: 'Mark', exact: true }))
    }
    await seekTimeline(page, (span[0] + span[1]) / 2)
  }
  await click(page.getByRole('button', { name: 'Avatar', exact: true }))
  const avatar = page.locator('.preview-stage canvas.avatar-preview-canvas')
  await expect(avatar).toBeVisible({ timeout: 15_000 })
  return { page, avatar }
}

test('Hovering a wardrobe item turns the stage cat wearing it and leaving the list restores it, without an edit', async () => {
  test.setTimeout(120_000)
  const { page, avatar } = await openWithAvatar(true)
  const hat = page.getByRole('combobox', { name: 'Hat', exact: true })
  await expect(hat).toHaveText(/None/u)
  await click(hat)
  const list = page.getByRole('listbox', { name: 'Hat', exact: true })
  await expect(list).toBeVisible()
  await expect(page.getByRole('combobox', { name: 'Filter Hat items' })).toBeFocused()
  // An open list with nothing pointed at leaves the still cat as it is.
  const still = await drawnSince(page, 0)
  const before = await avatarShot(page, avatar)

  await hover(list.getByRole('option', { name: 'Royal Crown', exact: true }))
  const crowned = await drawnSince(page, still)
  await expect.poll(async () => (await avatarShot(page, avatar)).equals(before), { timeout: 30_000 }).toBe(false)
  // The same item, later pictures: the cat turns and talks.
  const first = await avatarShot(page, avatar)
  await drawnSince(page, crowned, 2)
  await expect.poll(async () => (await avatarShot(page, avatar)).equals(first), { timeout: 30_000 }).toBe(false)
  await expect(hat).toHaveText(/None/u)

  const box = await page.locator('.preview-stage').boundingBox()
  if (!box) throw new Error('Preview stage is not visible')
  await moveMouse(page, box.x + 4, box.y + 4)
  await expect.poll(async () => (await avatarShot(page, avatar)).equals(before), { timeout: 30_000 }).toBe(true)

  await page.keyboard.press('Escape')
  await expect(list).toBeHidden()
  await expect(hat).toBeFocused()
  // Hovering made no edit: the one undo step still removes the avatar that was added.
  await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur() })
  await page.keyboard.press('Control+KeyZ')
  await expect(avatar).toHaveCount(0)
})

test('A pet chosen in its own list joins the hat instead of replacing it', async () => {
  test.setTimeout(60_000)
  const { page, avatar } = await openWithAvatar(true)
  const hat = page.getByRole('combobox', { name: 'Hat', exact: true })
  const pet = page.getByRole('combobox', { name: 'Pet', exact: true })
  await click(hat)
  const hats = page.getByRole('listbox', { name: 'Hat', exact: true })
  await expect(hats.getByRole('option', { name: 'Royal Crown', exact: true })).toBeVisible()
  // Pets have left the hat list for a list of their own.
  await expect(hats.getByRole('option', { name: 'Sparrow', exact: true })).toHaveCount(0)
  await click(hats.getByRole('option', { name: 'Royal Crown', exact: true }))
  await expect(hats).toBeHidden()
  // Closing the list draws the chosen look still: two equal pictures in a row.
  let crowned = await avatarShot(page, avatar)
  await expect.poll(async () => {
    const next = await avatarShot(page, avatar)
    const same = next.equals(crowned)
    crowned = next
    return same
  }, { timeout: 30_000 }).toBe(true)
  await click(pet)
  await click(page.getByRole('listbox', { name: 'Pet', exact: true }).getByRole('option', { name: 'Sparrow', exact: true }))
  await expect(pet).toHaveText(/Sparrow/u)
  await expect(hat).toHaveText(/Royal Crown/u)
  await expect.poll(async () => (await avatarShot(page, avatar)).equals(crowned), { timeout: 30_000 }).toBe(false)
})

test('Wings wider than the cat keep the stage picture in place when the cat is scrolled into view', async () => {
  test.setTimeout(60_000)
  const { page, avatar } = await openWithAvatar(false)
  await click(page.getByRole('combobox', { name: 'Neckwear', exact: true }))
  await click(page.getByRole('listbox', { name: 'Neckwear', exact: true }).getByRole('option', { name: 'Light Wings', exact: true }))
  const overlay = page.locator('.preview-stage .visual-overlay')
  // The wings reach past the cat's box and, at the default spot, past the stage's right edge.
  await expect.poll(async () => ((await avatar.boundingBox())?.width ?? 0) > ((await overlay.boundingBox())?.width ?? 0) * 1.5).toBe(true)
  // Focus moves, assistive tools and test drivers scroll an element into view; the stage is a frame, not a scroll area.
  // The DOM call, not locator.scrollIntoViewIfNeeded(): that waits for frame callbacks headless GNOME may withhold.
  await avatar.evaluate((element) => { element.scrollIntoView({ block: 'center', inline: 'center' }) })
  const stage = await page.locator('.preview-stage').boundingBox()
  const video = await page.locator('.preview-stage video.preview-source-video:not(.preview-transition-previous)').boundingBox()
  expect(video?.x).toBe(stage?.x)
  expect(video?.width).toBe(stage?.width)
})

test('A pointed-at item shows the cat at its place while the playhead is outside its span, without moving the playhead', async () => {
  test.setTimeout(120_000)
  const { page, avatar } = await openWithAvatar(false, [0.2, 0.45])
  await expect(page.getByText(/^00:0\d\.\d\d – 00:0\d\.\d\d$/u)).toBeVisible()
  // Five seconds on: past the span's end, so the stage has no cat to show.
  await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur() })
  await page.keyboard.press('ArrowRight')
  await expect(avatar).toHaveCount(0)
  const timecode = page.getByText(/^\d\d:\d\d\.\d\d \/ 00:06\.00$/u)
  const playhead = await timecode.textContent()

  // Still pictures (reduced motion) make the pixels a test of the drawn item alone.
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const hat = page.getByRole('combobox', { name: 'Hat', exact: true })
  await click(hat)
  const list = page.getByRole('listbox', { name: 'Hat', exact: true })
  await expect(list).toBeVisible()
  await expect(avatar).toHaveCount(0)

  let drawn = await stageDraws(page)
  await hover(list.getByRole('option', { name: 'Royal Crown', exact: true }))
  await expect(avatar).toBeVisible({ timeout: 15_000 })
  drawn = await drawnSince(page, drawn)
  const crown = await avatarShot(page, avatar)
  // One still picture per item: nothing more is drawn while the pointer rests.
  await pageFrames(page, 30)
  expect(await stageDraws(page)).toBe(drawn)

  await hover(list.getByRole('option', { name: 'Knit Beanie', exact: true }))
  drawn = await drawnSince(page, drawn)
  await expect.poll(async () => (await avatarShot(page, avatar)).equals(crown), { timeout: 30_000 }).toBe(false)
  // The chosen item pointed at keeps the cat on the stage too, so a sweep across the list never drops it.
  // By value: the chosen option's accessible name also carries its check mark.
  await hover(list.locator('[role="option"][data-value="none"]'))
  await drawnSince(page, drawn)
  await expect(avatar).toBeVisible()
  await expect(hat).toHaveText(/None/u)
  await expect(timecode).toHaveText(playhead ?? '')

  const box = await page.locator('.preview-stage').boundingBox()
  if (!box) throw new Error('Preview stage is not visible')
  await moveMouse(page, box.x + 4, box.y + 4)
  await expect(avatar).toHaveCount(0)

  await page.keyboard.press('Escape')
  await expect(list).toBeHidden()
  await expect(timecode).toHaveText(playhead ?? '')
})
