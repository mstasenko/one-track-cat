import type { PreparedMesh } from './sculpt-worker'
import { avatarCanvasExpansion } from '@shared/avatar-types'
import type { AvatarLighting, AvatarNeckwear } from '@shared/types'
import { Mesh } from './mesh'
import { sculpt } from './character'
import { atlas, shells, vertex, fragment } from './shaders'
import { backdropVertex, backdropFragment, lightCue, sprites } from './illumination'
import { photoPixels, analyzeCatPhoto } from './photo'
import type { AvatarPose, CatProfile } from './types'

export async function loadAvatarImage(url: string): Promise<HTMLImageElement> {
  const img = new Image()
  img.crossOrigin = 'anonymous'
  img.src = url
  await img.decode()
  return img
}

function compileProgram(gl: WebGL2RenderingContext, vert: string, frag: string): WebGLProgram {
  const program = gl.createProgram()
  for (const [type, source] of [[gl.VERTEX_SHADER, vert], [gl.FRAGMENT_SHADER, frag]] as const) {
    const shader = gl.createShader(type)
    if (!shader) throw new Error('Could not create WebGL2 shader')
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader) ?? 'Shader compilation failed'
      gl.deleteShader(shader)
      gl.deleteProgram(program)
      throw new Error(log)
    }
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program) ?? 'Program link failed'
    gl.deleteProgram(program)
    throw new Error(log)
  }
  return program
}

export interface AvatarRenderer {
  readonly cat: CatProfile | null
  isContextLost: () => boolean
  setPhoto: (source: string | HTMLImageElement) => Promise<CatProfile | null>
  draw: (pose: Partial<AvatarPose>, preview?: boolean | number) => void
  drawPrepared: (mesh: PreparedMesh, pose: Partial<AvatarPose>) => void
  relight: (lighting?: AvatarLighting, time?: number) => void
  readPixelsRgba: (target: Uint8Array, width?: number, height?: number) => void
  readPixelsRgbaView: (width?: number, height?: number) => Uint8Array
  dispose: () => void
}

export async function createAvatarRenderer(
  canvas: HTMLCanvasElement,
  options: { photoUrl: string; coatUrl: string; preserveDrawingBuffer?: boolean }
): Promise<AvatarRenderer> {
  const context = canvas.getContext('webgl2', {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    preserveDrawingBuffer: options.preserveDrawingBuffer ?? false
  })
  if (!context) throw new Error('WebGL2 is required to render the 3D cat avatar')
  const gl: WebGL2RenderingContext = context
  const program = compileProgram(gl, vertex, fragment)
  let backdrop: WebGLProgram | null = null
  let vao: WebGLVertexArrayObject | null = null
  let vbo: WebGLBuffer | null = null
  let ibo: WebGLBuffer | null = null
  let map: WebGLTexture | null = null
  let disposed = false
  let readbackCanvas: HTMLCanvasElement | null = null
  let readbackCtx: CanvasRenderingContext2D | null = null
  let rawReadback: Uint8Array | null = null
  let readbackOut: Uint8Array | null = null

  function dispose(): void {
    if (disposed) return
    disposed = true
    if (map) gl.deleteTexture(map)
    if (vbo) gl.deleteBuffer(vbo)
    if (ibo) gl.deleteBuffer(ibo)
    if (vao) gl.deleteVertexArray(vao)
    gl.deleteProgram(program)
    if (backdrop) gl.deleteProgram(backdrop)
    rawReadback = null
    readbackOut = null
    if (readbackCanvas) {
      readbackCanvas.width = 0
      readbackCanvas.height = 0
      readbackCanvas = null
      readbackCtx = null
    }
  }

  let lamps: WebGLUniformLocation | null = null
  let glow: WebGLUniformLocation | null = null
  let firstLayer: WebGLUniformLocation | null = null
  let frameLoc: WebGLUniformLocation | null = null
  let viewScaleLoc: WebGLUniformLocation | null = null
  let backdropViewScaleLoc: WebGLUniformLocation | null = null
  const viewScale = new Float32Array([1, 1, 0, 0])
  let coat: ImageData
  try {
    backdrop = compileProgram(gl, backdropVertex, backdropFragment)
    lamps = gl.getUniformLocation(program, 'cue[0]')
    glow = gl.getUniformLocation(backdrop, 'cue[0]')
    frameLoc = gl.getUniformLocation(program, 'frame[0]')
    firstLayer = gl.getUniformLocation(program, 'firstLayer')
    viewScaleLoc = gl.getUniformLocation(program, 'viewScale')
    backdropViewScaleLoc = gl.getUniformLocation(backdrop, 'viewScale')
    vao = gl.createVertexArray()
    vbo = gl.createBuffer()
    ibo = gl.createBuffer()
    map = gl.createTexture()
    gl.bindVertexArray(vao)
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo)
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo)
    let offset = 0
    for (const [loc, width] of [3, 3, 2, 4, 4].entries()) {
      gl.enableVertexAttribArray(loc)
      gl.vertexAttribPointer(loc, width, gl.FLOAT, false, 64, offset)
      offset += width * 4
    }
    coat = photoPixels(await loadAvatarImage(options.coatUrl), 1024)
    if (coat.width !== 1024 || coat.height !== 1024) throw new Error('Expected a 1024 square coat atlas')
  } catch (error) {
    dispose()
    throw error
  }
  let mesh: Mesh | undefined
  let uploaded: Pick<PreparedMesh, 'count' | 'opaque' | 'fur' | 'frame'> | undefined
  let cat: CatProfile | null = null
  let photoVersion = 0

  async function setPhoto(source: string | HTMLImageElement): Promise<CatProfile | null> {
    const version = ++photoVersion
    const img = typeof source === 'string' ? await loadAvatarImage(source) : source
    if (disposed || version !== photoVersion || gl.isContextLost()) return null
    if (img.naturalWidth < 64 || img.naturalHeight < 64 || img.naturalHeight > img.naturalWidth * 4) {
      throw new Error('Choose a close cat portrait at least 64 pixels wide and high.')
    }
    const nextCat = analyzeCatPhoto(photoPixels(img))
    cat = nextCat
    gl.bindTexture(gl.TEXTURE_2D, map)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1024, 1024, 0, gl.RGBA, gl.UNSIGNED_BYTE, atlas(coat, nextCat))
    gl.generateMipmap(gl.TEXTURE_2D)
    return nextCat
  }

  try {
    await setPhoto(options.photoUrl)
  } catch (error) {
    dispose()
    throw error
  }
  gl.enable(gl.DEPTH_TEST)
  gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA)

  function updateViewScale(neckwear?: AvatarNeckwear): void {
    const { xPad, topPad } = avatarCanvasExpansion(neckwear ?? 'none')
    viewScale[0] = 1 / (1 + 2 * xPad)
    viewScale[1] = 1 / (1 + topPad)
    viewScale[2] = 0
    viewScale[3] = -topPad / (1 + topPad)
  }

  function relight(lighting?: AvatarLighting, time?: number): void {
    if (disposed || !uploaded?.count || gl.isContextLost()) return
    const { count, opaque, fur } = uploaded
    const cue = lightCue({ lighting, time })
    gl.viewport(0, 0, canvas.width, canvas.height)
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
    if (cue[0]) {
      gl.useProgram(backdrop)
      gl.uniform4fv(glow, cue)
      gl.uniform4fv(backdropViewScaleLoc, viewScale)
      gl.enable(gl.BLEND)
      gl.depthMask(false)
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, sprites)
      gl.depthMask(true)
      gl.disable(gl.BLEND)
    }
    gl.useProgram(program)
    gl.bindVertexArray(vao)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, map)
    gl.uniform4fv(lamps, cue)
    gl.uniform4fv(frameLoc, uploaded.frame)
    gl.uniform4fv(viewScaleLoc, viewScale)
    gl.drawElements(gl.TRIANGLES, opaque, gl.UNSIGNED_INT, 0)
    gl.enable(gl.BLEND)
    gl.depthMask(false)
    // Layer zero was already drawn opaque at identical depth (LESS).
    gl.uniform1i(firstLayer, 1)
    gl.drawElementsInstanced(gl.TRIANGLES, fur, gl.UNSIGNED_INT, 0, shells)
    gl.uniform1i(firstLayer, 0)
    gl.drawElements(gl.TRIANGLES, count - opaque, gl.UNSIGNED_INT, opaque * 4)
    gl.disable(gl.BLEND)
    gl.depthMask(true)
  }

  function draw(pose: Partial<AvatarPose>, preview: boolean | number = false): void {
    if (disposed || !cat || gl.isContextLost()) return
    mesh ??= new Mesh()
    mesh.detail = typeof preview === 'number' ? preview : (preview ? 0.5 : 1)
    drawPrepared(sculpt(mesh, cat, pose), pose)
  }

  function drawPrepared(prepared: PreparedMesh, pose: Partial<AvatarPose>): void {
    if (disposed || gl.isContextLost()) throw new Error('WebGL2 context was lost during avatar render')
    const { vertices, indices, n, count, opaque, fur, frame } = prepared
    uploaded = { count, opaque, fur, frame }
    updateViewScale(pose.soloDrone ? 'none' : pose.neckwear)
    gl.bindVertexArray(vao)
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo)
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo)
    gl.bufferData(gl.ARRAY_BUFFER, vertices.subarray(0, n * 16), gl.STREAM_DRAW)
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices.subarray(0, count), gl.STREAM_DRAW)
    relight(pose.lighting, pose.time)
  }

  function readPixelsRgbaView(width = canvas.width, height = canvas.height): Uint8Array {
    if (disposed || gl.isContextLost()) throw new Error('WebGL2 context was lost during avatar render')
    if (typeof gl.readPixels === 'function') {
      const byteLength = width * height * 4
      if (rawReadback?.byteLength !== byteLength) rawReadback = new Uint8Array(byteLength)
      if (readbackOut?.byteLength !== byteLength) readbackOut = new Uint8Array(byteLength)
      const src = rawReadback
      const dst = readbackOut
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, src)
      const rowBytes = width * 4
      // Flip WebGL bottom-up rows to top-down and unpremultiply semi-transparent edges for straight-RGBA parity.
      for (let y = 0; y < height; y += 1) {
        const srcOffset = (height - 1 - y) * rowBytes
        const dstOffset = y * rowBytes
        for (let i = 0; i < rowBytes; i += 4) {
          const a = src[srcOffset + i + 3] ?? 0
          if (a === 255) {
            dst[dstOffset + i] = src[srcOffset + i] ?? 0
            dst[dstOffset + i + 1] = src[srcOffset + i + 1] ?? 0
            dst[dstOffset + i + 2] = src[srcOffset + i + 2] ?? 0
            dst[dstOffset + i + 3] = 255
          } else if (a === 0) {
            dst[dstOffset + i] = 0
            dst[dstOffset + i + 1] = 0
            dst[dstOffset + i + 2] = 0
            dst[dstOffset + i + 3] = 0
          } else {
            const half = a >> 1
            dst[dstOffset + i] = Math.min(255, (((src[srcOffset + i] ?? 0) * 255 + half) / a) | 0)
            dst[dstOffset + i + 1] = Math.min(255, (((src[srcOffset + i + 1] ?? 0) * 255 + half) / a) | 0)
            dst[dstOffset + i + 2] = Math.min(255, (((src[srcOffset + i + 2] ?? 0) * 255 + half) / a) | 0)
            dst[dstOffset + i + 3] = a
          }
        }
      }
      return dst
    }
    if (readbackCanvas?.width !== width || readbackCanvas.height !== height) {
      readbackCanvas = document.createElement('canvas')
      readbackCanvas.width = width
      readbackCanvas.height = height
      readbackCtx = readbackCanvas.getContext('2d', { willReadFrequently: true })
    }
    if (!readbackCtx) throw new Error('2D canvas readback is unavailable for avatar export')
    readbackCtx.clearRect(0, 0, width, height)
    readbackCtx.drawImage(canvas, 0, 0, width, height)
    const imageData = readbackCtx.getImageData(0, 0, width, height)
    return new Uint8Array(imageData.data.buffer, imageData.data.byteOffset, imageData.data.byteLength)
  }

  function readPixelsRgba(target: Uint8Array, width = canvas.width, height = canvas.height): void {
    target.set(readPixelsRgbaView(width, height))
  }

  return {
    get cat() { return cat },
    isContextLost: () => disposed || gl.isContextLost(),
    setPhoto,
    draw,
    drawPrepared,
    relight,
    readPixelsRgba,
    readPixelsRgbaView,
    dispose
  }
}
