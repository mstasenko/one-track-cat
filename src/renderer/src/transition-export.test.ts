import { afterEach, describe, expect, it, vi } from 'vitest'

const runner = vi.hoisted(() => ({ renderExport: vi.fn(() => new Uint8Array(6)), drawPreview: vi.fn(), dispose: vi.fn() }))
vi.mock('@shared/transitions/runner', () => ({ createTransitionRunner: vi.fn(() => runner) }))

import { createTransitionRunner } from '@shared/transitions/runner'
import { renderTransitionFrame } from './transition-export'

const frame = { effect: 'blinds' as const, progress: 0.25, width: 2, height: 2, pictures: new Uint8Array(12) }

describe('export transition frames', () => {
  afterEach(() => vi.restoreAllMocks())

  it('refuses to draw without WebGL2', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    expect(() => renderTransitionFrame(frame)).toThrow('WebGL2 is unavailable')
  })

  it('draws with one runner and replaces it after a lost context', () => {
    let lost = false
    const loseContext = vi.fn()
    const gl = { isContextLost: () => lost, getExtension: () => ({ loseContext }) }
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(gl as never)
    expect(renderTransitionFrame(frame)).toHaveLength(6)
    renderTransitionFrame(frame)
    expect(createTransitionRunner).toHaveBeenCalledTimes(1)
    expect(runner.renderExport).toHaveBeenCalledWith('blinds', 0.25, 2, 2, frame.pictures)
    lost = true
    renderTransitionFrame(frame)
    expect(runner.dispose).toHaveBeenCalledTimes(1)
    expect(loseContext).not.toHaveBeenCalled()
    expect(createTransitionRunner).toHaveBeenCalledTimes(2)
  })

  it('gives the export context and its targets back once no frame was asked for a while', () => {
    vi.useFakeTimers()
    try {
      const loseContext = vi.fn()
      const gl = { isContextLost: () => false, getExtension: () => ({ loseContext }) }
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(gl as never)
      renderTransitionFrame(frame)
      runner.dispose.mockClear()
      loseContext.mockClear()
      const created = vi.mocked(createTransitionRunner).mock.calls.length
      vi.advanceTimersByTime(29_000)
      renderTransitionFrame(frame)
      vi.advanceTimersByTime(29_000)
      expect(runner.dispose).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1_000)
      expect(runner.dispose).toHaveBeenCalledTimes(1)
      expect(loseContext).toHaveBeenCalledTimes(1)
      renderTransitionFrame(frame)
      expect(createTransitionRunner).toHaveBeenCalledTimes(created + 1)
    } finally { vi.useRealTimers() }
  })
})
