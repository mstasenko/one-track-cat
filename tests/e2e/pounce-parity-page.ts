// The cat pounce preview as the player draws it: the two pictures in the preview's own layers (styles.css), styled by
// transitionStyles. Bundled into transition-parity-page.ts; transition-parity.spec.ts exports the same pictures.
import { transitionStyles } from '../../src/renderer/src/model/transitions'
import { fromPlanes, meanDifference, outliers, picture, toPlanes } from './parity-planes'

interface Layers {
  width: number
  height: number
  previous: HTMLCanvasElement
  incoming: HTMLCanvasElement
  shown: Uint8Array[]
}

let layers: Layers | undefined

function base64(bytes: Uint8Array): string {
  let text = ''
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(text)
}

function decoded(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(text), (char) => char.charCodeAt(0))
}

function joined(planes: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(planes.reduce((sum, plane) => sum + plane.length, 0))
  let offset = 0
  for (const plane of planes) { out.set(plane, offset); offset += plane.length }
  return out
}

function layer(rgba: Uint8Array, width: number, height: number, className: string): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  canvas.className = className
  canvas.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0)
  return canvas
}

/** Puts a preview stage at the top left of the window; returns the yuv420p frames the export gets, as base64. */
export function setupPounce(width: number, height: number): { from: string; to: string } {
  const from = toPlanes(picture(width, height, 0), width, height), to = toPlanes(picture(width, height, 1), width, height)
  const shown = [fromPlanes(from, width, height), fromPlanes(to, width, height)]
  const stage = document.createElement('div')
  stage.className = 'preview-stage'
  Object.assign(stage.style, {
    position: 'fixed', left: '0', top: '0', width: `${width}px`, height: `${height}px`, margin: '0', boxShadow: 'none', zIndex: '2147483647'
  })
  const previous = layer(shown[0] ?? new Uint8Array(), width, height, 'preview-source-video preview-transition-previous')
  const incomingLayer = document.createElement('div')
  incomingLayer.className = 'preview-transition-incoming-layer'
  const incoming = layer(shown[1] ?? new Uint8Array(), width, height, 'preview-transition-incoming')
  incomingLayer.append(incoming)
  stage.append(previous, incomingLayer)
  document.body.append(stage)
  layers = { width, height, previous, incoming, shown }
  return { from: base64(joined(from)), to: base64(joined(to)) }
}

export function showPounce(progress: number): void {
  if (!layers) throw new Error('no pounce stage')
  const styles = transitionStyles({ effect: 'catpounce', progress }, layers)
  layers.previous.removeAttribute('style')
  layers.incoming.removeAttribute('style')
  Object.assign(layers.previous.style, styles.previous)
  Object.assign(layers.incoming.style, styles.current)
}

/** Mean |difference| of the 4x4 luma pixels around (x, y): a local error that the frame means average away. */
function patchDifference(a: Uint8Array, b: Uint8Array, width: number, [x, y]: readonly [number, number]): number {
  const rows = [-2, -1, 0, 1].map((dy) => (y + dy) * width + x - 2)
  return rows.reduce((sum, row) => sum + meanDifference(a.subarray(row, row + 4), b.subarray(row, row + 4)), 0) / rows.length
}

/**
 * Byte differences of an exported yuv420p frame against a screenshot of the stage converted as the runner parity does,
 * in the whole frame and in luma patches around `centres`, and how far the screenshot is from the nearer of the two
 * pictures (the effect is visible).
 */
export async function comparePounce(
  exported: string, screenshot: string, centres: readonly (readonly [number, number])[]
): Promise<{ mean: number; outliers: number; effect: number; patches: number[] }> {
  if (!layers) throw new Error('no pounce stage')
  const { width, height, shown } = layers
  const image = await createImageBitmap(new Blob([decoded(screenshot)], { type: 'image/png' }), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' })
  const canvas = new OffscreenCanvas(width, height)
  const context = canvas.getContext('2d')
  if (!context || image.width !== width || image.height !== height) throw new Error(`screenshot is ${image.width}x${image.height}`)
  context.drawImage(image, 0, 0)
  const rgba = new Uint8Array(context.getImageData(0, 0, width, height).data.buffer)
  const actual = decoded(exported)
  const expected = joined(toPlanes(rgba, width, height))
  return {
    mean: meanDifference(actual, expected),
    outliers: outliers(actual, expected),
    effect: Math.min(...shown.map((source) => meanDifference(rgba, source))),
    patches: centres.map((centre) => patchDifference(actual, expected, width, centre))
  }
}
