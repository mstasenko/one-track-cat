// Bundled by transition-parity.spec.ts and evaluated in the app window: both runner paths on the same two pictures.
import { createTransitionRunner } from '../../src/transitions/runner'
import type { RunnerTransitionEffect } from '../../src/transitions/registry'
import { fromPlanes, interleave, meanDifference, outliers, picture, toPlanes } from './parity-planes'
import { comparePounce, setupPounce, showPounce } from './pounce-parity-page'

interface ParityResult {
  /** Mean |difference| of the NV12 bytes, and the share of bytes off by more than 8, against the preview converted. */
  previewExportMean: number
  previewExportOutliers: number
  midDifference: number
  /** Nearer the outgoing picture at progress 0.1 and nearer the incoming one at 0.9. */
  forward: boolean
  endpointsExact: boolean
  exportMs: number
}

function stacked(from: Uint8Array[], to: Uint8Array[]): Uint8Array {
  const parts = [from[0], to[0], from[1], to[1], from[2], to[2]] as Uint8Array[]
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) { out.set(part, offset); offset += part.length }
  return out
}

function texture(gl: WebGL2RenderingContext, unit: number, rgba: Uint8Array, width: number, height: number): void {
  gl.activeTexture(gl.TEXTURE0 + unit)
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture())
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba)
}

/** Preview path into an RGBA8 target, returned top row first as RGB. */
function preview(gl: WebGL2RenderingContext, run: ReturnType<typeof createTransitionRunner>, effect: RunnerTransitionEffect, progress: number, width: number, height: number): Uint8Array {
  const target = gl.createTexture()
  gl.activeTexture(gl.TEXTURE3)
  gl.bindTexture(gl.TEXTURE_2D, target)
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height)
  const framebuffer = gl.createFramebuffer()
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer)
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0)
  gl.viewport(0, 0, width, height)
  if (!run.drawPreview(effect, progress, { from: [0, 0, 1, 1], to: [0, 0, 1, 1] }, width / height, [width, height])) throw new Error('preview draw failed')
  const rgba = new Uint8Array(width * height * 4)
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, rgba)
  gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  gl.deleteFramebuffer(framebuffer)
  gl.deleteTexture(target)
  const rgb = new Uint8Array(width * height * 3)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const from = ((height - 1 - y) * width + x) * 4, to = (y * width + x) * 3
      rgb[to] = rgba[from] ?? 0; rgb[to + 1] = rgba[from + 1] ?? 0; rgb[to + 2] = rgba[from + 2] ?? 0
    }
  }
  return rgb
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index])
}

export function runParity(effect: RunnerTransitionEffect, width: number, height: number, timedWidth: number, timedHeight: number): ParityResult {
  const gl = document.createElement('canvas').getContext('webgl2')
  if (!gl) throw new Error('no WebGL2')
  const run = createTransitionRunner(gl)
  try {
    const a = picture(width, height, 0), b = picture(width, height, 1)
    const pa = toPlanes(a, width, height), pb = toPlanes(b, width, height)
    const pictures = stacked(pa, pb)
    const first = run.renderExport(effect, 0, width, height, pictures)
    const last = run.renderExport(effect, 1, width, height, pictures)
    const endpointsExact = equalBytes(first, interleave(pa, width, height)) && equalBytes(last, interleave(pb, width, height))
    // Every preview first: the export path binds its planes to the same texture units.
    texture(gl, 0, fromPlanes(pa, width, height), width, height)
    texture(gl, 1, fromPlanes(pb, width, height), width, height)
    const progresses = [0.25, 0.5, 0.75]
    const shown = progresses.map((progress) => preview(gl, run, effect, progress, width, height))
    let previewExportMean = 0, previewExportOutliers = 0, midDifference = 0
    const rgb = (rgba: Uint8Array): Uint8Array => rgba.filter((_, index) => index % 4 !== 3)
    const near = (progress: number): number => {
      const frame = preview(gl, run, effect, progress, width, height)
      return meanDifference(frame, rgb(a)) - meanDifference(frame, rgb(b))
    }
    const forward = near(0.1) < 0 && near(0.9) > 0
    progresses.forEach((progress, index) => {
      const frame = shown[index] ?? new Uint8Array()
      const exported = run.renderExport(effect, progress, width, height, pictures)
      const expected = interleave(toPlanes(frame, width, height, 3), width, height)
      previewExportMean = Math.max(previewExportMean, meanDifference(exported, expected))
      previewExportOutliers = Math.max(previewExportOutliers, outliers(exported, expected))
      midDifference = Math.max(midDifference, Math.min(meanDifference(frame, rgb(a)), meanDifference(frame, rgb(b))))
    })
    const big = stacked(toPlanes(picture(timedWidth, timedHeight, 0), timedWidth, timedHeight), toPlanes(picture(timedWidth, timedHeight, 1), timedWidth, timedHeight))
    run.renderExport(effect, 0.5, timedWidth, timedHeight, big)
    const started = performance.now()
    for (const progress of [0.3, 0.6]) run.renderExport(effect, progress, timedWidth, timedHeight, big)
    return { previewExportMean, previewExportOutliers, midDifference, forward, endpointsExact, exportMs: (performance.now() - started) / 2 }
  } finally {
    run.dispose()
  }
}

/** A one-pixel grey checkerboard, or its negative. */
function checker(width: number, height: number, negative: boolean): Uint8Array {
  const rgba = new Uint8Array(width * height * 4).fill(255)
  for (let i = 0; i < width * height; i += 1) rgba.fill((i % width + Math.floor(i / width) + Number(negative)) % 2 * 255, i * 4, i * 4 + 3)
  return rgba
}

/**
 * Mean |difference| of the preview over the pixels within `radius` of uv (the whole frame without one) when only one
 * clip turns into its negative. Both clips are one-pixel checkerboards, so the result is 0 where that clip does not
 * show, small where it shows blurred and up to 255 where it shows sharp.
 */
export function clipChange(
  effect: RunnerTransitionEffect, width: number, height: number, progress: number, clip: 'from' | 'to', u = 0.5, v = 0.5, radius?: number
): number {
  const gl = document.createElement('canvas').getContext('webgl2')
  if (!gl) throw new Error('no WebGL2')
  const run = createTransitionRunner(gl)
  try {
    const [a, b] = [false, true].map((negative) => {
      texture(gl, 0, checker(width, height, negative && clip === 'from'), width, height)
      texture(gl, 1, checker(width, height, negative && clip === 'to'), width, height)
      return preview(gl, run, effect, progress, width, height)
    })
    const cx = Math.floor(u * width), cy = Math.floor(v * height), r = radius ?? Math.max(width, height)
    let sum = 0, count = 0
    for (let y = Math.max(cy - r, 0); y <= Math.min(cy + r, height - 1); y += 1) {
      for (let x = Math.max(cx - r, 0); x <= Math.min(cx + r, width - 1); x += 1) {
        const i = (y * width + x) * 3
        for (let c = i; c < i + 3; c += 1) sum += Math.abs((a?.[c] ?? 0) - (b?.[c] ?? 0))
        count += 3
      }
    }
    return sum / count
  } finally {
    run.dispose()
  }
}

Object.assign(window, {
  otcRunParity: runParity,
  otcClipChange: clipChange,
  otcPounce: { setup: setupPounce, show: showPounce, compare: comparePounce }
})
