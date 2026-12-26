import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TransitionFrameRequest } from '../types'

type Listener = (event: { sender: unknown }, ...args: unknown[]) => void
const listeners = new Map<string, Listener>()
const renderer = vi.hoisted(() => ({ current: undefined as undefined | ((frame: TransitionFrameRequest, signal?: AbortSignal) => Promise<Uint8Array>) }))

vi.mock('electron', () => ({
  ipcMain: {
    on: (channel: string, listener: Listener) => listeners.set(channel, listener),
    removeListener: (channel: string) => listeners.delete(channel)
  }
}))
vi.mock('./transition-render', () => ({ setTransitionFrameRenderer: (value: typeof renderer.current) => { renderer.current = value } }))

import { registerTransitionIpc } from './transition-ipc'

const frame: TransitionFrameRequest = { effect: 'blinds', progress: 0, width: 4, height: 2, pictures: new Uint8Array(24) }

function fakeWindow() {
  const closed: (() => void)[] = []
  const webContents = { send: vi.fn() }
  const window = { webContents, isDestroyed: vi.fn(() => false), once: vi.fn((_event: string, listener: () => void) => closed.push(listener)) }
  registerTransitionIpc(window as never)
  return { window, webContents, close: () => closed.forEach((listener) => listener()) }
}

function draw(signal?: AbortSignal): { result: Promise<Uint8Array> } {
  const pending = renderer.current?.(frame, signal)
  if (!pending) throw new Error('no frame renderer')
  return { result: pending }
}

describe('transition frame IPC', () => {
  beforeEach(() => { listeners.clear(); renderer.current = undefined })

  it('sends frames to the window and accepts only its own correctly sized replies', async () => {
    const { webContents } = fakeWindow()
    const { result } = draw()
    const id = webContents.send.mock.calls[0]?.[1] as string
    expect(webContents.send).toHaveBeenCalledWith('transition:frame', id, frame)
    listeners.get('transition:frame-done')?.({ sender: {} }, id, new Uint8Array(12))
    listeners.get('transition:frame-done')?.({ sender: webContents }, id, new Uint8Array(12))
    await expect(result).resolves.toHaveLength(12)
  })

  it('rejects wrong sizes, renderer failures and a closed window', async () => {
    const { webContents, close } = fakeWindow()
    const wrong = draw().result
    listeners.get('transition:frame-done')?.({ sender: webContents }, webContents.send.mock.calls[0]?.[1], new Uint8Array(3))
    await expect(wrong).rejects.toThrow('wrong size')
    const failed = draw().result
    listeners.get('transition:frame-failed')?.({ sender: webContents }, webContents.send.mock.calls[1]?.[1], 'context lost')
    await expect(failed).rejects.toThrow('context lost')
    const open = draw().result
    close()
    await expect(open).rejects.toThrow('closed')
    expect(renderer.current).toBeUndefined()
    expect(listeners.size).toBe(0)
  })

  it('times out when the renderer never answers', async () => {
    vi.useFakeTimers()
    fakeWindow()
    const { result } = draw()
    vi.advanceTimersByTime(60_000)
    await expect(result).rejects.toThrow('timed out')
    vi.useRealTimers()
  })

  it('stops waiting for a frame when the export is cancelled', async () => {
    const { webContents } = fakeWindow()
    const controller = new AbortController()
    const { result } = draw(controller.signal)
    controller.abort(new Error('Export cancelled'))
    await expect(result).rejects.toThrow('Export cancelled')
    // The renderer's late answer is ignored, and a signal that is already aborted sends nothing.
    listeners.get('transition:frame-done')?.({ sender: webContents }, webContents.send.mock.calls[0]?.[1], new Uint8Array(12))
    await expect(draw(controller.signal).result).rejects.toThrow('Export cancelled')
    expect(webContents.send).toHaveBeenCalledTimes(1)
  })

  it('refuses frames once the window or its webContents is destroyed', async () => {
    const { window, webContents } = fakeWindow()
    window.isDestroyed.mockReturnValue(true)
    Object.defineProperty(window, 'webContents', {
      configurable: true,
      get: () => {
        if (window.isDestroyed()) throw new TypeError('Object has been destroyed')
        return webContents
      }
    })
    await expect(draw().result).rejects.toThrow('closed')
    window.isDestroyed.mockReturnValue(false)
    Object.assign(webContents, { isDestroyed: () => true })
    await expect(draw().result).rejects.toThrow('closed')
    expect(webContents.send).not.toHaveBeenCalled()
  })
})
