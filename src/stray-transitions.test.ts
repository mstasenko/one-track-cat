import { it, expect, vi } from 'vitest'
import { strayTexture, shaderVersion, strayBranch } from './stray-gl'
import { strayChannel } from './stray-transitions'
import { drawStrayLight } from './stray-frame'
import { strayEffects, evaluateStrayPixel, strayGrid, straySampler } from './stray-transitions'
import { strayFrame, strayMaskImage } from './stray-frame'
import { strayTransitionFilters } from './stray-filters'

for (const effect of strayEffects) {
  for (const ratio of [16 / 9, 9 / 16]) {
    it(`${effect} has pure heads and tails at ${ratio}`, () => {
      const [w, h] = strayGrid(ratio)
      for (const progress of [0, 0.01, 1 / 32, 31 / 32, 0.99, 1]) {
        const { atlas } = strayFrame(effect, progress, ratio)
        const expected = progress > 0.5 ? 255 : 0
        const m = atlas.subarray(0, w * h * 4)
        expect(m.every((v, i) => i % 4 !== 0 || v === expected)).toBe(true)
        expect(atlas.subarray(w * h * 4).every(v => v === 0)).toBe(true)
      }
    })

    it(`${effect} reveals monotonically, lights the edge and draws an SVG at ${ratio}`, () => {
      const [w, h] = strayGrid(ratio)
      const previous = new Uint8Array(w * h)
      for (const progress of [0.04, 0.25, 0.5, 0.75, 0.96]) {
        const sample = straySampler(effect, progress, ratio)
        const { atlas } = strayFrame(effect, progress, ratio)
        let sum = 0
        let lit = 0
        for (let i = 0; i < w * h; i++) {
          const x = i % w
          const y = Math.floor(i / w)
          const s = sample(x, y)
          const m = Math.round(255 * s.mix)
          if (m < (previous[i] ?? 0) || m !== atlas[i * 4]) throw new Error('Inconsistent reveal')
          previous[i] = m
          sum += s.mix
          lit += s.a
        }
        expect(evaluateStrayPixel(effect, 1, 1, progress, ratio)).toEqual(sample(w - 1, h - 1))
        if (progress === 0.5) {
          expect(sum).toBeGreaterThan(0.1 * w * h)
          expect(sum).toBeLessThan(0.9 * w * h)
          expect(lit).toBeGreaterThan(100)
          expect(decodeURIComponent(strayMaskImage(effect, progress, ratio))).toContain('<path')
        }
      }
    })

    it(`${effect} uses bounded pure control expressions at ${ratio}`, () => {
      const [w, h] = strayGrid(ratio)
      const steps = strayTransitionFilters(effect, '[a]', '[b]', 'out', '[mixed]', 30, 0.35, w * 12, h * 12)
      const graph = steps?.join(';') ?? ''
      expect(graph).toContain(`s=${w}x${h}`)
      expect(graph).toContain('extractplanes=r+g+b')
      expect(graph).toContain('N/10.5')
      expect(graph).not.toMatch(/\b(st|ld|random)\(/)
      expect(graph).toMatch(/format=yuv420p\[mixed\]$/)
    })
  }
}
it('declines an unknown effect', () => {
  expect(strayTransitionFilters('fade', '[a]', '[b]', 'o', '[mixed]', 25, 1, 160, 90)).toBeNull()
})
it('rounds the base to an eight-bit sample before applying the glow', () => {
  expect(strayChannel(0, 1, 0.51, 0, 0.25)).toBe(1)
  expect(strayChannel(0, 255, 0.5, 0, 0.5)).toBe(64)
})

it('uploads both halves of the atlas and releases the texture', () => {
  const texture = {}
  const gl = {
    getUniformLocation: vi.fn(), activeTexture: vi.fn(), createTexture: vi.fn(() => texture),
    bindTexture: vi.fn(), texParameteri: vi.fn(), texImage2D: vi.fn(),
    uniform1i: vi.fn(), deleteTexture: vi.fn()
  }
  const layer = strayTexture(gl as unknown as WebGLRenderingContext, {})
  layer.update('cyberscan', 0.5, 16 / 9)
  expect(gl.createTexture).not.toHaveBeenCalled()
  layer.update('straysentinel', 0.5, 16 / 9)
  layer.update('straydigitize', 0.5, 9 / 16)
  expect(gl.createTexture).toHaveBeenCalledTimes(1)
  expect(gl.texImage2D.mock.calls[1]?.slice(3, 5)).toEqual([90, 320])
  expect(gl.texImage2D.mock.calls[1]?.[8]).toBe(strayFrame('straydigitize', 0.5, 9 / 16).atlas)
  layer.dispose()
  expect(gl.deleteTexture).toHaveBeenCalledWith(texture)
})

it('emits a consistent shader dialect', () => {
  const frag = shaderVersion(strayBranch, false, true)
  expect(frag).toContain('#version 300 es')
  expect(frag).toContain('texture(uStray')
  expect(frag).not.toContain('gl_FragColor')
  expect(shaderVersion('attribute vec2 aPos;', true, true)).toContain('in vec2 aPos;')
  expect(shaderVersion(strayBranch, false, false)).toBe(strayBranch)
})

it('places only the light plane on the separate CSS fallback canvas', () => {
  const frame = strayFrame('strayneon', 0.5, 9 / 16)
  const data = new Uint8ClampedArray(4 * 90 * 160)
  const ctx = { createImageData: () => ({ data }), putImageData: vi.fn() }
  drawStrayLight(ctx as unknown as CanvasRenderingContext2D, frame)
  expect(ctx.putImageData).toHaveBeenCalledOnce()
  expect(data.every((v, i) => v === frame.atlas[data.length + i])).toBe(true)
})
