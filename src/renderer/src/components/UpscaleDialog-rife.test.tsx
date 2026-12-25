import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UpscaleMode, UpscalePackStatus, FocusZoomEffect, ProjectCanvas } from '@shared/types'
import { UpscaleDialog } from './UpscaleDialog'

let root: Root | undefined
let container: HTMLDivElement | undefined
let originalShowModal: PropertyDescriptor | undefined
let originalClose: PropertyDescriptor | undefined

function renderDialog(
  canvas: ProjectCanvas,
  getUpscalePackStatus: (spatial?: boolean, mode?: UpscaleMode) => Promise<UpscalePackStatus>,
  onStart = vi.fn(),
  focusZooms?: FocusZoomEffect[]
): HTMLDivElement {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() => {
    root?.render(
      <UpscaleDialog open canvas={canvas} focusZooms={focusZooms}
        getUpscalePackStatus={getUpscalePackStatus} onCancel={vi.fn()} onStart={onStart} />
    )
  })
  return container
}

function selectMode(app: HTMLDivElement, mode: string): void {
  const selector = app.querySelector('[data-upscale-select]')
  if (!(selector instanceof HTMLSelectElement)) throw new Error('Upscaling selector missing')
  act(() => {
    selector.value = mode
    selector.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  originalShowModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal')
  originalClose = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'close')
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true,
    value: vi.fn(function showModal(this: HTMLDialogElement) { this.open = true })
  })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', {
    configurable: true,
    value: vi.fn(function close(this: HTMLDialogElement) {
      this.open = false
      this.dispatchEvent(new Event('close'))
    })
  })
})

afterEach(() => {
  if (root) act(() => { root?.unmount() })
  container?.remove()
  root = undefined
  container = undefined
  if (originalShowModal) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', originalShowModal)
  else delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).showModal
  if (originalClose) Object.defineProperty(HTMLDialogElement.prototype, 'close', originalClose)
  else delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).close
  vi.restoreAllMocks()
})

describe('UpscaleDialog RIFE-only (60 fps only) selection', () => {
  it('checks only RIFE readiness for 60 fps only on 1080p30 and re-checks spatial when switching back', async () => {
    const getUpscalePackStatus = vi.fn((spatial?: boolean) =>
      Promise.resolve(spatial ? { available: false, downloadable: true, downloadBytes: 100, message: 'Download needed' }
        : { available: true, message: 'ready' }))
    const onStart = vi.fn()
    const app = renderDialog({ width: 1920, height: 1080, fps: 30, fit: 'contain' }, getUpscalePackStatus, onStart)
    await settle()
    expect(getUpscalePackStatus).toHaveBeenCalledWith(true, 'turbo')

    selectMode(app, 'fps60')
    await settle()
    expect(getUpscalePackStatus).toHaveBeenLastCalledWith(false)
    expect(app.textContent).toContain('original resolution')
    act(() => { app.querySelector<HTMLButtonElement>('[data-upscale-export-start]')?.click() })
    expect(onStart).toHaveBeenCalledWith({ scope: 'interpolate' })

    selectMode(app, 'turbo')
    await settle()
    expect(getUpscalePackStatus).toHaveBeenLastCalledWith(true, 'turbo')
  })

  it('allows 60 fps only on unsupported spatial geometry below 60 fps without querying spatial weights', async () => {
    const getUpscalePackStatus = vi.fn(() => Promise.resolve({ available: true, message: 'ready' }))
    const onStart = vi.fn()
    const app = renderDialog({ width: 1440, height: 1080, fps: 30, fit: 'contain' }, getUpscalePackStatus, onStart)
    await settle()
    expect(getUpscalePackStatus).toHaveBeenCalledTimes(1)
    expect(getUpscalePackStatus).toHaveBeenCalledWith(false)
    const selector = app.querySelector<HTMLSelectElement>('[data-upscale-select]')
    expect(Array.from(selector?.options ?? []).map((o) => o.textContent)).toEqual(['Off', '60 fps only'])
    selectMode(app, 'fps60')
    await settle()
    act(() => { app.querySelector<HTMLButtonElement>('[data-upscale-export-start]')?.click() })
    expect(onStart).toHaveBeenCalledWith({ scope: 'interpolate' })
  })

  it('offers zooms & slowdowns option below 4K when focus zooms exist and passes scope=effects', async () => {
    const getUpscalePackStatus = vi.fn(() => Promise.resolve({ available: true, message: 'ready' }))
    const onStart = vi.fn()
    const zooms: FocusZoomEffect[] = [{ id: 'z', start: 1, duration: 2, zoom: 2, focusX: 0.5, focusY: 0.5 }]
    const app = renderDialog({ width: 1920, height: 1080, fps: 30, fit: 'contain' }, getUpscalePackStatus, onStart, zooms)
    await settle()
    const selector = app.querySelector<HTMLSelectElement>('[data-upscale-select]')
    expect(Array.from(selector?.options ?? []).map((o) => o.textContent)).toEqual([
      'Off', '60 fps only', 'Zooms & slowdowns', '4K60'
    ])
    selectMode(app, 'effects')
    await settle()
    expect(getUpscalePackStatus).toHaveBeenLastCalledWith(true, 'turbo')
    expect(app.textContent).toContain('Enhance only close-up zooms (FlashVSR+) and slow-motion (RIFE 60 fps) at original resolution.')
    expect(app.textContent).not.toMatch(/Turbo|Base/)
    act(() => { app.querySelector<HTMLButtonElement>('[data-upscale-export-start]')?.click() })
    expect(onStart).toHaveBeenCalledWith({ mode: 'turbo', scope: 'effects' })
  })
})
