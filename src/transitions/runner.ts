import { fragmentShader, packShader, vertexShader, type RunnerMode } from './glsl'
import { runnerTransition, type RunnerTransitionEffect } from './registry'

type Rect = readonly [number, number, number, number]

interface Program {
  program: WebGLProgram
  uniform: (name: string) => WebGLUniformLocation | null
}

export interface TransitionRunner {
  /**
   * Draws into the bound framebuffer, whose viewport is (0, 0, width, height), from the textures on units 0 (outgoing)
   * and 1 (incoming), placed by uv rects.
   */
  drawPreview: (effect: RunnerTransitionEffect, progress: number, rects: { from: Rect; to: Rect }, aspect: number, size: readonly [number, number]) => boolean
  /** Renders one export frame from yuv420p `pictures` (outgoing above incoming, width x 2*height) to NV12 bytes. */
  renderExport: (effect: RunnerTransitionEffect, progress: number, width: number, height: number, pictures: Uint8Array) => Uint8Array
  dispose: () => void
}

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)
  if (!shader) throw new Error('Could not create a WebGL shader')
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS) !== true) {
    const log = gl.getShaderInfoLog(shader) ?? ''
    gl.deleteShader(shader)
    throw new Error(`Transition shader did not compile: ${log}`)
  }
  return shader
}

function link(gl: WebGL2RenderingContext, source: string): Program {
  const vertex = compile(gl, gl.VERTEX_SHADER, vertexShader)
  let fragment: WebGLShader
  try {
    fragment = compile(gl, gl.FRAGMENT_SHADER, source)
  } catch (error) {
    gl.deleteShader(vertex)
    throw error
  }
  const program = gl.createProgram()
  gl.attachShader(program, vertex)
  gl.attachShader(program, fragment)
  gl.linkProgram(program)
  gl.deleteShader(vertex)
  gl.deleteShader(fragment)
  if (gl.getProgramParameter(program, gl.LINK_STATUS) !== true) {
    const log = gl.getProgramInfoLog(program) ?? ''
    gl.deleteProgram(program)
    throw new Error(`Transition shader did not link: ${log}`)
  }
  const locations = new Map<string, WebGLUniformLocation | null>()
  return {
    program,
    uniform: (name) => {
      if (!locations.has(name)) locations.set(name, gl.getUniformLocation(program, name))
      return locations.get(name) ?? null
    }
  }
}

function planeTexture(gl: WebGL2RenderingContext): WebGLTexture {
  const texture = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  return texture
}

/** A render target, reallocated only when the size changes. Allocated on unit 3, which no plane uses. */
function target(gl: WebGL2RenderingContext): { texture: WebGLTexture; bind: (width: number, height: number) => void; dispose: () => void } {
  const texture = gl.createTexture()
  const framebuffer = gl.createFramebuffer()
  let size = ''
  return {
    texture,
    bind(width, height) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer)
      if (size !== `${width}x${height}`) {
        gl.activeTexture(gl.TEXTURE3)
        gl.bindTexture(gl.TEXTURE_2D, texture)
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
        // Without a non-mipmap filter the texture is incomplete and every fetch from it reads black.
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
        // An incomplete target draws nothing and reads back zeros: an export of black frames without any error.
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
          throw new Error(`The graphics driver could not draw into a ${width}x${height} transition picture`)
        }
        size = `${width}x${height}`
      }
      gl.viewport(0, 0, width, height)
    },
    dispose() { gl.deleteTexture(texture); gl.deleteFramebuffer(framebuffer) }
  }
}

/** Rows of the readback are padded to whole texels of four luma bytes; NV12 rows are exactly `width` bytes. */
function packedRows(data: Uint8Array, width: number, rows: number, stride: number): Uint8Array {
  if (stride === width) return data
  const out = new Uint8Array(width * rows)
  for (let row = 0; row < rows; row += 1) out.set(data.subarray(row * stride, row * stride + width), row * width)
  return out
}

export function createTransitionRunner(gl: WebGL2RenderingContext): TransitionRunner {
  const programs = new Map<string, Program>()
  // Created on unit 3 like the targets: the preview may already have bound its pictures to units 0 and 1.
  gl.activeTexture(gl.TEXTURE3)
  const planes = [planeTexture(gl), planeTexture(gl), planeTexture(gl)] as const
  const picture = target(gl), packed = target(gl)

  const linked = (key: string, source: () => string): Program => {
    let program = programs.get(key)
    if (!program) {
      program = link(gl, source())
      programs.set(key, program)
    }
    gl.useProgram(program.program)
    return program
  }

  const planeUniforms = (program: Program, width: number, height: number): void => {
    gl.uniform1i(program.uniform('uY'), 0)
    gl.uniform1i(program.uniform('uU'), 1)
    gl.uniform1i(program.uniform('uV'), 2)
    gl.uniform2f(program.uniform('uSize'), width, height)
  }

  const select = (effect: RunnerTransitionEffect, mode: RunnerMode, progress: number, aspect: number, height: number): Program => {
    const program = linked(`${mode}:${effect}`, () => fragmentShader(mode, runnerTransition(effect).glsl))
    gl.uniform1f(program.uniform('progress'), Math.min(1, Math.max(0, progress)))
    gl.uniform1f(program.uniform('ratio'), aspect)
    gl.uniform1f(program.uniform('px'), 1 / height)
    return program
  }

  const planeSizes = ['', '', '']
  const upload = (unit: 0 | 1 | 2, width: number, height: number, data: Uint8Array): void => {
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(gl.TEXTURE_2D, planes[unit])
    // Every frame of a join has the same size: allocate once, then only replace the texels.
    if (planeSizes[unit] === `${width}x${height}`) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RED, gl.UNSIGNED_BYTE, data)
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, width, height, 0, gl.RED, gl.UNSIGNED_BYTE, data)
      planeSizes[unit] = `${width}x${height}`
    }
  }

  return {
    drawPreview(effect, progress, rects, aspect, [width, height]) {
      let program: Program
      try {
        program = select(effect, 'preview', progress, aspect, height)
      } catch {
        return false
      }
      gl.uniform1i(program.uniform('uFrom'), 0)
      gl.uniform1i(program.uniform('uTo'), 1)
      gl.uniform4f(program.uniform('uRectFrom'), ...rects.from)
      gl.uniform4f(program.uniform('uRectTo'), ...rects.to)
      gl.uniform4f(program.uniform('uViewport'), 0, 0, width, height)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      return true
    },
    renderExport(effect, progress, width, height, pictures) {
      if (!Number.isInteger(width) || !Number.isInteger(height) || width < 2 || height < 2 || width % 2 || height % 2) {
        throw new Error('Transition frames need an even width and height')
      }
      const luma = width * height * 2
      if (pictures.length !== luma * 1.5) throw new Error('Transition frame has the wrong size')
      const program = select(effect, 'export', progress, width / height, height)
      const texels = Math.ceil(width / 4)
      const rows = height * 1.5
      // Both targets are bound before the planes, so allocating one never replaces a plane on the active unit.
      packed.bind(texels, rows)
      picture.bind(width, height)
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
      upload(0, width, height * 2, pictures.subarray(0, luma))
      upload(1, width / 2, height, pictures.subarray(luma, luma * 1.25))
      upload(2, width / 2, height, pictures.subarray(luma * 1.25))
      if (progress > 0 && progress < 1) {
        planeUniforms(program, width, height)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
      }
      const pack = linked('pack', () => packShader)
      gl.uniform1f(pack.uniform('progress'), Math.min(1, Math.max(0, progress)))
      planeUniforms(pack, width, height)
      gl.activeTexture(gl.TEXTURE3)
      gl.bindTexture(gl.TEXTURE_2D, picture.texture)
      gl.uniform1i(pack.uniform('uRgb'), 3)
      packed.bind(texels, rows)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      const data = new Uint8Array(texels * 4 * rows)
      gl.readPixels(0, 0, texels, rows, gl.RGBA, gl.UNSIGNED_BYTE, data)
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      if (gl.isContextLost()) throw new Error('The graphics context was lost while rendering a transition')
      return packedRows(data, width, rows, texels * 4)
    },
    dispose() {
      for (const program of programs.values()) gl.deleteProgram(program.program)
      programs.clear()
      for (const texture of planes) gl.deleteTexture(texture)
      picture.dispose()
      packed.dispose()
    }
  }
}
