import { createTransitionRunner, type TransitionRunner } from '@shared/transitions/runner'
import type { RunnerTransitionEffect } from '@shared/transitions/registry'

export interface CardPicture {
  width: number
  height: number
  /** RGBA bytes, top row first. */
  rgba: Uint8Array
}

interface CardState {
  canvas: HTMLCanvasElement
  gl: WebGL2RenderingContext
  runner: TransitionRunner
  textures: Map<CardPicture, WebGLTexture>
}

// One context for every effect card, made on the first runner card and kept: hovering through the picker must never
// create or destroy a WebGL2 context, and browsers keep only a few of them.
let state: CardState | null | undefined

function cardState(): CardState | null {
  if (state?.gl.isContextLost()) state = undefined
  if (state !== undefined) return state
  const canvas = document.createElement('canvas')
  const gl = typeof WebGL2RenderingContext === 'undefined' ? null : canvas.getContext('webgl2', { antialias: false, depth: false })
  state = gl ? { canvas, gl, runner: createTransitionRunner(gl), textures: new Map() } : null
  return state
}

function bindPicture(card: CardState, unit: 0 | 1, picture: CardPicture): void {
  const { gl } = card
  gl.activeTexture(gl.TEXTURE0 + unit)
  let texture = card.textures.get(picture)
  if (texture) {
    gl.bindTexture(gl.TEXTURE_2D, texture)
    return
  }
  texture = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, picture.width, picture.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, picture.rgba)
  card.textures.set(picture, texture)
}

/** Whether effect cards can draw runner transitions here (WebGL2), checked with the one card context. */
export function runnerCardAvailable(): boolean {
  return cardState() !== null
}

/**
 * Draws a runner transition between two sample pictures into `target` (a 2D canvas) with the runner that preview and export
 * use. False without WebGL2 (see runnerCardAvailable) or when the entry does not compile.
 */
export function drawRunnerCard(target: HTMLCanvasElement, effect: RunnerTransitionEffect, progress: number, from: CardPicture, to: CardPicture): boolean {
  const card = cardState()
  const context = target.getContext('2d')
  if (!card || !context) return false
  const { gl, canvas } = card
  // Resizing reallocates the drawing buffer: only when the card size changes.
  if (canvas.width !== target.width || canvas.height !== target.height) {
    canvas.width = target.width
    canvas.height = target.height
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  gl.viewport(0, 0, target.width, target.height)
  bindPicture(card, 0, from)
  bindPicture(card, 1, to)
  const whole = [0, 0, 1, 1] as const
  if (!card.runner.drawPreview(effect, progress, { from: whole, to: whole }, target.width / target.height, [target.width, target.height])) return false
  context.drawImage(canvas, 0, 0)
  return true
}
