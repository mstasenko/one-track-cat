import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, vi } from 'vitest'
import type { OnlineTemplate, TemplateCategory, TemplateSource } from '@shared/online-templates'
import type { AssetItem } from '@shared/types'
import { OnlineTemplates } from './OnlineTemplates'

// The OnlineTemplates suites share one harness: a mocked window.otc, fake timers and a stubbed media load per test.
export interface TemplatesApi {
  searchTemplates: ReturnType<typeof vi.fn<(source: TemplateSource, category: TemplateCategory, query: string) => Promise<OnlineTemplate[]>>>
  importTemplate: ReturnType<typeof vi.fn<(source: TemplateSource, id: string) => Promise<AssetItem>>>
  openTemplatePage: ReturnType<typeof vi.fn<(source: TemplateSource, id: string) => Promise<void>>>
}

export type MountOverrides = Partial<{
  category: TemplateCategory
  query: string
  projectId: string
  onAsset: (asset: AssetItem) => void
  onError: (message: string) => void
  children: ReactNode
}>

let root: Root | undefined
let container: HTMLDivElement | undefined
let originalLoad: PropertyDescriptor | undefined

/** Registers the per-test setup and teardown. The returned API object stays the same; each test refills it with fresh mocks. */
export function installTemplatesApi(imported: AssetItem): TemplatesApi {
  const api = {} as TemplatesApi
  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    vi.useFakeTimers()
    Object.assign(api, {
      searchTemplates: vi.fn<(source: TemplateSource, category: TemplateCategory, query: string) => Promise<OnlineTemplate[]>>().mockResolvedValue([]),
      importTemplate: vi.fn<(source: TemplateSource, id: string) => Promise<AssetItem>>().mockResolvedValue(imported),
      openTemplatePage: vi.fn<(source: TemplateSource, id: string) => Promise<void>>().mockResolvedValue(undefined)
    })
    Object.defineProperty(window, 'otc', { configurable: true, writable: true, value: api })
    originalLoad = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'load')
    Object.defineProperty(HTMLMediaElement.prototype, 'load', { configurable: true, value: vi.fn() })
  })
  afterEach(() => {
    unmount()
    container?.remove()
    container = undefined
    if (originalLoad) Object.defineProperty(HTMLMediaElement.prototype, 'load', originalLoad)
    else delete (HTMLMediaElement.prototype as Partial<HTMLMediaElement>).load
    originalLoad = undefined
    vi.useRealTimers()
    vi.restoreAllMocks()
  })
  return api
}

export function mount(overrides: MountOverrides = {}): HTMLDivElement {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  rerender(overrides)
  return container
}

/** Renders the mounted component with these props; omitted ones take these defaults. */
export function rerender(overrides: MountOverrides): void {
  const { children, ...props } = overrides
  act(() => {
    root?.render(<OnlineTemplates category="image" query="cat" projectId="project-a" onAsset={vi.fn()} onError={vi.fn()} {...props}>
      {children}
    </OnlineTemplates>)
  })
}

export function unmount(): void {
  if (root) act(() => { root?.unmount() })
  root = undefined
}

export async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

export function importButton(app: HTMLDivElement, id: string): HTMLButtonElement {
  const button = app.querySelector(`[data-template-id="${id}"]`)
  if (!(button instanceof HTMLButtonElement)) throw new Error(`Template ${id} missing`)
  return button
}

export function mouseOver(target: HTMLElement, relatedTarget: EventTarget | null = null): void {
  target.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget }))
}

export function mouseOut(target: HTMLElement, relatedTarget: EventTarget | null = null): void {
  target.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget }))
}

export function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}
