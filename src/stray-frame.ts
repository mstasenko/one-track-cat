import { strayGrid, strayProgress, straySampler, type StrayTransitionEffect } from './stray-transitions'

export interface StrayFrame {
  effect: StrayTransitionEffect
  w: number
  h: number
  p: number
  atlas: Uint8Array
  mask?: string
}

let recent: StrayFrame | undefined

// Top half is coverage. Bottom half is straight RGBA. Video UVs remain continuous.
function raster(effect: StrayTransitionEffect, w: number, h: number, p: number): StrayFrame {
  const bytes = 4 * w * h
  const atlas = new Uint8Array(bytes * 2)
  const sample = straySampler(effect, p, w / h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const s = sample(x, y)
      const i = 4 * (y * w + x)
      atlas[i] = Math.round(s.mix * 255)
      atlas[i + 3] = 255
      atlas[bytes + i] = s.r
      atlas[bytes + i + 1] = s.g
      atlas[bytes + i + 2] = s.b
      atlas[bytes + i + 3] = Math.round(s.a * 255)
    }
  }
  return { effect, w, h, p, atlas }
}

export function strayFrame(effect: StrayTransitionEffect, progress: number, aspect: number): StrayFrame {
  const [w, h] = strayGrid(aspect)
  const p = strayProgress(progress)
  if (recent?.effect === effect && recent.p === p && recent.w === w) return recent
  recent = raster(effect, w, h, p)
  return recent
}

function maskRow(frame: StrayFrame, y: number, paths: Map<number, string>): void {
  const { w, atlas } = frame
  const mask = (x: number): number => atlas[4 * (w * y + x)] ?? 0
  for (let x = 0; x < w;) {
    const m = mask(x)
    let end = x + 1
    while (end < w && mask(end) === m) end++
    if (m) paths.set(m, (paths.get(m) ?? '') + `M${x} ${y}h${end - x}v1H${x}Z`)
    x = end
  }
}

export function strayMaskImage(effect: StrayTransitionEffect, progress: number, aspect = 16 / 9): string {
  const frame = strayFrame(effect, progress, aspect)
  if (frame.mask) return frame.mask
  const { w, h } = frame
  const paths = new Map<number, string>()
  for (let y = 0; y < h; y++) maskRow(frame, y, paths)
  const content = Array.from(paths, ([m, d]) => `<path fill-opacity="${m / 255}" d="${d}"/>`).join('')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" ` +
    `preserveAspectRatio="none" shape-rendering="crispEdges" fill="white">${content}</svg>`
  frame.mask = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
  return frame.mask
}

export function drawStrayLight(context: CanvasRenderingContext2D, frame: StrayFrame): void {
  const { atlas, w, h } = frame
  const image = context.createImageData(w, h)
  image.data.set(atlas.subarray(4 * w * h))
  context.putImageData(image, 0, 0)
}
