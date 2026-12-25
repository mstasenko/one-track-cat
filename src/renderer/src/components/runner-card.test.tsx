import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

const runner = vi.hoisted(() => ({ drawPreview: vi.fn(() => true), renderExport: vi.fn(), dispose: vi.fn() }))
vi.mock('@shared/transitions/runner', () => ({ createTransitionRunner: vi.fn(() => runner) }))

import { TransitionEffectPreview } from './TransitionEffectPreview'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

describe('runner effect cards', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('draws runner effects on one context made when the picker opens, and crossfades an effect that fails', () => {
    vi.stubGlobal('WebGL2RenderingContext', Object)
    vi.stubGlobal('requestAnimationFrame', () => 0)
    const drawImage = vi.fn()
    const gl = new Proxy({ isContextLost: () => false, createTexture: () => ({}) }, {
      get: (target, key) => key in target ? target[key as keyof typeof target] : typeof key === 'string' && /^[A-Z]/.test(key) ? 1 : () => undefined
    })
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockImplementation(((kind: string) => kind === 'webgl2' ? gl : { drawImage }) as never)
    try {
      const host = document.createElement('div')
      const root = createRoot(host)
      const contexts = (): number => getContext.mock.calls.filter(([kind]) => kind === 'webgl2').length
      act(() => { root.render(<TransitionEffectPreview effect="none" label="None" mode="clip" />) })
      expect(contexts()).toBe(1)
      act(() => { root.render(<TransitionEffectPreview effect="blinds" label="Blinds" mode="clip" />) })
      expect(host.querySelector('canvas[data-runner-card="blinds"]')).not.toBeNull()
      expect(host.querySelector('.transition-preview-layer')).toBeNull()
      // Hovering the next card reuses the same context.
      act(() => { root.render(<TransitionEffectPreview effect="zipper" label="Zipper" mode="clip" />) })
      expect(runner.drawPreview).toHaveBeenLastCalledWith('zipper', 0, { from: [0, 0, 1, 1], to: [0, 0, 1, 1] }, 144 / 81, [144, 81])
      expect(drawImage).toHaveBeenCalledTimes(2)
      expect(contexts()).toBe(1)
      runner.drawPreview.mockReturnValueOnce(false)
      act(() => { root.render(<TransitionEffectPreview effect="iris-blades" label="Iris" mode="clip" />) })
      expect(host.querySelector('canvas[data-runner-card]')).toBeNull()
      expect(host.querySelector('.transition-preview-layer')).not.toBeNull()
      act(() => { root.unmount() })
    } finally { getContext.mockRestore() }
  })
})
