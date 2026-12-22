const resolveVertexSource = `#version 300 es
precision highp float;
void main() {
  vec2 pos = vec2((gl_VertexID == 1) ? 3.0 : -1.0, (gl_VertexID == 2) ? 3.0 : -1.0);
  gl_Position = vec4(pos, 0.0, 1.0);
}
`

const resolveFragmentSource = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D scene;
out vec4 color;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  p.y = textureSize(scene, 0).y - 1 - p.y;
  ivec4 b = ivec4(floor(texelFetch(scene, p, 0) * 255.0 + 0.5));
  int a = b.a;
  ivec3 rgb = ivec3(0);
  if (a > 0) rgb = min(ivec3(255), (b.rgb * 255 + a / 2) / a);
  color = vec4(ivec4(rgb, a)) / 255.0;
}
`

export interface ExportResolveTarget {
  bindScene: () => void
  resolve: () => void
  readSync: () => Uint8Array
  finishRead: () => void
  dispose: () => void
}

function hasResolveApis(gl: WebGL2RenderingContext): boolean {
  return (
    typeof gl.createFramebuffer === 'function' &&
    typeof gl.bindFramebuffer === 'function' &&
    typeof gl.framebufferTexture2D === 'function' &&
    typeof gl.createRenderbuffer === 'function' &&
    typeof gl.bindRenderbuffer === 'function' &&
    typeof gl.renderbufferStorage === 'function' &&
    typeof gl.framebufferRenderbuffer === 'function' &&
    typeof gl.checkFramebufferStatus === 'function' &&
    typeof gl.deleteFramebuffer === 'function' &&
    typeof gl.deleteRenderbuffer === 'function' &&
    typeof gl.readPixels === 'function' &&
    typeof gl.texImage2D === 'function' &&
    typeof gl.texParameteri === 'function' &&
    typeof gl.createVertexArray === 'function'
  )
}

function compileResolveProgram(gl: WebGL2RenderingContext): WebGLProgram | null {
  const program = gl.createProgram() as WebGLProgram | null
  if (!program) return null
  for (const [type, source] of [
    [gl.VERTEX_SHADER, resolveVertexSource],
    [gl.FRAGMENT_SHADER, resolveFragmentSource]
  ] as const) {
    const shader = gl.createShader(type)
    if (!shader) {
      gl.deleteProgram(program)
      return null
    }
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      gl.deleteShader(shader)
      gl.deleteProgram(program)
      return null
    }
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program)
    return null
  }
  return program
}

function makeLinearTexture(gl: WebGL2RenderingContext, width: number, height: number, data: Uint8Array | null = null): WebGLTexture | null {
  const tex = gl.createTexture() as WebGLTexture | null
  if (!tex) return null
  gl.bindTexture(gl.TEXTURE_2D, tex)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, data)
  return tex
}

function probeResolveShader(
  gl: WebGL2RenderingContext,
  program: WebGLProgram,
  vao: WebGLVertexArrayObject,
  sceneLoc: WebGLUniformLocation | null
): boolean {
  // Bottom row (y=0): transparent non-zero RGB + opaque RGB; top row (y=1): alpha 128 + alpha 1.
  const input = new Uint8Array([
    200, 100, 50, 0, 100, 200, 50, 255,
    64, 32, 16, 128, 10, 20, 30, 1
  ])
  const expected = new Uint8Array([
    128, 64, 32, 128, 255, 255, 255, 1,
    0, 0, 0, 0, 100, 200, 50, 255
  ])
  const probeIn = makeLinearTexture(gl, 2, 2, input)
  const probeOut = makeLinearTexture(gl, 2, 2)
  const probeFbo = gl.createFramebuffer() as WebGLFramebuffer | null
  if (!probeIn || !probeOut || !probeFbo) {
    if (probeIn) gl.deleteTexture(probeIn)
    if (probeOut) gl.deleteTexture(probeOut)
    if (probeFbo) gl.deleteFramebuffer(probeFbo)
    return false
  }
  try {
    gl.bindFramebuffer(gl.FRAMEBUFFER, probeFbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, probeOut, 0)
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return false
    gl.viewport(0, 0, 2, 2)
    gl.disable(gl.BLEND)
    gl.disable(gl.DEPTH_TEST)
    gl.disable(gl.DITHER)
    gl.useProgram(program)
    gl.bindVertexArray(vao)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, probeIn)
    gl.uniform1i(sceneLoc, 0)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    const actual = new Uint8Array(16)
    gl.readPixels(0, 0, 2, 2, gl.RGBA, gl.UNSIGNED_BYTE, actual)
    return actual.every((value, idx) => value === expected[idx])
  } catch {
    return false
  } finally {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.enable(gl.DEPTH_TEST)
    gl.enable(gl.DITHER)
    gl.deleteFramebuffer(probeFbo)
    gl.deleteTexture(probeOut)
    gl.deleteTexture(probeIn)
  }
}

const glHandle = <T>(value: T): T | null => value

export function createExportResolveTarget(
  gl: WebGL2RenderingContext,
  width: number,
  height: number
): ExportResolveTarget | null {
  if (!hasResolveApis(gl) || width <= 0 || height <= 0) return null
  let program: WebGLProgram | null = null
  let vao: WebGLVertexArrayObject | null = null
  let sceneTex: WebGLTexture | null = null
  let resolveTex: WebGLTexture | null = null
  let depthRb: WebGLRenderbuffer | null = null
  let sceneFbo: WebGLFramebuffer | null = null
  let resolveFbo: WebGLFramebuffer | null = null
  let output: Uint8Array | null = null
  let disposed = false

  const dispose = (): void => {
    if (disposed) return
    disposed = true
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    if (sceneFbo) gl.deleteFramebuffer(sceneFbo)
    if (resolveFbo) gl.deleteFramebuffer(resolveFbo)
    if (depthRb) gl.deleteRenderbuffer(depthRb)
    if (sceneTex) gl.deleteTexture(sceneTex)
    if (resolveTex) gl.deleteTexture(resolveTex)
    if (vao) gl.deleteVertexArray(vao)
    if (program) gl.deleteProgram(program)
    output = null
  }

  try {
    program = compileResolveProgram(gl)
    vao = glHandle(gl.createVertexArray())
    if (!program || !vao) {
      dispose()
      return null
    }
    const sceneLoc = gl.getUniformLocation(program, 'scene')
    if (!probeResolveShader(gl, program, vao, sceneLoc)) {
      dispose()
      return null
    }
    sceneTex = makeLinearTexture(gl, width, height)
    resolveTex = makeLinearTexture(gl, width, height)
    depthRb = glHandle(gl.createRenderbuffer())
    sceneFbo = glHandle(gl.createFramebuffer())
    resolveFbo = glHandle(gl.createFramebuffer())
    if (!sceneTex || !resolveTex || !depthRb || !sceneFbo || !resolveFbo) {
      dispose()
      return null
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, sceneFbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, sceneTex, 0)
    gl.bindRenderbuffer(gl.RENDERBUFFER, depthRb)
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, width, height)
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depthRb)
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, width, height)
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depthRb)
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        dispose()
        return null
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, resolveFbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, resolveTex, 0)
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      dispose()
      return null
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    output = new Uint8Array(width * height * 4)

    return {
      bindScene: () => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, sceneFbo)
        gl.viewport(0, 0, width, height)
        gl.enable(gl.DEPTH_TEST)
        gl.enable(gl.DITHER)
        gl.disable(gl.BLEND)
        gl.depthMask(true)
      },
      resolve: () => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, resolveFbo)
        gl.viewport(0, 0, width, height)
        gl.disable(gl.BLEND)
        gl.disable(gl.DEPTH_TEST)
        gl.disable(gl.DITHER)
        gl.useProgram(program)
        gl.bindVertexArray(vao)
        gl.activeTexture(gl.TEXTURE0)
        gl.bindTexture(gl.TEXTURE_2D, sceneTex)
        gl.uniform1i(sceneLoc, 0)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
      },
      readSync: () => {
        const dst = output ?? new Uint8Array(width * height * 4)
        output = dst
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, dst)
        return dst
      },
      finishRead: () => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null)
        gl.enable(gl.DEPTH_TEST)
        gl.enable(gl.DITHER)
        gl.depthMask(true)
      },
      dispose
    }
  } catch {
    dispose()
    return null
  }
}
