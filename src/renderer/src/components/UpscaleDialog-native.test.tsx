// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UpscaleDialog } from './UpscaleDialog'
import type { ExportRequest, FocusZoomEffect, ProjectCanvas, UpscalePackStatus } from '@shared/types'

const mounted: { root: Root; container: HTMLDivElement }[] = []
const zoom: FocusZoomEffect = { id: 'z', start: 1, duration: 2, zoom: 2, focusX: 0.5, focusY: 0.5 }

function renderDialog(
  canvas: ProjectCanvas,
  focusZooms: FocusZoomEffect[] = [],
  timeline?: Pick<ExportRequest, 'sources' | 'segments'>,
  getUpscalePackStatus: (spatial?: boolean) => Promise<UpscalePackStatus> = vi.fn(() => Promise.resolve({ available: true, message: 'ready', nativeResolution: true }))
) {
  const onStart = vi.fn()
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  mounted.push({ root, container })
  act(() => {
    root.render(
      <UpscaleDialog open canvas={canvas} focusZooms={focusZooms} timeline={timeline}
        getUpscalePackStatus={getUpscalePackStatus} onCancel={vi.fn()} onStart={onStart} />
    )
  })
  return { app: container, onStart, getUpscalePackStatus }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await act(async () => { await Promise.resolve() })
}

function requireSelect(app: HTMLElement): HTMLSelectElement {
  const select = app.querySelector('[data-upscale-select]')
  if (!(select instanceof HTMLSelectElement)) throw new Error('selector missing')
  return select
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true, value: function (this: HTMLDialogElement) { this.open = true }
  })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', {
    configurable: true, value: function (this: HTMLDialogElement) { this.open = false }
  })
})

afterEach(() => {
  act(() => {
    while (mounted.length > 0) {
      const entry = mounted.pop()
      entry?.root.unmount()
      entry?.container.remove()
    }
  })
})

describe('UpscaleDialog native-resolution selective zooms', () => {
  it('offers native zooms on ultrawide 2560x1080 and 4:3 1440x1080 when zooms exist', async () => {
    const uw = renderDialog({ width: 2560, height: 1080, fps: 30, fit: 'contain' }, [zoom])
    await settle()
    const select = requireSelect(uw.app)
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual(['Off', '60 fps only', 'Zooms & slowdowns'])
    expect(select.disabled).toBe(false)
    expect(uw.getUpscalePackStatus).toHaveBeenCalledWith(true, 'turbo')
    act(() => {
      select.value = 'effects'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(uw.app.textContent).toContain('2560×1080')
    act(() => { uw.app.querySelector<HTMLButtonElement>('[data-upscale-export-start]')?.click() })
    expect(uw.onStart).toHaveBeenCalledWith({ mode: 'turbo', scope: 'effects' })

    const ratio43 = renderDialog({ width: 1440, height: 1080, fps: 60, fit: 'contain' }, [zoom])
    await settle()
    const select43 = requireSelect(ratio43.app)
    expect(Array.from(select43.options).map((o) => o.textContent)).toEqual(['Off', 'Zooms only'])
    expect(select43.disabled).toBe(false)
    act(() => {
      select43.value = 'effects'
      select43.dispatchEvent(new Event('change', { bubbles: true }))
    })
    act(() => { ratio43.app.querySelector<HTMLButtonElement>('[data-upscale-export-start]')?.click() })
    expect(ratio43.onStart).toHaveBeenCalledWith({ mode: 'turbo', scope: 'effects' })
  })

  it('offers explicit native Zooms only alongside 4K on a 4K-source Short', async () => {
    const timeline = {
      sources: [{ id: '4k', metadata: { path: '/4k.mp4', name: '4k', size: 1, modifiedAt: 1,
        duration: 10, width: 3840, height: 2160, fps: 60, videoCodec: 'hevc', hasAudio: true } }],
      segments: [{ id: 'clip', sourceId: '4k', sourceStart: 0, sourceEnd: 10 }]
    }
    const view = renderDialog({ width: 1080, height: 1920, fps: 60, fit: 'cover' }, [zoom], timeline)
    await settle()
    const select = requireSelect(view.app)
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual(['Off', 'Zooms only', '4K'])
    act(() => {
      select.value = 'effects'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(view.app.textContent).toContain('1080×1920')
    act(() => { view.app.querySelector<HTMLButtonElement>('[data-upscale-export-start]')?.click() })
    expect(view.onStart).toHaveBeenCalledWith({ mode: 'turbo', scope: 'effects' })
  })

  it('gates native zooms when installed pack lacks nativeResolution (B4)', async () => {
    const view = renderDialog(
      { width: 2560, height: 1080, fps: 30, fit: 'contain' }, [zoom], undefined,
      vi.fn(() => Promise.resolve({ available: true, message: '', nativeResolution: false }))
    )
    await settle()
    const select = requireSelect(view.app)
    const effects = Array.from(select.options).find((o) => o.value === 'effects')
    expect(effects?.disabled).toBe(true)
    expect(view.app.textContent).toContain('updated Upscale pack')
  })

  it('does not re-enable unavailable spatial options after a RIFE-only probe succeeds (M2)', async () => {
    const status = vi.fn((spatial?: boolean) =>
      spatial === false
        ? Promise.resolve({ available: true, message: '' })
        : Promise.resolve({ available: false, downloadable: false, message: 'Spatial unavailable' })
    )
    const view = renderDialog({ width: 2560, height: 1080, fps: 30, fit: 'contain' }, [zoom], undefined, status)
    await settle()
    const select = requireSelect(view.app)
    expect(Array.from(select.options).find((o) => o.value === 'effects')?.disabled).toBe(true)
    act(() => {
      select.value = 'fps60'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await settle()
    expect(Array.from(select.options).find((o) => o.value === 'effects')?.disabled).toBe(true)
    expect(select.disabled).toBe(false)
    act(() => {
      select.value = 'off'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await settle()
    expect(Array.from(select.options).find((o) => o.value === 'effects')?.disabled).toBe(true)
  })

  it('labels 3840x1600 native zoom plans with actual dimensions instead of 4K (M3)', async () => {
    const view = renderDialog({ width: 3840, height: 1600, fps: 60, fit: 'contain' }, [zoom])
    await settle()
    const select = requireSelect(view.app)
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual(['Off', 'Zooms (3840×1600)'])
    expect(view.app.textContent).not.toContain('at 4K')
  })

  it('blocks mixed RIFE interpolation below 18 pixels per axis (H1)', async () => {
    const view = renderDialog({ width: 16, height: 128, fps: 30, fit: 'contain' }, [zoom])
    await settle()
    const select = requireSelect(view.app)
    expect(select.disabled).toBe(true)
    expect(view.app.textContent).toContain('18 pixels')
  })

  it('accepts 16x128 zooms at 60 fps, where RIFE adds no frames (H1)', async () => {
    const threeFrame: FocusZoomEffect = { ...zoom, start: 0, duration: 3 / 60 }
    const allowed = renderDialog({ width: 16, height: 128, fps: 60, fit: 'contain' }, [threeFrame])
    await settle()
    expect(allowed.app.textContent).not.toContain('18 pixels')
    const select = requireSelect(allowed.app)
    expect(select.disabled).toBe(false)
    act(() => {
      select.value = 'effects'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    act(() => { allowed.app.querySelector<HTMLButtonElement>('[data-upscale-export-start]')?.click() })
    expect(allowed.onStart).toHaveBeenCalledWith({ mode: 'turbo', scope: 'effects' })
  })
})
