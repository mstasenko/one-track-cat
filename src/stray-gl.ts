import { strayFrame } from './stray-frame'
import { isStrayTransition } from './stray-transitions'

export const strayUniform = 'uniform highp sampler2D uStray;'

export const strayBranch = `
  if (uMode >= 8 && uMode <= 11) {
    if (p <= 0.03125) {
      gl_FragColor = vec4(sampleMapped(uTexA, uRectA, vUv), 1.0);
      return;
    }
    if (p >= 0.96875) {
      gl_FragColor = vec4(sampleMapped(uTexB, uRectB, vUv), 1.0);
      return;
    }
    vec2 uv = vec2(vUv.x, 0.5 * vUv.y);
    float coverage = texture2D(uStray, uv).r;
    vec4 ink = texture2D(uStray, uv + vec2(0.0, 0.5));
    vec3 base = mix(sampleMapped(uTexA, uRectA, vUv),
                    sampleMapped(uTexB, uRectB, vUv), coverage);
    base = floor(base * 255.0 + 0.5) / 255.0;
    gl_FragColor = vec4(mix(base, ink.rgb, ink.a), 1.0);
    return;
  }
`

export function shaderVersion(source: string, vertex: boolean, modern: boolean): string {
  if (!modern) return source
  const prefix = '#version 300 es\n'
  if (vertex) return prefix + source.replaceAll('attribute ', 'in ').replaceAll('varying ', 'out ')
  return prefix + 'out highp vec4 resultColor;\n' + source.replaceAll('varying ', 'in ')
    .replaceAll('texture2D(', 'texture(').replaceAll('gl_FragColor', 'resultColor')
}

export function strayTexture(gl: WebGLRenderingContext | WebGL2RenderingContext, program: WebGLProgram) {
  const location = gl.getUniformLocation(program, 'uStray')
  let texture: WebGLTexture | null = null
  return {
    update(effect: string, progress: number, aspect: number): boolean {
      if (!isStrayTransition(effect)) return true
      const { w, h, atlas } = strayFrame(effect, progress, aspect)
      gl.activeTexture(gl.TEXTURE2)
      texture ??= gl.createTexture()
      // WebGL1/2 createTexture returns null on context loss (DOM lib types omit null in some versions).
      if (!(texture as WebGLTexture | null)) return false
      gl.bindTexture(gl.TEXTURE_2D, texture)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, 2 * h, 0, gl.RGBA, gl.UNSIGNED_BYTE, atlas)
      gl.uniform1i(location, 2)
      return true
    },
    dispose(): void {
      if (texture) gl.deleteTexture(texture)
    }
  }
}
