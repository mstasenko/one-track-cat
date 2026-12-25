import { describe, expect, it, vi } from 'vitest'
import { alleyEffects } from '@shared/alley-transitions'
import { createWebGlTransitionRenderer, isGpuTransitionEffect } from './transition-webgl'

function mockWebGl(overrides: Partial<Record<string, unknown>> = {}): {
  gl: WebGLRenderingContext
  spies: {
    drawArrays: ReturnType<typeof vi.fn>
    clear: ReturnType<typeof vi.fn>
    isContextLost: ReturnType<typeof vi.fn>
    deleteProgram: ReturnType<typeof vi.fn>
    deleteTexture: ReturnType<typeof vi.fn>
    deleteBuffer: ReturnType<typeof vi.fn>
  }
} {
  const drawArrays = vi.fn()
  const clear = vi.fn()
  const isContextLost = vi.fn(() => false)
  const deleteProgram = vi.fn()
  const deleteTexture = vi.fn()
  const deleteBuffer = vi.fn()
  const gl: Record<string, unknown> = {
    VERTEX_SHADER: 35633,
    FRAGMENT_SHADER: 35632,
    COMPILE_STATUS: 35713,
    LINK_STATUS: 35714,
    ARRAY_BUFFER: 34962,
    STATIC_DRAW: 35044,
    TEXTURE_2D: 3553,
    TEXTURE0: 33984,
    TEXTURE1: 33985,
    TEXTURE_WRAP_S: 10242,
    TEXTURE_WRAP_T: 10243,
    TEXTURE_MIN_FILTER: 10241,
    TEXTURE_MAG_FILTER: 10240,
    CLAMP_TO_EDGE: 33071,
    LINEAR: 9729,
    RGBA: 6408,
    UNSIGNED_BYTE: 5121,
    FLOAT: 5126,
    TRIANGLE_STRIP: 5,
    COLOR_BUFFER_BIT: 16384,
    createShader: vi.fn(() => ({})),
    shaderSource: vi.fn(),
    compileShader: vi.fn(),
    getShaderParameter: vi.fn(() => true),
    deleteShader: vi.fn(),
    createProgram: vi.fn(() => ({})),
    attachShader: vi.fn(),
    linkProgram: vi.fn(),
    getProgramParameter: vi.fn(() => true),
    deleteProgram,
    createBuffer: vi.fn(() => ({})),
    deleteBuffer,
    bindBuffer: vi.fn(),
    bufferData: vi.fn(),
    createTexture: vi.fn(() => ({})),
    deleteTexture,
    activeTexture: vi.fn(),
    bindTexture: vi.fn(),
    texParameteri: vi.fn(),
    texImage2D: vi.fn(),
    getAttribLocation: vi.fn(() => 0),
    getUniformLocation: vi.fn(() => ({})),
    isContextLost,
    viewport: vi.fn(),
    clearColor: vi.fn(),
    clear,
    useProgram: vi.fn(),
    enableVertexAttribArray: vi.fn(),
    vertexAttribPointer: vi.fn(),
    uniform1i: vi.fn(),
    uniform1f: vi.fn(),
    uniform2f: vi.fn(),
    uniform4f: vi.fn(),
    drawArrays,
    ...overrides
  }
  return {
    gl: gl as unknown as WebGLRenderingContext,
    spies: { drawArrays, clear, isContextLost, deleteProgram, deleteTexture, deleteBuffer }
  }
}

function makeVideo(readyState: number, width = 1920, height = 1080): HTMLVideoElement {
  const video = document.createElement('video')
  Object.defineProperty(video, 'readyState', { value: readyState, configurable: true })
  Object.defineProperty(video, 'videoWidth', { value: width, configurable: true })
  Object.defineProperty(video, 'videoHeight', { value: height, configurable: true })
  return video
}

describe('transition-webgl GPU preview renderer', () => {
  it('identifies all 12 GPU shader transitions including pixelize', () => {
    for (const effect of ['vortex', 'ripple', 'shockwave', 'cyberglitch', 'cyberscan', 'holowipe', 'datamosh', 'pixelize', ...alleyEffects] as const) {
      expect(isGpuTransitionEffect(effect)).toBe(true)
    }
    expect(isGpuTransitionEffect('fade')).toBe(false)
    expect(isGpuTransitionEffect('rainbowtrail')).toBe(false)
    expect(isGpuTransitionEffect(undefined)).toBe(false)
  })

  it('renders full-resolution frames, handles Short/contain/cover/black sources, and disposes cleanly', () => {
    const { gl, spies } = mockWebGl()
    const canvas = document.createElement('canvas')
    Object.defineProperty(canvas, 'clientWidth', { value: 960, configurable: true })
    Object.defineProperty(canvas, 'clientHeight', { value: 540, configurable: true })
    vi.spyOn(canvas, 'getContext').mockReturnValue(gl)

    const renderer = createWebGlTransitionRenderer(canvas)
    expect(renderer).not.toBeNull()

    const outVideo = makeVideo(4, 1920, 1080)
    const inPortrait = makeVideo(4, 1080, 1920)
    expect(renderer?.render({
      effect: 'vortex',
      progress: 0.5,
      canvas: { width: 1920, height: 1080 },
      fit: 'contain',
      outgoing: outVideo,
      incoming: inPortrait
    })).toBe(true)
    expect(canvas.width).toBe(960)
    expect(canvas.height).toBe(540)
    expect(spies.drawArrays).toHaveBeenCalledTimes(1)

    expect(renderer?.render({
      effect: 'pixelize',
      progress: 0.5,
      canvas: { width: 1920, height: 1080 },
      fit: 'contain',
      outgoing: outVideo,
      incoming: inPortrait
    })).toBe(true)
    expect(spies.drawArrays).toHaveBeenCalledTimes(2)

    // Cover + portrait Short crop + black-screen range source.
    expect(renderer?.render({
      effect: 'datamosh',
      progress: 0.4,
      canvas: { width: 1080, height: 1920 },
      fit: 'cover',
      shortPosition: 0.5,
      outgoing: 'black',
      incoming: outVideo
    })).toBe(true)
    expect(spies.drawArrays).toHaveBeenCalledTimes(3)

    // Unloaded video clears cleanly without drawing stale pixels.
    expect(renderer?.render({
      effect: 'cyberglitch',
      progress: 0.3,
      canvas: { width: 1920, height: 1080 },
      fit: 'cover',
      outgoing: makeVideo(0),
      incoming: outVideo
    })).toBe(false)
    expect(spies.clear).toHaveBeenCalledTimes(1)

    // Context loss returns false cleanly.
    spies.isContextLost.mockReturnValue(true)
    expect(renderer?.render({
      effect: 'ripple',
      progress: 0.5,
      canvas: { width: 1920, height: 1080 },
      fit: 'contain',
      outgoing: outVideo,
      incoming: outVideo
    })).toBe(false)

    renderer?.dispose()
    expect(spies.deleteProgram).toHaveBeenCalledTimes(1)
    expect(spies.deleteTexture).toHaveBeenCalledTimes(2)
    expect(spies.deleteBuffer).toHaveBeenCalledTimes(1)
  })

  it('draws runner transitions with the shared runner on WebGL2 and declines them on WebGL1', () => {
    expect(isGpuTransitionEffect('iris-blades')).toBe(true)
    const extra = {
      TRIANGLES: 4, createFramebuffer: vi.fn(() => ({})), deleteFramebuffer: vi.fn(), uniform2f: vi.fn(),
      getShaderInfoLog: vi.fn(() => ''), getProgramInfoLog: vi.fn(() => '')
    }
    const { gl, spies } = mockWebGl(extra)
    const canvas = document.createElement('canvas')
    vi.spyOn(canvas, 'getContext').mockImplementation(((kind: string) => kind === 'webgl2' ? gl : null) as never)
    const renderer = createWebGlTransitionRenderer(canvas)
    const video = makeVideo(4)
    const params = { effect: 'iris-blades', progress: 0.5, canvas: { width: 1920, height: 1080 }, fit: 'contain', outgoing: video, incoming: video } as const
    expect(renderer?.render(params)).toBe(true)
    expect(renderer?.render(params)).toBe(true)
    expect(spies.drawArrays).toHaveBeenLastCalledWith(4, 0, 3)
    renderer?.dispose()
    expect(spies.deleteProgram).toHaveBeenCalledTimes(2)

    const legacyOnly = document.createElement('canvas')
    const gl1 = mockWebGl(extra)
    vi.spyOn(legacyOnly, 'getContext').mockImplementation(((kind: string) => kind === 'webgl' ? gl1.gl : null) as never)
    expect(createWebGlTransitionRenderer(legacyOnly)?.render(params)).toBe(false)
    expect(gl1.spies.drawArrays).not.toHaveBeenCalled()
  })

  it('displaces Shockwave and Cyberpunk glitch by the pixels export uses at the project size', () => {
    const uniform1f = vi.fn()
    const uniform2f = vi.fn()
    const { gl } = mockWebGl({ uniform1f, uniform2f, getUniformLocation: vi.fn((_program: unknown, name: string) => name) })
    const canvas = document.createElement('canvas')
    vi.spyOn(canvas, 'getContext').mockReturnValue(gl)
    const renderer = createWebGlTransitionRenderer(canvas)
    const video = makeVideo(4)
    const draw = (effect: 'shockwave' | 'cyberglitch'): unknown => {
      renderer?.render({ effect, progress: 0.5, canvas: { width: 1920, height: 1080 }, fit: 'contain', outgoing: video, incoming: video })
      return uniform1f.mock.calls.filter(([name]) => name === 'uDisplacePx').at(-1)?.[1]
    }
    // Export caps them at 1080p: 108 px of push (0.14 x 1080 = 151) and 64 px of tear (0.08 x 1080 = 86).
    expect(draw('shockwave')).toBe(108)
    expect(draw('cyberglitch')).toBe(64)
    expect(uniform2f).toHaveBeenLastCalledWith('uCanvas', 1920, 1080)
  })

  it('keeps the incoming video on unit 1 when the first runner draw creates the runner', () => {
    let active = 0
    let next = 0
    const bound = new Map<number, unknown>()
    const uploaded = new Map<number, unknown>()
    const seen: unknown[] = []
    const { gl } = mockWebGl({
      TRIANGLES: 4, createFramebuffer: vi.fn(() => ({})), deleteFramebuffer: vi.fn(), uniform2f: vi.fn(),
      getShaderInfoLog: vi.fn(() => ''), getProgramInfoLog: vi.fn(() => ''),
      createTexture: vi.fn(() => ({ id: (next += 1) })),
      activeTexture: vi.fn((unit: number) => { active = unit }),
      bindTexture: vi.fn((_target: number, texture: unknown) => { bound.set(active, texture) }),
      texImage2D: vi.fn(() => { uploaded.set(active, bound.get(active)) }),
      drawArrays: vi.fn(() => { seen.push(bound.get(33985), uploaded.get(33985)) })
    })
    const canvas = document.createElement('canvas')
    vi.spyOn(canvas, 'getContext').mockImplementation(((kind: string) => kind === 'webgl2' ? gl : null) as never)
    const video = makeVideo(4)
    // A paused seek draws once: that first frame must already show B.
    expect(createWebGlTransitionRenderer(canvas)?.render({
      effect: 'blinds', progress: 0.5, canvas: { width: 1920, height: 1080 }, fit: 'contain', outgoing: video, incoming: video
    })).toBe(true)
    expect(seen).toHaveLength(2)
    expect(seen[0]).toBe(seen[1])
  })

  it('returns null cleanly when WebGL or shader compilation is unavailable', () => {
    const noGl = document.createElement('canvas')
    vi.spyOn(noGl, 'getContext').mockReturnValue(null)
    expect(createWebGlTransitionRenderer(noGl)).toBeNull()

    const badCompile = document.createElement('canvas')
    vi.spyOn(badCompile, 'getContext').mockReturnValue(mockWebGl({ getShaderParameter: vi.fn(() => false) }).gl)
    expect(createWebGlTransitionRenderer(badCompile)).toBeNull()

    const badLink = document.createElement('canvas')
    vi.spyOn(badLink, 'getContext').mockReturnValue(mockWebGl({ getProgramParameter: vi.fn(() => false) }).gl)
    expect(createWebGlTransitionRenderer(badLink)).toBeNull()
  })
})
