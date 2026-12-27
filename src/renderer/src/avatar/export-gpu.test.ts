// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { createExportResolveTarget } from './export-resolve'
import { createPixelPackRing, ExportFallbackError } from './pixel-pack'
import { getStaticDeskSnapshot } from './desk'
import { Mesh } from './mesh'
import { analyzeCatPhoto } from './photo'
import { sculpt } from './character'
import { createSculptQueue } from './sculpt-queue'
import { createAvatarRenderer } from './webgl'
import { sculptSuite } from '../../../../tests/sculpt-suite'

const expectedProbeOutput = new Uint8Array([
  128, 64, 32, 128, 255, 255, 255, 1,
  0, 0, 0, 0, 100, 200, 50, 255
])

function makeFullMockGl(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const fboStatusQueue: number[] = []
  let nextObj = 1
  const makeObj = (tag: string): { tag: string; id: number } => ({ tag, id: nextObj++ })
  const gl: Record<string, unknown> = {
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4,
    ARRAY_BUFFER: 5, ELEMENT_ARRAY_BUFFER: 6, TEXTURE_2D: 7, RGBA: 8, RGBA8: 9,
    UNSIGNED_BYTE: 10, FLOAT: 11, DEPTH_TEST: 12, DITHER: 13, BLEND: 14,
    SRC_ALPHA: 15, ONE_MINUS_SRC_ALPHA: 16, ONE: 17,
    COLOR_BUFFER_BIT: 18, DEPTH_BUFFER_BIT: 19,
    TRIANGLE_STRIP: 20, TRIANGLES: 21, UNSIGNED_INT: 22,
    STREAM_DRAW: 23, STATIC_DRAW: 24, STREAM_READ: 25,
    FRAMEBUFFER: 26, RENDERBUFFER: 27, COLOR_ATTACHMENT0: 28, DEPTH_ATTACHMENT: 29,
    FRAMEBUFFER_COMPLETE: 30, FRAMEBUFFER_INCOMPLETE_ATTACHMENT: 31,
    DEPTH_COMPONENT24: 32, DEPTH_COMPONENT16: 33,
    TEXTURE0: 34, TEXTURE_MIN_FILTER: 35, TEXTURE_MAG_FILTER: 36,
    TEXTURE_WRAP_S: 37, TEXTURE_WRAP_T: 38, NEAREST: 39, CLAMP_TO_EDGE: 40,
    PIXEL_PACK_BUFFER: 41, SYNC_GPU_COMMANDS_COMPLETE: 42,
    ALREADY_SIGNALED: 43, CONDITION_SATISFIED: 44, TIMEOUT_EXPIRED: 45, WAIT_FAILED: 46,
    createProgram: vi.fn(() => makeObj('program')),
    createShader: vi.fn(() => makeObj('shader')),
    shaderSource: vi.fn(),
    compileShader: vi.fn(),
    getShaderParameter: vi.fn(() => true),
    getShaderInfoLog: vi.fn(() => 'compile error'),
    attachShader: vi.fn(),
    deleteShader: vi.fn(),
    linkProgram: vi.fn(),
    getProgramParameter: vi.fn(() => true),
    getProgramInfoLog: vi.fn(() => 'link error'),
    getUniformLocation: vi.fn(() => makeObj('uniform')),
    createVertexArray: vi.fn(() => makeObj('vao')),
    bindVertexArray: vi.fn(),
    deleteVertexArray: vi.fn(),
    createBuffer: vi.fn(() => makeObj('buf')),
    bindBuffer: vi.fn(),
    bufferData: vi.fn(),
    deleteBuffer: vi.fn(),
    createTexture: vi.fn(() => makeObj('tex')),
    bindTexture: vi.fn(),
    activeTexture: vi.fn(),
    texParameteri: vi.fn(),
    texImage2D: vi.fn(),
    generateMipmap: vi.fn(),
    deleteTexture: vi.fn(),
    createFramebuffer: vi.fn(() => makeObj('fbo')),
    bindFramebuffer: vi.fn(),
    framebufferTexture2D: vi.fn(),
    deleteFramebuffer: vi.fn(),
    createRenderbuffer: vi.fn(() => makeObj('rb')),
    bindRenderbuffer: vi.fn(),
    renderbufferStorage: vi.fn(),
    framebufferRenderbuffer: vi.fn(),
    deleteRenderbuffer: vi.fn(),
    checkFramebufferStatus: vi.fn(() => fboStatusQueue.shift() ?? 30),
    enableVertexAttribArray: vi.fn(),
    vertexAttribPointer: vi.fn(),
    enable: vi.fn(),
    disable: vi.fn(),
    blendFuncSeparate: vi.fn(),
    viewport: vi.fn(),
    clear: vi.fn(),
    useProgram: vi.fn(),
    uniform4fv: vi.fn(),
    uniform1i: vi.fn(),
    depthMask: vi.fn(),
    drawArrays: vi.fn(),
    drawArraysInstanced: vi.fn(),
    drawElements: vi.fn(),
    drawElementsInstanced: vi.fn(),
    readPixels: vi.fn((_x: number, _y: number, w: number, h: number, _f: number, _t: number, dst: Uint8Array | number) => {
      if (dst instanceof Uint8Array && w === 2 && h === 2) dst.set(expectedProbeOutput)
      else if (dst instanceof Uint8Array) dst.fill(99)
    }),
    fenceSync: vi.fn(() => makeObj('sync')),
    clientWaitSync: vi.fn(() => 43),
    deleteSync: vi.fn(),
    getBufferSubData: vi.fn((_target: number, _off: number, dst: Uint8Array) => { dst.fill(42) }),
    flush: vi.fn(),
    isContextLost: vi.fn(() => false),
    deleteProgram: vi.fn(),
    ...overrides
  }
  return Object.assign(gl, { _fboStatusQueue: fboStatusQueue })
}

function makePortrait(w = 96, h = 96): { data: Uint8ClampedArray; width: number; height: number } {
  const data = new Uint8ClampedArray(w * h * 4).fill(180)
  for (let i = 3; i < data.length; i += 4) data[i] = 255
  return { data, width: w, height: h }
}

describe('export-resolve GPU straight-RGBA target', () => {
  it('returns null when required WebGL2 APIs, dimensions, compile, link, or probe fail', () => {
    const bare = {} as WebGL2RenderingContext
    expect(createExportResolveTarget(bare, 4, 4)).toBeNull()
    const valid = makeFullMockGl()
    expect(createExportResolveTarget(valid as unknown as WebGL2RenderingContext, 0, 4)).toBeNull()
    expect(createExportResolveTarget(makeFullMockGl({ createProgram: () => null }) as unknown as WebGL2RenderingContext, 4, 4)).toBeNull()
    expect(createExportResolveTarget(makeFullMockGl({ createShader: () => null }) as unknown as WebGL2RenderingContext, 4, 4)).toBeNull()
    expect(createExportResolveTarget(makeFullMockGl({ getShaderParameter: () => false }) as unknown as WebGL2RenderingContext, 4, 4)).toBeNull()
    expect(createExportResolveTarget(makeFullMockGl({ getProgramParameter: () => false }) as unknown as WebGL2RenderingContext, 4, 4)).toBeNull()
    expect(createExportResolveTarget(makeFullMockGl({ createVertexArray: () => null }) as unknown as WebGL2RenderingContext, 4, 4)).toBeNull()
    expect(createExportResolveTarget(makeFullMockGl({ createTexture: () => null }) as unknown as WebGL2RenderingContext, 4, 4)).toBeNull()

    const badProbe = makeFullMockGl({
      readPixels: vi.fn((_x: number, _y: number, _w: number, _h: number, _f: number, _t: number, dst: Uint8Array) => {
        dst.fill(1)
      })
    })
    expect(createExportResolveTarget(badProbe as unknown as WebGL2RenderingContext, 4, 4)).toBeNull()
    expect(badProbe.deleteProgram).toHaveBeenCalledTimes(1)

    const throwingProbe = makeFullMockGl({
      readPixels: vi.fn(() => { throw new Error('driver fault') })
    })
    expect(createExportResolveTarget(throwingProbe as unknown as WebGL2RenderingContext, 4, 4)).toBeNull()
    expect(createExportResolveTarget(makeFullMockGl({
      checkFramebufferStatus: vi.fn(() => 31)
    }) as unknown as WebGL2RenderingContext, 4, 4)).toBeNull()
  })

  it('falls back to DEPTH_COMPONENT16, handles incomplete FBOs, and runs resolve/readSync/finishRead/dispose', () => {
    const fboFallback = makeFullMockGl()
    const statuses = fboFallback._fboStatusQueue as number[]
    statuses.push(30, 31, 30, 30) // probe ok, scene D24 incomplete, D16 complete, resolve complete
    const target = createExportResolveTarget(fboFallback as unknown as WebGL2RenderingContext, 4, 2)
    expect(target).not.toBeNull()
    expect(fboFallback.renderbufferStorage).toHaveBeenCalledWith(27, 32, 4, 2)
    expect(fboFallback.renderbufferStorage).toHaveBeenCalledWith(27, 33, 4, 2)

    target?.bindScene()
    expect(fboFallback.enable).toHaveBeenCalledWith(12)
    expect(fboFallback.disable).toHaveBeenCalledWith(14)
    target?.resolve()
    expect(fboFallback.disable).toHaveBeenCalledWith(13)
    const pixels = target?.readSync()
    expect(pixels?.byteLength).toBe(4 * 2 * 4)
    expect(pixels?.[0]).toBe(99)
    target?.finishRead()
    expect(fboFallback.bindFramebuffer).toHaveBeenLastCalledWith(26, null)
    target?.dispose()
    target?.dispose() // idempotent
    expect(fboFallback.deleteFramebuffer).toHaveBeenCalledTimes(3) // probe + scene + resolve

    const bothIncomplete = makeFullMockGl()
    ;(bothIncomplete._fboStatusQueue as number[]).push(30, 31, 31)
    expect(createExportResolveTarget(bothIncomplete as unknown as WebGL2RenderingContext, 4, 2)).toBeNull()

    const resolveIncomplete = makeFullMockGl()
    ;(resolveIncomplete._fboStatusQueue as number[]).push(30, 30, 31)
    expect(createExportResolveTarget(resolveIncomplete as unknown as WebGL2RenderingContext, 4, 2)).toBeNull()

    const allocFail = makeFullMockGl({ createRenderbuffer: () => null })
    expect(createExportResolveTarget(allocFail as unknown as WebGL2RenderingContext, 4, 2)).toBeNull()

    const throwingAlloc = makeFullMockGl({ renderbufferStorage: () => { throw new Error('oom') } })
    expect(createExportResolveTarget(throwingAlloc as unknown as WebGL2RenderingContext, 4, 2)).toBeNull()
  })
})

describe('pixel-pack async PBO ring', () => {
  it('returns null on missing APIs, invalid dimensions, or allocation failures', () => {
    expect(createPixelPackRing({} as WebGL2RenderingContext, 4, 4)).toBeNull()
    expect(createPixelPackRing(makeFullMockGl() as unknown as WebGL2RenderingContext, 0, 4)).toBeNull()
    expect(createPixelPackRing(makeFullMockGl({ createBuffer: () => null }) as unknown as WebGL2RenderingContext, 4, 4)).toBeNull()
    const badBuf = makeFullMockGl({ bufferData: () => { throw new Error('oom') } })
    expect(createPixelPackRing(badBuf as unknown as WebGL2RenderingContext, 4, 4)).toBeNull()
  })

  it('pipelines 2 FIFO slots with rotating output buffers and yields on TIMEOUT_EXPIRED', async () => {
    let tag = 0
    const syncs: { id: number }[] = []
    const statuses: number[] = [45, 45, 44] // head not ready, still waiting, then ready
    const gl = makeFullMockGl({
      fenceSync: vi.fn(() => {
        const s = { id: ++tag }
        syncs.push(s)
        return s
      }),
      clientWaitSync: vi.fn(() => statuses.shift() ?? 43),
      getBufferSubData: vi.fn((_t: number, _o: number, dst: Uint8Array) => { dst.fill(tag) })
    })
    const ring = createPixelPackRing(gl as unknown as WebGL2RenderingContext, 2, 2, { slots: 2, maxWaitMs: 500 })
    expect(ring?.capacity).toBe(2)
    ring?.submit()
    ring?.submit()
    expect(ring?.pendingCount()).toBe(2)
    expect(() => ring?.submit()).toThrow(ExportFallbackError)
    // Only the head fence is inspected even though two are pending.
    expect(ring?.tryReadReady()).toBeNull()
    expect(gl.clientWaitSync).toHaveBeenCalledWith(syncs[0], 0, 0)

    if (!ring) throw new Error('Expected PixelPackRing')
    const out1 = await ring.waitNext()
    const out2 = ring.tryReadReady()
    if (!out2) throw new Error('Expected second ready frame')
    ring.submit()
    const out3 = ring.tryReadReady()
    if (!out3) throw new Error('Expected third ready frame')
    expect(out1).not.toBe(out2)
    expect(out2).not.toBe(out3)
    expect(out1).not.toBe(out3)
    expect(ring.pendingCount()).toBe(0)
    await expect(ring.waitNext()).rejects.toThrow(ExportFallbackError)
    ring.submit()
    ring.dispose()
    ring.dispose()
    expect(gl.deleteSync).toHaveBeenCalledTimes(4)
    expect(gl.deleteBuffer).toHaveBeenCalledTimes(2)
  })

  it('distinguishes fallback errors from abort and context loss', async () => {
    const nullFence = createPixelPackRing(makeFullMockGl({ fenceSync: () => null }) as unknown as WebGL2RenderingContext, 2, 2)
    expect(() => nullFence?.submit()).toThrow(ExportFallbackError)
    nullFence?.dispose()

    const failedWait = createPixelPackRing(makeFullMockGl({ clientWaitSync: () => 46 }) as unknown as WebGL2RenderingContext, 2, 2)
    failedWait?.submit()
    expect(() => failedWait?.tryReadReady()).toThrow(ExportFallbackError)
    failedWait?.dispose()

    const timeoutRing = createPixelPackRing(
      makeFullMockGl({ clientWaitSync: () => 45 }) as unknown as WebGL2RenderingContext,
      2, 2, { maxWaitMs: -1 }
    )
    if (!timeoutRing) throw new Error('Expected timeoutRing')
    timeoutRing.submit()
    await expect(timeoutRing.waitNext()).rejects.toThrow(ExportFallbackError)
    timeoutRing.dispose()

    const abortRing = createPixelPackRing(makeFullMockGl() as unknown as WebGL2RenderingContext, 2, 2)
    if (!abortRing) throw new Error('Expected abortRing')
    abortRing.submit()
    const controller = new AbortController()
    controller.abort()
    await expect(abortRing.waitNext(controller.signal)).rejects.toThrow(/cancelled/)

    let lost = true
    const lostGl = makeFullMockGl({ isContextLost: () => lost })
    const lostRing = createPixelPackRing(lostGl as unknown as WebGL2RenderingContext, 2, 2)
    if (!lostRing) throw new Error('Expected lostRing')
    expect(() => lostRing.submit()).toThrow(/lost/)
    lost = false
    lostRing.submit()
    lost = true
    await expect(lostRing.waitNext()).rejects.toThrow(/lost/)
    lostRing.dispose()
  })
})

describe('static desk split and WebGL2 export session hooks', sculptSuite, () => {
  it('omits static desk geometry when skipStaticDesk is enabled and resets split on clear', () => {
    const snap = getStaticDeskSnapshot()
    expect(snap.count).toBeGreaterThan(0)
    expect(getStaticDeskSnapshot()).toBe(snap)

    const cat = analyzeCatPhoto(makePortrait())
    const full = new Mesh()
    full.detail = 0.2
    sculpt(full, cat, { desk: 'gaming' })
    const split = new Mesh()
    split.detail = 0.2
    split.skipStaticDesk = true
    sculpt(split, cat, { desk: 'gaming' })

    expect(split.staticDeskSplit).toBeGreaterThan(0)
    expect(split.staticDeskSplit).toBeLessThanOrEqual(split.opaque)
    expect(full.count - split.count).toBe(snap.count)
    split.clear()
    expect(split.staticDeskSplit).toBeUndefined()
  })

  it('forwards skipStaticDesk only on initial worker jobs in createSculptQueue', async () => {
    const messages: unknown[] = []
    const origWorker = globalThis.Worker
    class FakeWorker {
      onmessage: ((event: MessageEvent) => void) | null = null
      onerror: ((event: ErrorEvent) => void) | null = null
      postMessage(data: unknown): void {
        messages.push(data)
        queueMicrotask(() => {
          this.onmessage?.({
            data: {
              vertices: new Float32Array(16), indices: new Uint32Array(3),
              n: 1, count: 3, frame: new Float32Array(20), fur: 0, opaque: 3, staticDeskSplit: 1
            }
          } as MessageEvent)
        })
      }
      terminate(): void { /* noop */ }
    }
    const origCores = Object.getOwnPropertyDescriptor(navigator, 'hardwareConcurrency')
    Object.defineProperty(navigator, 'hardwareConcurrency', { configurable: true, value: 2 })
    vi.stubGlobal('Worker', FakeWorker)
    try {
      const cat = analyzeCatPhoto(makePortrait())
      const renderer = { cat, drawPrepared: vi.fn() }
      const queue = createSculptQueue(renderer, 3, 1, () => ({}), undefined, { skipStaticDesk: true })
      await queue.drawNext()
      await queue.drawNext()
      await queue.drawNext()
      queue.dispose()
      expect((messages[0] as { skipStaticDesk?: boolean }).skipStaticDesk).toBe(true)
      expect(messages.some((m) => 'vertices' in (m as object))).toBe(true)
      expect(renderer.drawPrepared).toHaveBeenCalledTimes(3)
    } finally {
      if (origCores) Object.defineProperty(navigator, 'hardwareConcurrency', origCores)
      vi.stubGlobal('Worker', origWorker)
    }
  })

  it('enables static desk VAO, runs sync and async export sessions, and cleans up on dispose', async () => {
    const gl = makeFullMockGl()
    const coatPixels = new Uint8ClampedArray(1024 * 1024 * 4)
    const portrait = makePortrait(128, 128)
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((kind: string) => {
      if (kind === 'webgl2') return gl as unknown as WebGL2RenderingContext
      return {
        clearRect: vi.fn(),
        drawImage: vi.fn(),
        getImageData: (_x: number, _y: number, w: number, h: number) => ({
          width: w, height: h, data: w === 1024 ? coatPixels : portrait.data
        })
      } as unknown as CanvasRenderingContext2D
    }) as typeof HTMLCanvasElement.prototype.getContext)
    const origImage = globalThis.Image
    class FakeImage {
      crossOrigin = ''
      naturalWidth = 128
      naturalHeight = 128
      private _src = ''
      get src(): string { return this._src }
      set src(v: string) {
        this._src = v
        if (v.includes('coat')) { this.naturalWidth = 1024; this.naturalHeight = 1024 }
      }
      decode(): Promise<void> { return Promise.resolve() }
    }
    vi.stubGlobal('Image', FakeImage)
    try {
      const canvas = document.createElement('canvas')
      canvas.width = 16
      canvas.height = 16
      const renderer = await createAvatarRenderer(canvas, { photoUrl: 'media:///t.jpg', coatUrl: 'media:///coat.jpg' })
      expect(renderer.enableStaticDesk?.()).toBe(true)
      expect(renderer.enableStaticDesk?.()).toBe(true) // idempotent
      expect(gl.bufferData).toHaveBeenCalledWith(5, expect.any(Float32Array), 24)

      const syncSession = renderer.createExportSession?.(4, 4, { allowAsyncPbo: false })
      if (!syncSession) throw new Error('Expected sync export session')
      expect(syncSession.asyncPbo).toBe(false)
      expect(syncSession.pendingCount()).toBe(0)
      renderer.draw({ desk: 'gaming', lighting: 'studio', time: 0 }, 0.2)
      const syncFrame = syncSession.submitFrame()
      expect(syncFrame?.byteLength).toBe(4 * 4 * 4)
      await expect(syncSession.waitFrame()).rejects.toThrow(ExportFallbackError)

      const asyncSession = renderer.createExportSession?.(4, 4, { allowAsyncPbo: true })
      expect(asyncSession?.asyncPbo).toBe(true)
      renderer.draw({ desk: 'gaming', lighting: 'studio', time: 0.1 }, 0.2)
      const ready = asyncSession?.submitFrame()
      expect(ready?.byteLength).toBe(4 * 4 * 4)
      expect(asyncSession?.pendingCount()).toBe(0)
      renderer.dispose()
      expect(() => asyncSession?.submitFrame()).toThrow(/lost/)
    } finally {
      vi.stubGlobal('Image', origImage)
      vi.restoreAllMocks()
    }
  })

  it('returns false when static desk buffer upload fails and cleans up GL objects', async () => {
    const gl = makeFullMockGl()
    const coatPixels = new Uint8ClampedArray(1024 * 1024 * 4)
    const portrait = makePortrait(128, 128)
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((kind: string) => {
      if (kind === 'webgl2') return gl as unknown as WebGL2RenderingContext
      return {
        clearRect: vi.fn(),
        drawImage: vi.fn(),
        getImageData: (_x: number, _y: number, w: number, h: number) => ({
          width: w, height: h, data: w === 1024 ? coatPixels : portrait.data
        })
      } as unknown as CanvasRenderingContext2D
    }) as typeof HTMLCanvasElement.prototype.getContext)
    const origImage = globalThis.Image
    class FakeImage {
      crossOrigin = ''
      naturalWidth = 128
      naturalHeight = 128
      private _src = ''
      get src(): string { return this._src }
      set src(v: string) {
        this._src = v
        if (v.includes('coat')) { this.naturalWidth = 1024; this.naturalHeight = 1024 }
      }
      decode(): Promise<void> { return Promise.resolve() }
    }
    vi.stubGlobal('Image', FakeImage)
    try {
      const canvas = document.createElement('canvas')
      canvas.width = 16
      canvas.height = 16
      const renderer = await createAvatarRenderer(canvas, { photoUrl: 'media:///t.jpg', coatUrl: 'media:///coat.jpg' })
      ;(gl.bufferData as ReturnType<typeof vi.fn>).mockImplementationOnce(() => { throw new Error('oom') })
      expect(renderer.enableStaticDesk?.()).toBe(false)
      expect(gl.deleteVertexArray).toHaveBeenCalledTimes(1)
      expect(renderer.createExportSession?.(0, 4)).toBeNull()
      renderer.dispose()

      const loseContext = vi.fn()
      const glWithLose = makeFullMockGl({ getExtension: vi.fn((name: string) => (name === 'WEBGL_lose_context' ? { loseContext } : null)) })
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((kind: string) => {
        if (kind === 'webgl2') return glWithLose as unknown as WebGL2RenderingContext
        return {
          clearRect: vi.fn(),
          drawImage: vi.fn(),
          getImageData: (_x: number, _y: number, w: number, h: number) => ({
            width: w, height: h, data: w === 1024 ? coatPixels : portrait.data
          })
        } as unknown as CanvasRenderingContext2D
      }) as typeof HTMLCanvasElement.prototype.getContext)
      const rDefault = await createAvatarRenderer(canvas, { photoUrl: 'media:///t.jpg', coatUrl: 'media:///coat.jpg' })
      rDefault.dispose()
      expect(loseContext).not.toHaveBeenCalled()
      const rExport = await createAvatarRenderer(canvas, { photoUrl: 'media:///t.jpg', coatUrl: 'media:///coat.jpg', loseContextOnDispose: true })
      rExport.dispose()
      expect(loseContext).toHaveBeenCalledTimes(1)
    } finally {
      vi.stubGlobal('Image', origImage)
      vi.restoreAllMocks()
    }
  })
})
