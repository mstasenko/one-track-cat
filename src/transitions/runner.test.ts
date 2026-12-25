import { describe, expect, it, vi } from 'vitest'
import { createTransitionRunner } from './runner'

function mockGl(overrides: Record<string, unknown> = {}): { gl: WebGL2RenderingContext; calls: Record<string, ReturnType<typeof vi.fn>> } {
  const calls: Record<string, ReturnType<typeof vi.fn>> = {}
  const fn = (name: string, impl: (...args: never[]) => unknown = () => undefined): ReturnType<typeof vi.fn> => (calls[name] = vi.fn(impl))
  const gl: Record<string, unknown> = {
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4, TEXTURE_2D: 5, TEXTURE0: 100,
    TEXTURE_WRAP_S: 6, TEXTURE_WRAP_T: 7, TEXTURE_MIN_FILTER: 8, TEXTURE_MAG_FILTER: 9, CLAMP_TO_EDGE: 10, LINEAR: 11, NEAREST: 21,
    R8: 12, RED: 13, RGBA8: 14, RGBA: 15, UNSIGNED_BYTE: 16, FRAMEBUFFER: 17, COLOR_ATTACHMENT0: 18, UNPACK_ALIGNMENT: 19, TRIANGLES: 20,
    createShader: fn('createShader', () => ({})), shaderSource: fn('shaderSource'), compileShader: fn('compileShader'),
    getShaderParameter: fn('getShaderParameter', () => true), getShaderInfoLog: fn('getShaderInfoLog', () => 'bad line'),
    deleteShader: fn('deleteShader'), createProgram: fn('createProgram', () => ({})), attachShader: fn('attachShader'),
    linkProgram: fn('linkProgram'), getProgramParameter: fn('getProgramParameter', () => true),
    getProgramInfoLog: fn('getProgramInfoLog', () => 'no link'), deleteProgram: fn('deleteProgram'),
    getUniformLocation: fn('getUniformLocation', () => ({})), useProgram: fn('useProgram'),
    uniform1f: fn('uniform1f'), uniform1i: fn('uniform1i'), uniform2f: fn('uniform2f'), uniform4f: fn('uniform4f'),
    createTexture: fn('createTexture', () => ({})), bindTexture: fn('bindTexture'), texParameteri: fn('texParameteri'),
    texImage2D: fn('texImage2D'), texSubImage2D: fn('texSubImage2D'), activeTexture: fn('activeTexture'), pixelStorei: fn('pixelStorei'),
    createFramebuffer: fn('createFramebuffer', () => ({})), bindFramebuffer: fn('bindFramebuffer'),
    framebufferTexture2D: fn('framebufferTexture2D'), viewport: fn('viewport'), drawArrays: fn('drawArrays'),
    readPixels: fn('readPixels', (...args: never[]) => {
      const out = args[6] as unknown as Uint8Array
      for (let i = 0; i < out.length; i += 1) out[i] = i % 251
    }),
    isContextLost: fn('isContextLost', () => false), deleteTexture: fn('deleteTexture'), deleteFramebuffer: fn('deleteFramebuffer'),
    FRAMEBUFFER_COMPLETE: 23, checkFramebufferStatus: fn('checkFramebufferStatus', () => 23),
    ...overrides
  }
  return { gl: gl as unknown as WebGL2RenderingContext, calls }
}

const rects = { from: [0, 0, 1, 1], to: [0, 0.1, 1, 0.8] } as const

describe('transition runner', () => {
  it('Compiles each entry once per mode and draws the preview from units 0 and 1', () => {
    const { gl, calls } = mockGl()
    const runner = createTransitionRunner(gl)
    expect(runner.drawPreview('iris-blades', 0.4, rects, 16 / 9, [960, 540])).toBe(true)
    expect(runner.drawPreview('iris-blades', 1.4, rects, 16 / 9, [960, 540])).toBe(true)
    expect(calls.linkProgram).toHaveBeenCalledTimes(1)
    expect(calls.uniform1f).toHaveBeenCalledWith(expect.anything(), 1)
    expect(calls.uniform1f).toHaveBeenCalledWith(expect.anything(), 1 / 540)
    expect(calls.uniform4f).toHaveBeenCalledWith(expect.anything(), 0, 0.1, 1, 0.8)
    expect(calls.uniform4f).toHaveBeenCalledWith(expect.anything(), 0, 0, 960, 540)
    expect(calls.drawArrays).toHaveBeenCalledWith(20, 0, 3)
    runner.dispose()
    expect(calls.deleteProgram).toHaveBeenCalledTimes(1)
    expect(calls.deleteTexture).toHaveBeenCalledTimes(5)
    expect(calls.deleteFramebuffer).toHaveBeenCalledTimes(2)
  })

  it('Reports a shader that does not compile or link as no preview', () => {
    const { gl } = mockGl({ getShaderParameter: vi.fn((shader: unknown) => shader !== 'fragment'), createShader: vi.fn((type: number) => type === 2 ? 'fragment' : 'vertex') })
    expect(createTransitionRunner(gl).drawPreview('blinds', 0.5, rects, 1, [100, 100])).toBe(false)
    const unlinked = mockGl({ getProgramParameter: vi.fn(() => false) })
    expect(() => createTransitionRunner(unlinked.gl).renderExport('blinds', 0.5, 8, 4, new Uint8Array(8 * 4 * 3))).toThrow('did not link: no link')
    const failing = mockGl({ getShaderParameter: vi.fn(() => false) })
    expect(() => createTransitionRunner(failing.gl).renderExport('blinds', 0.5, 8, 4, new Uint8Array(8 * 4 * 3))).toThrow('did not compile: bad line')
  })

  it('Draws the entry to a full-size picture, then packs it to NV12 rows of exactly the frame width', () => {
    const { gl, calls } = mockGl()
    const runner = createTransitionRunner(gl)
    const out = runner.renderExport('crt-power', 0.5, 6, 4, new Uint8Array(6 * 4 * 3))
    expect(calls.texImage2D).toHaveBeenCalledWith(5, 0, 12, 6, 8, 0, 13, 16, expect.any(Uint8Array))
    expect(calls.texImage2D).toHaveBeenCalledWith(5, 0, 12, 3, 4, 0, 13, 16, expect.any(Uint8Array))
    expect(calls.texImage2D).toHaveBeenCalledWith(5, 0, 14, 6, 4, 0, 15, 16, null)
    expect(calls.texImage2D).toHaveBeenCalledWith(5, 0, 14, 2, 6, 0, 15, 16, null)
    expect(calls.viewport?.mock.calls.slice(-2)).toEqual([[0, 0, 6, 4], [0, 0, 2, 6]])
    expect(calls.drawArrays).toHaveBeenCalledTimes(2)
    expect(calls.texParameteri).toHaveBeenCalledWith(5, 8, 21)
    expect(calls.uniform1i).toHaveBeenCalledWith(expect.anything(), 3)
    expect(out).toHaveLength(6 * 6)
    // Two texels (8 bytes) per readback row, of which the first 6 are the row.
    expect([...out.subarray(6, 12)]).toEqual([8, 9, 10, 11, 12, 13])
    runner.renderExport('crt-power', 0.6, 6, 4, new Uint8Array(6 * 4 * 3))
    expect(calls.framebufferTexture2D).toHaveBeenCalledTimes(2)
    // The second frame of the same size only replaces the plane texels.
    expect(calls.texImage2D).toHaveBeenCalledTimes(5)
    expect(calls.texSubImage2D).toHaveBeenCalledTimes(3)
    expect(calls.texSubImage2D).toHaveBeenCalledWith(5, 0, 0, 0, 6, 8, 13, 16, expect.any(Uint8Array))
    expect(calls.linkProgram).toHaveBeenCalledTimes(2)
    // The endpoints copy the planes: only the packing pass runs.
    runner.renderExport('crt-power', 0, 6, 4, new Uint8Array(6 * 4 * 3))
    runner.renderExport('crt-power', 1, 6, 4, new Uint8Array(6 * 4 * 3))
    expect(calls.drawArrays).toHaveBeenCalledTimes(6)
    const aligned = runner.renderExport('crt-power', 0.6, 8, 2, new Uint8Array(8 * 2 * 3))
    expect(aligned).toHaveLength(8 * 3)
  })

  it('Refuses odd sizes, wrong byte counts, undrawable targets and a lost context', () => {
    const { gl } = mockGl()
    const runner = createTransitionRunner(gl)
    expect(() => runner.renderExport('blinds', 0.5, 7, 4, new Uint8Array(84))).toThrow('even width and height')
    expect(() => runner.renderExport('blinds', 0.5, 8, 4, new Uint8Array(10))).toThrow('wrong size')
    const incomplete = mockGl({ checkFramebufferStatus: vi.fn(() => 0) })
    expect(() => createTransitionRunner(incomplete.gl).renderExport('blinds', 0.5, 8, 4, new Uint8Array(96))).toThrow('could not draw into')
    const lost = mockGl({ isContextLost: vi.fn(() => true) })
    expect(() => createTransitionRunner(lost.gl).renderExport('blinds', 0.5, 8, 4, new Uint8Array(96))).toThrow('context was lost')
  })
})
