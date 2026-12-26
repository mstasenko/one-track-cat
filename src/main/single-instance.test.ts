import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { claimSingleInstance, LaunchOpens, openSecondLaunch, showWhenReady } from './single-instance'

type Spy = ReturnType<typeof vi.fn>

function launchWindow(minimized = false): {
  window: NonNullable<Parameters<typeof openSecondLaunch>[0]>; restore: Spy; focus: Spy; send: Spy
} {
  const restore = vi.fn()
  const focus = vi.fn()
  const send = vi.fn()
  return { window: { isDestroyed: () => false, isMinimized: () => minimized, restore, focus, webContents: { send } }, restore, focus, send }
}

describe('single application instance', () => {
  it('keeps the first process and quits a later one', () => {
    const first = { requestSingleInstanceLock: vi.fn(() => true), quit: vi.fn() }
    const second = { requestSingleInstanceLock: vi.fn(() => false), quit: vi.fn() }
    expect(claimSingleInstance(first)).toBe(true)
    expect(first.quit).not.toHaveBeenCalled()
    expect(claimSingleInstance(second)).toBe(false)
    expect(second.quit).toHaveBeenCalledOnce()
  })

  it('opens the video of a later launch in the running window', async () => {
    const window = launchWindow(true)
    const opens = new LaunchOpens()
    expect(opens.take(window.window.webContents)).toBeNull()
    const allowRead = vi.fn((path: string) => Promise.resolve(path))
    await openSecondLaunch(window.window, 'clips/game.mp4', '/home/player', allowRead, opens)
    expect(window.restore).toHaveBeenCalledOnce()
    expect(window.focus).toHaveBeenCalledOnce()
    expect(allowRead).toHaveBeenCalledWith('/home/player/clips/game.mp4')
    expect(window.send).toHaveBeenCalledExactlyOnceWith('app:open-path', '/home/player/clips/game.mp4')
  })

  it('holds launches until the renderer is ready, keeps the newest, and holds again while the page reloads', async () => {
    const window = launchWindow()
    const opens = new LaunchOpens()
    const allowRead = (path: string): Promise<string> => Promise.resolve(path)
    // A launch during startup used to be sent before the renderer listened, and was lost.
    await openSecondLaunch(window.window, '/a.mp4', '/', allowRead, opens)
    await openSecondLaunch(window.window, '/b.mp4', '/', allowRead, opens)
    expect(window.send).not.toHaveBeenCalled()
    expect(opens.take(window.window.webContents)).toBe('/b.mp4')
    expect(opens.take(window.window.webContents)).toBeNull()
    opens.forget(window.window.webContents)
    await openSecondLaunch(window.window, '/c.mp4', '/', allowRead, opens)
    expect(window.send).not.toHaveBeenCalled()
    expect(opens.take(window.window.webContents)).toBe('/c.mp4')
  })

  it('only focuses without a video and ignores a missing or closed window', async () => {
    const window = launchWindow()
    const opens = new LaunchOpens()
    const allowRead = vi.fn((path: string) => Promise.resolve(path))
    await openSecondLaunch(window.window, undefined, '/home/player', allowRead, opens)
    expect(window.restore).not.toHaveBeenCalled()
    expect(window.focus).toHaveBeenCalledOnce()
    expect(window.send).not.toHaveBeenCalled()
    await openSecondLaunch(undefined, '/game.mp4', '/', allowRead, opens)
    const closed = launchWindow().window
    await openSecondLaunch({ ...closed, isDestroyed: () => true }, '/game.mp4', '/', allowRead, opens)
    expect(allowRead).not.toHaveBeenCalled()
  })

  it('does not send to a window or webContents destroyed before or during allowRead', async () => {
    let destroyed = false
    const { window, send } = launchWindow()
    const target = { ...window.webContents, isDestroyed: () => destroyed }
    const closingWindow = { ...window, isDestroyed: () => destroyed, webContents: target }
    const opens = new LaunchOpens()
    opens.take(target)
    await openSecondLaunch(closingWindow, '/clip.mp4', '/', (path) => {
      destroyed = true
      return Promise.resolve(path)
    }, opens)
    expect(send).not.toHaveBeenCalled()
    opens.offer(target, '/later.mp4')
    expect(send).not.toHaveBeenCalled()
    expect(opens.take(launchWindow().window.webContents)).toBeNull()
  })
})

describe('the window of the first launch', () => {
  function hiddenWindow(): { window: EventEmitter & Parameters<typeof showWhenReady>[0]; show: Spy; contents: EventEmitter } {
    let visible = false
    const show = vi.fn(() => { visible = true })
    const contents = new EventEmitter()
    return { window: Object.assign(new EventEmitter(), { isVisible: () => visible, show, webContents: contents }), show, contents }
  }

  // On Wayland a window that was never shown draws one frame: when it came before the page, ready-to-show never came,
  // and the window never appeared.
  it('shows once its page has loaded when ready-to-show does not come', () => {
    const { window, show, contents } = hiddenWindow()
    showWhenReady(window)
    expect(show).not.toHaveBeenCalled()
    contents.emit('did-finish-load')
    expect(show).toHaveBeenCalledOnce()
  })

  it('shows on ready-to-show when it comes first, and only once', () => {
    const { window, show, contents } = hiddenWindow()
    showWhenReady(window)
    window.emit('ready-to-show')
    contents.emit('did-finish-load')
    contents.emit('did-finish-load')
    expect(show).toHaveBeenCalledOnce()
  })

  it('does not show a window that was destroyed before loading finished', () => {
    const { window, show, contents } = hiddenWindow()
    showWhenReady(Object.assign(window, { isDestroyed: () => true }))
    contents.emit('did-finish-load')
    expect(show).not.toHaveBeenCalled()
  })
})
