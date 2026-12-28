// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defaultAvatarSettings } from '@shared/avatar-types'
import { flatCat } from '../../../../tests/avatar-cats'
import * as avatarWebgl from '../avatar/webgl'
import { AvatarThumbnailPicker } from './AvatarThumbnailPicker'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement | null = null
let root: Root | null = null

afterEach(() => {
  if (root) act(() => { root?.unmount() })
  root = null
  container?.remove()
  container = null
  vi.restoreAllMocks()
})

describe('AvatarThumbnailPicker', () => {
  it('draws live small PNG previews while hovering, wheel-scrolling, or arrow-navigating poses and disposes on close', async () => {
    const drawPrepared = vi.fn()
    const dispose = vi.fn()
    vi.spyOn(avatarWebgl, 'createAvatarRenderer').mockResolvedValue({
      cat: flatCat(),
      draw: vi.fn(),
      drawPrepared,
      relight: vi.fn(),
      isContextLost: () => false,
      dispose
    } as unknown as Awaited<ReturnType<typeof avatarWebgl.createAvatarRenderer>>)
    ;(window as unknown as { otc: unknown }).otc = {
      getPathUrl: vi.fn().mockResolvedValue('media:///assets/tilly.jpg'),
      avatar: { defaults: vi.fn().mockResolvedValue({ photoPath: '/assets/tilly.jpg', coatPath: '/assets/coat.jpg' }) }
    }
    const onChange = vi.fn()
    const onSave = vi.fn()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root?.render(
        <AvatarThumbnailPicker
          photoPath="/assets/tilly.jpg"
          settings={{ ...defaultAvatarSettings }}
          value="shocked"
          saving={false}
          saveDisabled={false}
          onChange={onChange}
          onSave={onSave}
        />
      )
      await Promise.resolve()
    })

    const trigger = container.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Thumbnail pose"]')
    expect(trigger).toBeTruthy()
    act(() => { trigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })) })
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })
    expect(drawPrepared).toHaveBeenCalledTimes(1)

    const list = container.querySelector<HTMLElement>('[role="listbox"][aria-label="Thumbnail pose"]')
    expect(list).toBeTruthy()
    // The small PNG preview window is portaled outside the combo box popover to its right side.
    const previewWin = document.querySelector<HTMLElement>('.avatar-thumbnail-preview-window')
    expect(previewWin).toBeTruthy()
    expect(list?.closest('.avatar-thumbnail-popover')?.contains(previewWin)).toBe(false)

    act(() => { list?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })) })
    expect(drawPrepared).toHaveBeenCalledTimes(2)
    expect(document.querySelector('.avatar-thumbnail-preview-caption')?.textContent).toBe('Rage')

    const cinemaOpt = list?.querySelector<HTMLElement>('[role="option"][data-value="cinema"]')
    const sixSevenOpt = list?.querySelector<HTMLElement>('[role="option"][data-value="sixSeven"]')
    act(() => { cinemaOpt?.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 50, clientY: 120 })) })
    expect(document.querySelector('.avatar-thumbnail-preview-caption')?.textContent).toBe('Absolute Cinema')

    // Scrolling the listbox under a stationary pointer updates the preview via elementFromPoint.
    const prevDescriptor = Object.getOwnPropertyDescriptor(document, 'elementFromPoint')
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: vi.fn(() => sixSevenOpt ?? null) })
    try {
      act(() => { list?.dispatchEvent(new Event('scroll', { bubbles: false })) })
      expect(document.querySelector('.avatar-thumbnail-preview-caption')?.textContent).toBe('6-7')
    } finally {
      if (prevDescriptor) Object.defineProperty(document, 'elementFromPoint', prevDescriptor)
      else delete (document as { elementFromPoint?: unknown }).elementFromPoint
    }

    // Pressing Space selects the active pose without bubbling, and closes + disposes the preview WebGL context.
    act(() => { list?.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true })) })
    expect(onChange).toHaveBeenCalledWith('sixSeven')
    expect(dispose).toHaveBeenCalledTimes(1)
    expect(document.querySelector('canvas[aria-label="Thumbnail PNG preview"]')).toBeNull()

    // Clicking Save PNG while open closes the preview popover before invoking onSave.
    act(() => { trigger?.click() })
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })
    const saveBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Save PNG')
    act(() => { saveBtn?.click() })
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(dispose).toHaveBeenCalledTimes(2)
  })

  it('disposes late-resolving renderers on early close and mounts a fresh canvas when photoPath changes', async () => {
    const drawPrepared = vi.fn()
    const disposeFirst = vi.fn()
    const disposeSecond = vi.fn()
    let resolveFirst: ((r: Awaited<ReturnType<typeof avatarWebgl.createAvatarRenderer>>) => void) | null = null
    const createSpy = vi.spyOn(avatarWebgl, 'createAvatarRenderer')
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve }))
      .mockResolvedValue({
        cat: flatCat(), draw: vi.fn(), drawPrepared, relight: vi.fn(), isContextLost: () => false, dispose: disposeSecond
      } as unknown as Awaited<ReturnType<typeof avatarWebgl.createAvatarRenderer>>)
    ;(window as unknown as { otc: unknown }).otc = {
      getPathUrl: vi.fn().mockImplementation((p: string) => Promise.resolve(`media://${p}`)),
      avatar: { defaults: vi.fn().mockResolvedValue({ photoPath: '/assets/tilly.jpg', coatPath: '/assets/coat.jpg' }) }
    }
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    const render = (photoPath: string): void => {
      root?.render(
        <AvatarThumbnailPicker
          photoPath={photoPath}
          settings={{ ...defaultAvatarSettings }}
          value="shocked"
          saving={false}
          saveDisabled={false}
          onChange={vi.fn()}
          onSave={vi.fn()}
        />
      )
    }
    await act(async () => { render('/assets/tilly.jpg'); await Promise.resolve() })
    const trigger = container.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Thumbnail pose"]')
    act(() => { trigger?.click() })
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    // Close while the first createAvatarRenderer call is still pending; late resolution must dispose immediately.
    act(() => { container?.querySelector('.avatar-thumbnail-field')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    await act(async () => {
      resolveFirst?.({
        cat: flatCat(), draw: vi.fn(), drawPrepared, relight: vi.fn(), isContextLost: () => false, dispose: disposeFirst
      } as unknown as Awaited<ReturnType<typeof avatarWebgl.createAvatarRenderer>>)
      await Promise.resolve()
    })
    expect(disposeFirst).toHaveBeenCalledTimes(1)
    expect(drawPrepared).not.toHaveBeenCalled()

    // Reopen and switch photoPath while open: mounts a fresh <canvas> and disposes the old renderer cleanly.
    act(() => { trigger?.click() })
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })
    const canvasA = document.querySelector('canvas[aria-label="Thumbnail PNG preview"]')
    expect(drawPrepared).toHaveBeenCalledTimes(1)
    await act(async () => { render('/assets/other.jpg'); await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })
    const canvasB = document.querySelector('canvas[aria-label="Thumbnail PNG preview"]')
    expect(canvasB).toBeTruthy()
    expect(canvasB).not.toBe(canvasA)
    expect(disposeSecond).toHaveBeenCalledTimes(1)
    expect(createSpy).toHaveBeenCalledTimes(3)
    expect(drawPrepared).toHaveBeenCalledTimes(2)
  })
})
