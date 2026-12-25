/**
 * Zero-copy GPU WebGL fragment shader renderer for full-resolution, 60fps
 * live transition previews in the main player (vortex, ripple, shockwave,
 * cyberglitch, cyberscan, holowipe, datamosh). Uploads HTMLVideoElement frames
 * directly on the GPU with hardware LINEAR filtering (no CPU getImageData).
 */

import type { ProjectCanvas, TransitionEffect } from '@shared/types'
import { shortFrameRect } from '@shared/short-frame'
import { shaderVersion, alleyBranch, alleyTexture, alleyUniform } from '@shared/alley-gl'
import type { AlleyTransitionEffect } from '@shared/alley-transitions'
import { isRunnerTransition, type RunnerTransitionEffect } from '@shared/transitions/registry'
import { createTransitionRunner, type TransitionRunner } from '@shared/transitions/runner'
import { glitchTearPixels } from '@shared/cyberpunk-transitions'
import { shockwavePushPixels } from '@shared/shader-transitions'

export type GpuTransitionEffect =
  | 'vortex' | 'ripple' | 'shockwave'
  | 'cyberglitch' | 'cyberscan' | 'holowipe' | 'datamosh'
  | 'pixelize'
  | AlleyTransitionEffect
  | RunnerTransitionEffect

const GPU_EFFECT_MODE: Record<Exclude<GpuTransitionEffect, RunnerTransitionEffect>, number> = {
  vortex: 0,
  ripple: 1,
  shockwave: 2,
  cyberglitch: 3,
  cyberscan: 4,
  holowipe: 5,
  datamosh: 6,
  pixelize: 7,
  pixeldigitize: 8,
  uvburst: 9,
  alleyneon: 10,
  scansweep: 11
}

export function isGpuTransitionEffect(effect: TransitionEffect | undefined): effect is GpuTransitionEffect {
  return effect !== undefined && (effect in GPU_EFFECT_MODE || isRunnerTransition(effect))
}

const VERTEX_SHADER = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5);
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`

const FRAGMENT_SHADER = `
precision highp float;
varying vec2 vUv;
uniform sampler2D uTexA;
uniform sampler2D uTexB;
uniform vec4 uRectA;
uniform vec4 uRectB;
uniform float uProgress;
uniform float uAspect;
uniform int uMode;
// Project canvas size and the effect's export displacement in its pixels (Shockwave push, Cyberpunk glitch tear).
uniform vec2 uCanvas;
uniform float uDisplacePx;
${alleyUniform}

float wrapMirror(float v) {
  float m = mod(v, 2.0);
  if (m < 0.0) m += 2.0;
  return m <= 1.0 ? m : 2.0 - m;
}

vec3 sampleMapped(sampler2D tex, vec4 rect, vec2 uv) {
  vec2 m = vec2(wrapMirror(uv.x), wrapMirror(uv.y));
  vec2 t = rect.xy + m * rect.zw;
  if (t.x < 0.0 || t.x > 1.0 || t.y < 0.0 || t.y > 1.0) return vec3(0.0);
  return texture2D(tex, t).rgb;
}

void main() {
  float p = clamp(uProgress, 0.0, 1.0);
  float env = sin(3.14159265 * p);
  float ratio = max(0.1, uAspect);
  vec2 d = vec2((vUv.x - 0.5) * 2.0 * ratio, (vUv.y - 0.5) * 2.0);
  float diag = length(vec2(ratio, 1.0));
  float r = length(d) / diag;
  float invR = r > 0.0001 ? 1.0 / (r * diag) : 0.0;

  if (uMode == 0) {
    // Vortex swirl
    float s = 0.24 * env * exp(-3.2 * r * r);
    vec2 w = vUv + vec2(-(d.y / diag) * s, (d.x / diag) * s);
    float m = p * p * (3.0 - 2.0 * p);
    vec3 col = mix(sampleMapped(uTexA, uRectA, w), sampleMapped(uTexB, uRectB, w), m);
    gl_FragColor = vec4(col, 1.0);
    return;
  }
  if (uMode == 1) {
    // Liquid ripple: start reveal behind origin so p=0 is strictly 100% outgoing.
    float wave = sin(24.0 * r - 12.0 * p) * exp(-2.2 * r) * env * 0.10;
    vec2 w = vUv + d * invR * wave;
    float m = clamp((p * 1.32 - r) / 0.28, 0.0, 1.0);
    vec3 col = mix(sampleMapped(uTexA, uRectA, w), sampleMapped(uTexB, uRectB, w), m);
    gl_FragColor = vec4(col, 1.0);
    return;
  }
  if (uMode == 2) {
    // Shockwave ring: start front behind origin so p=0 has zero center spot.
    float ringR = -0.04 + p * 1.12;
    float dist = (r - ringR) / 0.11;
    float ring = exp(-dist * dist) * env;
    // As export's displace map: push / (|d| + 0.05) along d, in canvas pixels.
    vec2 w = vUv + d / (length(d) + 0.05) * ring * uDisplacePx / uCanvas;
    float m = clamp((ringR - r + 0.04) / 0.08, 0.0, 1.0);
    vec3 col = mix(sampleMapped(uTexA, uRectA, w), sampleMapped(uTexB, uRectB, w), m) + vec3(ring * 0.34);
    gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    return;
  }
  if (uMode == 3) {
    // Cyberpunk glitch: evenly shuffled band switch times + RGB split + tearing + neon bursts
    float band = min(19.0, floor(vUv.y * 20.0));
    float stepT = floor(p * 16.0);
    float h = sin(band * 27.3 + stepT * 11.7);
    float tear = abs(h) > 0.52 ? sign(h) * uDisplacePx * env / uCanvas.x : 0.0;
    float ca = 0.028 * env;
    float thresh = (mod(band * 7.0 + 3.0, 20.0) / 19.0) * 0.72 + 0.08;
    float m = p > thresh ? 1.0 : clamp((p - 0.82) / 0.18, 0.0, 1.0);
    vec3 a = vec3(
      sampleMapped(uTexA, uRectA, vUv + vec2(tear + ca, 0.0)).r,
      sampleMapped(uTexA, uRectA, vUv + vec2(tear, 0.0)).g,
      sampleMapped(uTexA, uRectA, vUv + vec2(tear - ca, 0.0)).b
    );
    vec3 b = vec3(
      sampleMapped(uTexB, uRectB, vUv + vec2(tear + ca, 0.0)).r,
      sampleMapped(uTexB, uRectB, vUv + vec2(tear, 0.0)).g,
      sampleMapped(uTexB, uRectB, vUv + vec2(tear - ca, 0.0)).b
    );
    vec3 col = mix(a, b, m);
    if (abs(h) > 0.84 && sin(vUv.x * 11.0 + band * 2.7 + stepT * 5.3) > 0.38) {
      vec3 neon = h > 0.0 ? vec3(0.0, 0.96, 1.0) : vec3(1.0, 0.14, 0.80);
      col = mix(col, neon, 0.58 * env);
    }
    gl_FragColor = vec4(col, 1.0);
    return;
  }
  if (uMode == 4) {
    // Cyber laser scan
    float scanY = -0.08 + p * 1.20;
    float dist = vUv.y - scanY;
    float m = vUv.y < scanY ? clamp(p / 0.05, 0.0, 1.0) : clamp((p - 0.86) / 0.14, 0.0, 1.0);
    vec3 col = mix(sampleMapped(uTexA, uRectA, vUv), sampleMapped(uTexB, uRectB, vUv), m);
    float dNorm = dist / 0.016;
    float core = exp(-(dNorm * dNorm)) * env;
    float trail = dist < 0.0 && dist > -0.24 ? pow(max(0.0001, 1.0 + dist / 0.24), 1.8) * env : 0.0;
    float gx = abs(fract(vUv.x * (ratio < 1.0 ? 8.0 : 14.0)) - 0.5);
    float gy = abs(fract(vUv.y * 10.0) - 0.5);
    float grid = (gx > 0.45 || gy > 0.44) && abs(dist) < 0.20 ? 0.42 * (1.0 - abs(dist) / 0.20) * env : 0.0;
    float a = clamp(max(max(core * 0.96, trail * 0.72), grid), 0.0, 1.0);
    float wSum = max(0.001, core + trail + grid);
    vec3 neon = clamp((vec3(0.92, 1.0, 1.0) * core + vec3(1.0, 0.16, 0.83) * trail + vec3(0.0, 0.90, 1.0) * grid) / wSum, 0.0, 1.0);
    gl_FragColor = vec4(mix(col, neon, a), 1.0);
    return;
  }
  if (uMode == 5) {
    // Hologram dissolve
    float cols = ratio < 1.0 ? 14.0 : 24.0;
    float colIdx = min(cols - 1.0, floor(vUv.x * cols));
    float thresh = abs(sin(colIdx * 19.37 + sin(colIdx * 6.13) * 3.7)) * 0.68;
    float localP = clamp((p - thresh) / 0.30, 0.0, 1.0);
    float m = max(localP, clamp((p - 0.82) / 0.18, 0.0, 1.0));
    float edge = sin(3.14159265 * localP);
    float jitter = edge * sin(vUv.y * 48.0 + p * 35.0) * 0.016;
    vec3 a = vec3(
      sampleMapped(uTexA, uRectA, vUv + vec2(jitter, 0.0)).r,
      sampleMapped(uTexA, uRectA, vUv + vec2(jitter * 0.5, 0.0)).g,
      sampleMapped(uTexA, uRectA, vUv - vec2(jitter, 0.0)).b
    );
    vec3 b = vec3(
      sampleMapped(uTexB, uRectB, vUv + vec2(jitter, 0.0)).r,
      sampleMapped(uTexB, uRectB, vUv + vec2(jitter * 0.5, 0.0)).g,
      sampleMapped(uTexB, uRectB, vUv - vec2(jitter, 0.0)).b
    );
    float scan = 0.5 + 0.5 * sin(vUv.y * 165.0 + p * 22.0);
    float glow = clamp(edge * (0.45 + 0.55 * scan) * 0.82 * min(1.0, env * 1.4), 0.0, 1.0);
    vec3 holo = vec3(0.11 + edge * 0.28, 0.95, 1.0);
    gl_FragColor = vec4(mix(mix(a, b, m), holo, glow), 1.0);
    return;
  }
  if (uMode == 7) {
    // Pixelate: hard-edged square mosaic blocks coarsening toward midpoint (matches FFmpeg xfade=pixelize)
    float rows = 1.0 / (0.005 + env * 0.095);
    vec2 grid = vec2(max(4.0, floor(rows * ratio + 0.5)), max(4.0, floor(rows + 0.5)));
    vec2 sampleUv = env > 0.005 ? (floor(vUv * grid) + 0.5) / grid : vUv;
    float m = p * p * (3.0 - 2.0 * p);
    vec3 col = mix(sampleMapped(uTexA, uRectA, sampleUv), sampleMapped(uTexB, uRectB, sampleUv), m);
    gl_FragColor = vec4(col, 1.0);
    return;
  }
${alleyBranch}
  // Mode 6: Neon warp (datamosh) — taper warp near edges so HUD/timestamps never mirror-fold
  float edgeFade = clamp(min(min(vUv.x, 1.0 - vUv.x), min(vUv.y, 1.0 - vUv.y)) / 0.14, 0.0, 1.0);
  float warp = pow(max(r, 0.0001), 1.35) * 0.22 * env * edgeFade;
  vec2 dir = d * invR;
  float m = p * p * (3.0 - 2.0 * p);
  vec3 a = vec3(
    sampleMapped(uTexA, uRectA, vUv + dir * warp * 1.38).r,
    sampleMapped(uTexA, uRectA, vUv + dir * warp).g,
    sampleMapped(uTexA, uRectA, vUv + dir * warp * 0.62).b
  );
  vec3 b = vec3(
    sampleMapped(uTexB, uRectB, vUv + dir * warp * 1.38).r,
    sampleMapped(uTexB, uRectB, vUv + dir * warp).g,
    sampleMapped(uTexB, uRectB, vUv + dir * warp * 0.62).b
  );
  float bloom = clamp((r - 0.52) / 0.48, 0.0, 1.0) * env * 0.42;
  vec3 neon = vUv.x < 0.5 ? vec3(1.0, 0.15, 0.82) : vec3(0.07, 0.93, 1.0);
  gl_FragColor = vec4(mix(mix(a, b, m), neon, bloom), 1.0);
}
`

export interface WebGlTransitionRenderer {
  render: (params: {
    effect: GpuTransitionEffect
    progress: number
    canvas: Pick<ProjectCanvas, 'width' | 'height'>
    fit: 'contain' | 'cover'
    shortPosition?: number
    outgoing: HTMLVideoElement | 'black' | null
    incoming: HTMLVideoElement | 'black' | null
  }) => boolean
  dispose: () => void
}

type GlContext = WebGLRenderingContext | WebGL2RenderingContext

function compileShader(gl: GlContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type)
  if (!shader) return null
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader)
    return null
  }
  return shader
}

function configureTexture(gl: GlContext): WebGLTexture {
  const texture = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  return texture
}

function uvRectForVideo(
  video: HTMLVideoElement | 'black',
  canvas: Pick<ProjectCanvas, 'width' | 'height'>,
  fit: 'contain' | 'cover',
  shortPosition?: number
): readonly [number, number, number, number] {
  if (video === 'black' || video.videoWidth <= 0 || video.videoHeight <= 0) return [0, 0, 1, 1]
  if (shortPosition !== undefined) {
    const crop = shortFrameRect({ ...canvas, fps: 60, fit }, { width: video.videoWidth, height: video.videoHeight }, shortPosition)
    return [crop.left, crop.top, crop.width, crop.height]
  }
  const videoAspect = video.videoWidth / video.videoHeight
  const stageAspect = canvas.height > 0 ? canvas.width / canvas.height : 16 / 9
  if (Math.abs(videoAspect - stageAspect) < 0.001) return [0, 0, 1, 1]
  const cover = fit === 'cover'
  if ((videoAspect > stageAspect) === cover) {
    const w = stageAspect / videoAspect
    return [(1 - w) / 2, 0, w, 1]
  }
  const h = videoAspect / stageAspect
  return [0, (1 - h) / 2, 1, h]
}

const BLACK_PIXEL = new Uint8Array([0, 0, 0, 255])

function uploadSource(gl: GlContext, unit: number, texture: WebGLTexture, source: HTMLVideoElement | 'black' | null): boolean {
  gl.activeTexture(unit)
  gl.bindTexture(gl.TEXTURE_2D, texture)
  if (source === 'black') {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, BLACK_PIXEL)
    return true
  }
  if (!source || source.readyState < 2 || source.videoWidth <= 0 || source.videoHeight <= 0) return false
  try {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source)
    return true
  } catch {
    return false
  }
}

/** Creates a reusable GPU WebGL transition renderer for a `<canvas>`, or `null` if WebGL is unavailable. */
export function createWebGlTransitionRenderer(canvasElement: HTMLCanvasElement): WebGlTransitionRenderer | null {
  const attrs: WebGLContextAttributes = { alpha: true, antialias: false, depth: false, preserveDrawingBuffer: false }
  const gl2 = canvasElement.getContext('webgl2', attrs)
  const gl1 = gl2 ? null : canvasElement.getContext('webgl', attrs)
  const gl: GlContext | null = gl2 ?? gl1
  if (!gl) return null
  const modern = Boolean(gl2)
  const vs = compileShader(gl, gl.VERTEX_SHADER, shaderVersion(VERTEX_SHADER, true, modern))
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, shaderVersion(FRAGMENT_SHADER, false, modern))
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs)
    if (fs) gl.deleteShader(fs)
    return null
  }
  const program = gl.createProgram()
  gl.attachShader(program, vs)
  gl.attachShader(program, fs)
  gl.linkProgram(program)
  gl.deleteShader(vs)
  gl.deleteShader(fs)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program)
    return null
  }
  const buffer = gl.createBuffer()
  const texA = configureTexture(gl)
  const texB = configureTexture(gl)
  const alley = alleyTexture(gl, program)
  let runner: TransitionRunner | undefined
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
  const aPos = gl.getAttribLocation(program, 'aPos')
  const uTexA = gl.getUniformLocation(program, 'uTexA')
  const uTexB = gl.getUniformLocation(program, 'uTexB')
  const uRectA = gl.getUniformLocation(program, 'uRectA')
  const uRectB = gl.getUniformLocation(program, 'uRectB')
  const uProgress = gl.getUniformLocation(program, 'uProgress')
  const uAspect = gl.getUniformLocation(program, 'uAspect')
  const uMode = gl.getUniformLocation(program, 'uMode')
  const uCanvas = gl.getUniformLocation(program, 'uCanvas')
  const uDisplacePx = gl.getUniformLocation(program, 'uDisplacePx')

  return {
    render({ effect, progress, canvas, fit, shortPosition, outgoing, incoming }) {
      if (gl.isContextLost()) return false
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      const targetW = Math.max(2, Math.min(canvas.width, Math.round((canvasElement.clientWidth || canvas.width) * dpr)))
      const targetH = Math.max(2, Math.min(canvas.height, Math.round((canvasElement.clientHeight || canvas.height) * dpr)))
      if (canvasElement.width !== targetW || canvasElement.height !== targetH) {
        canvasElement.width = targetW
        canvasElement.height = targetH
      }
      if (!uploadSource(gl, gl.TEXTURE0, texA, outgoing) || !uploadSource(gl, gl.TEXTURE1, texB, incoming)) {
        gl.viewport(0, 0, targetW, targetH)
        gl.clearColor(0, 0, 0, 0)
        gl.clear(gl.COLOR_BUFFER_BIT)
        return false
      }
      const aspect = canvas.height > 0 ? canvas.width / canvas.height : 16 / 9
      gl.viewport(0, 0, targetW, targetH)
      const rectA = uvRectForVideo(outgoing ?? 'black', canvas, fit, shortPosition)
      const rectB = uvRectForVideo(incoming ?? 'black', canvas, fit, shortPosition)
      if (isRunnerTransition(effect)) {
        if (!gl2) return false
        runner ??= createTransitionRunner(gl2)
        return runner.drawPreview(effect, progress, { from: rectA, to: rectB }, aspect, [targetW, targetH])
      }
      gl.useProgram(program)
      if (!alley.update(effect, progress, aspect)) return false
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
      gl.enableVertexAttribArray(aPos)
      gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0)
      gl.uniform1i(uTexA, 0)
      gl.uniform1i(uTexB, 1)
      gl.uniform4f(uRectA, rectA[0], rectA[1], rectA[2], rectA[3])
      gl.uniform4f(uRectB, rectB[0], rectB[1], rectB[2], rectB[3])
      gl.uniform1f(uProgress, progress)
      gl.uniform1f(uAspect, aspect)
      gl.uniform1i(uMode, GPU_EFFECT_MODE[effect])
      gl.uniform2f(uCanvas, canvas.width, canvas.height)
      gl.uniform1f(uDisplacePx, effect === 'shockwave' ? shockwavePushPixels(canvas.width, canvas.height) : glitchTearPixels(canvas.width, canvas.height))
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
      return true
    },
    dispose() {
      runner?.dispose()
      alley.dispose()
      gl.deleteTexture(texA)
      gl.deleteTexture(texB)
      gl.deleteBuffer(buffer)
      gl.deleteProgram(program)
    }
  }
}
