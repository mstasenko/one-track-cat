import { act } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { container, createSession, mockStore, mockStoreHook, mount } from './app-test-support'
import { useVideoPickerStore } from './model/video-picker'

function withProject(): typeof mockStore {
  const currentStore = { ...mockStore, session: createSession() } as unknown as typeof mockStore
  mockStoreHook.mockReturnValue(currentStore)
  mockStoreHook.getState.mockReturnValue(currentStore)
  return currentStore
}

function openListener(): (path: string) => void {
  const listener = vi.mocked(window.otc.onOpenPath).mock.calls[0]?.[0]
  if (typeof listener !== 'function') throw new Error('open listener missing')
  return listener
}

function openDialog(): HTMLDialogElement {
  const dialog = [...container?.querySelectorAll('[data-confirm-dialog]') ?? []]
    .find((element) => element.textContent.includes('Open another video'))
  if (!(dialog instanceof HTMLDialogElement)) throw new Error('open dialog missing')
  return dialog
}

function press(dialog: HTMLDialogElement, selector: string): void {
  const button = dialog.querySelector(selector)
  if (!(button instanceof HTMLButtonElement)) throw new Error(`${selector} missing`)
  act(() => { button.click() })
}

describe('opening a video from the desktop', () => {
  it('asks before it replaces the open project and keeps the project on Cancel', () => {
    const currentStore = withProject()
    mount()
    act(() => { openListener()('/home/player/other.mp4') })
    // Opening deletes the project's Re-voice audio and Undo history, so nothing may happen before the answer.
    expect(currentStore.loadVideo).not.toHaveBeenCalled()
    const dialog = openDialog()
    expect(dialog.open).toBe(true)
    expect(dialog.textContent).toContain('other.mp4')
    // Beside the Reset dialog it must still be named after its own title.
    expect(document.getElementById(dialog.getAttribute('aria-labelledby') ?? '')?.textContent).toBe('Open another video?')
    press(dialog, '[data-confirm-cancel]')
    expect(dialog.open).toBe(false)
    expect(currentStore.loadVideo).not.toHaveBeenCalled()

    act(() => { openListener()('/home/player/third.mp4') })
    press(openDialog(), '[data-confirm-submit]')
    expect(currentStore.loadVideo).toHaveBeenCalledExactlyOnceWith('/home/player/third.mp4')
  })

  it('keeps an open that arrives while the workspace is busy and asks once it is free', async () => {
    vi.useFakeTimers()
    try {
      const currentStore = withProject()
      useVideoPickerStore.setState({ open: true })
      mount()
      act(() => { openListener()('/first.mp4') })
      act(() => { openListener()('/newest.mp4') })
      expect(openDialog().open).toBe(false)
      act(() => { useVideoPickerStore.setState({ open: false }) })
      await act(async () => { await vi.advanceTimersByTimeAsync(600) })
      const dialog = openDialog()
      expect(dialog.open).toBe(true)
      expect(dialog.textContent).toContain('newest.mp4')
      expect(currentStore.loadVideo).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('asks before an open discards a project that could not be restored', () => {
    const currentStore = { ...mockStore, keptProject: true } as unknown as typeof mockStore
    mockStoreHook.mockReturnValue(currentStore)
    mockStoreHook.getState.mockReturnValue(currentStore)
    mount()
    act(() => { openListener()('/home/player/other.mp4') })
    expect(currentStore.loadVideo).not.toHaveBeenCalled()
    expect(openDialog().textContent).toContain('Re-voice audio and template media')
  })

  it('takes the open that waited in the main process once the project is restored, and opens it without a project', async () => {
    vi.mocked(window.otc.openReady).mockResolvedValue('/startup.mp4')
    mount()
    await act(async () => { await Promise.resolve() })
    expect(window.otc.openReady).toHaveBeenCalledOnce()
    expect(mockStore.loadVideo).toHaveBeenCalledExactlyOnceWith('/startup.mp4')
  })
})
