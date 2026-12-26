import { resolve } from 'node:path'

interface InstanceApp {
  requestSingleInstanceLock(): boolean
  quit(): void
}

interface OpenTarget {
  send(channel: string, path: string): void
  isDestroyed?: () => boolean
}

interface LaunchWindow {
  isDestroyed(): boolean
  isMinimized(): boolean
  restore(): void
  focus(): void
  webContents: OpenTarget
}

interface HiddenWindow {
  isDestroyed?: () => boolean
  isVisible(): boolean
  show(): void
  once(event: 'ready-to-show', listener: () => void): unknown
  webContents: { once(event: 'did-finish-load', listener: () => void): unknown }
}

/**
 * A second process would share userData: its project switch clears narration, face previews and proxies that the first
 * project still uses, and both write editor-state.json. Only the first process runs; later launches hand it their video.
 */
export function claimSingleInstance(app: InstanceApp): boolean {
  if (app.requestSingleInstanceLock()) return true
  app.quit()
  return false
}

/**
 * Videos of desktop launches wait here until the renderer has restored its project and listens (app:open-ready): one
 * sent earlier is lost, and the renderer can only ask before replacing a project it knows about. The newest open wins:
 * each one replaces the whole project, so an older waiting one would only be asked about and then replaced.
 */
export class LaunchOpens {
  private pending: string | undefined
  private listener: OpenTarget | undefined

  offer(target: OpenTarget, path: string): void {
    if (target.isDestroyed?.()) {
      this.forget(target)
      return
    }
    if (this.listener === target) target.send('app:open-path', path)
    else this.pending = path
  }

  /** The renderer is ready: later opens go straight to it, and the one that waited is its answer. */
  take(target: OpenTarget): string | null {
    this.listener = target
    const path = this.pending ?? null
    this.pending = undefined
    return path
  }

  /** A reloading page listens again only after its next take. */
  forget(target: OpenTarget): void {
    if (this.listener === target) this.listener = undefined
  }
}

/** Shows the running window and offers it the video of a later launch, resolved against that launch's directory. */
export async function openSecondLaunch(
  window: LaunchWindow | undefined,
  video: string | undefined,
  workingDirectory: string,
  allowRead: (path: string) => Promise<string>,
  opens: LaunchOpens
): Promise<void> {
  if (!window || window.isDestroyed()) return
  if (window.isMinimized()) window.restore()
  window.focus()
  if (video) {
    const authorized = await allowRead(resolve(workingDirectory, video))
    if (!window.isDestroyed() && !window.webContents.isDestroyed?.()) opens.offer(window.webContents, authorized)
  }
}

/**
 * Shows a window created hidden once its page has painted (ready-to-show), so it opens without an empty frame, or once
 * the page has loaded, whichever comes first; its background colour fills it until it paints. On Wayland a window that
 * was never shown draws a single frame: when that frame came before the page (a slow start under load), the page did
 * not paint, ready-to-show never came and the window never appeared (in 11 of 240 launches of an e2e test).
 */
export function showWhenReady(window: HiddenWindow): void {
  const show = (): void => { if (!window.isDestroyed?.() && !window.isVisible()) window.show() }
  window.once('ready-to-show', show)
  window.webContents.once('did-finish-load', show)
}
