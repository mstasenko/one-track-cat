import { expect, test, _electron as electron } from '@playwright/test'
import { dismissHardwareWarningIfNeeded, e2eEnvironment, main } from './support'

interface Probe {
  renderer: string
  pixel: number[]
}

// Transitions are drawn and exported through WebGL2, so the app needs it in every graphics mode, including the
// CPU-only mode of this suite, where Chromium's GPU is off and only its software rasterizer can provide it.
test('Provides WebGL2 with render-target readback when hardware acceleration is off', async () => {
  const app = await electron.launch({ args: [main], env: e2eEnvironment() })
  try {
    const page = await app.firstWindow()
    await dismissHardwareWarningIfNeeded(page)
    const probe = await page.evaluate((): Probe | string => {
      const gl = document.createElement('canvas').getContext('webgl2')
      if (!gl) return 'no WebGL2 context'
      const compile = (type: number, source: string): WebGLShader => {
        const shader = gl.createShader(type)
        if (!shader) throw new Error('no shader')
        gl.shaderSource(shader, source)
        gl.compileShader(shader)
        return shader
      }
      const program = gl.createProgram()
      const vertex = '#version 300 es\nvoid main() { vec2 p = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 4.0 - 1.0; gl_Position = vec4(p, 0.0, 1.0); }'
      const fragment = '#version 300 es\nprecision highp float; out vec4 color; void main() { color = vec4(gl_FragCoord.xy / 8.0, 0.6, 1.0); }'
      gl.attachShader(program, compile(gl.VERTEX_SHADER, vertex))
      gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragment))
      gl.linkProgram(program)
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return `link failed: ${gl.getProgramInfoLog(program) ?? ''}`
      const target = gl.createTexture()
      gl.bindTexture(gl.TEXTURE_2D, target)
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 8, 8)
      gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer())
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0)
      gl.viewport(0, 0, 8, 8)
      gl.useProgram(program)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      const pixel = new Uint8Array(4)
      gl.readPixels(2, 6, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
      const info = gl.getExtension('WEBGL_debug_renderer_info')
      return { renderer: String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)), pixel: [...pixel] }
    })
    expect(typeof probe === 'string' ? probe : '').toBe('')
    const { renderer, pixel } = probe as Probe
    process.stdout.write(`WebGL2 renderer: ${renderer}\n`)
    // Pixel (2, 6) has its centre at (2.5, 6.5) / 8.
    expect(pixel).toEqual([80, 207, 153, 255])
  } finally {
    await app.close()
  }
})
