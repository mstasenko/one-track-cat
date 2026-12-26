import { ipcMain, type BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import type { TransitionFrameRequest } from '../types'
import { setTransitionFrameRenderer } from './transition-render'

// Software GL draws a 4K frame of the heaviest entry in a few seconds; a renderer that is gone never answers.
const frameTimeoutMs = 60_000

/** Lets exports draw runner transitions in this window's renderer, which owns the WebGL2 runner. */
export function registerTransitionIpc(window: BrowserWindow): void {
  const pending = new Map<string, { resolve: (data: Uint8Array) => void; reject: (error: Error) => void; size: number }>()
  const settle = (id: unknown, action: (entry: NonNullable<ReturnType<typeof pending.get>>) => void): void => {
    const entry = typeof id === 'string' ? pending.get(id) : undefined
    if (!entry || typeof id !== 'string') return
    pending.delete(id)
    action(entry)
  }
  const done = (event: Electron.IpcMainEvent, id: unknown, data: unknown): void => {
    if (event.sender !== window.webContents) return
    settle(id, (entry) => data instanceof Uint8Array && data.length === entry.size
      ? entry.resolve(data)
      : entry.reject(new Error('A rendered transition frame has the wrong size')))
  }
  const failed = (event: Electron.IpcMainEvent, id: unknown, message: unknown): void => {
    if (event.sender !== window.webContents) return
    settle(id, (entry) => entry.reject(new Error(`Could not draw the transition: ${String(message).slice(0, 500)}`)))
  }
  ipcMain.on('transition:frame-done', done)
  ipcMain.on('transition:frame-failed', failed)
  setTransitionFrameRenderer((frame: TransitionFrameRequest, signal?: AbortSignal) => new Promise<Uint8Array>((resolve, reject) => {
    if (window.isDestroyed() || (window.webContents as { isDestroyed?: () => boolean }).isDestroyed?.()) {
      reject(new Error('The app window closed while rendering a transition'))
      return
    }
    if (signal?.aborted) {
      reject(signal.reason as Error)
      return
    }
    const id = randomUUID()
    const timer = setTimeout(() => settle(id, (entry) => entry.reject(new Error('Drawing a transition frame timed out'))), frameTimeoutMs)
    // A cancelled export stops waiting for its frame at once instead of after the timeout; a late reply is ignored.
    const abort = (): void => settle(id, (entry) => entry.reject(signal?.reason as Error))
    const cleanup = (): void => { clearTimeout(timer); signal?.removeEventListener('abort', abort) }
    signal?.addEventListener('abort', abort, { once: true })
    pending.set(id, {
      resolve: (data) => { cleanup(); resolve(data) },
      reject: (error) => { cleanup(); reject(error) },
      size: frame.width * frame.height * 1.5
    })
    window.webContents.send('transition:frame', id, frame)
  }))
  window.once('closed', () => {
    ipcMain.removeListener('transition:frame-done', done)
    ipcMain.removeListener('transition:frame-failed', failed)
    setTransitionFrameRenderer(undefined)
    for (const id of [...pending.keys()]) settle(id, (entry) => entry.reject(new Error('The app window closed while rendering a transition')))
  })
}
