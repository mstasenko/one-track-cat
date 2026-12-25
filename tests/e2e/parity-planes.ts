// Test pictures, their yuv420p planes and byte differences, shared by the parity pages.

export function picture(width: number, height: number, seed: number): Uint8Array {
  const rgba = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const u = x / width, v = y / height, i = (y * width + x) * 4
      rgba[i] = 40 + 160 * (seed ? v : u)
      rgba[i + 1] = 60 + 120 * (0.5 + 0.5 * Math.sin((u + seed * v) * 6.0))
      rgba[i + 2] = 50 + 150 * (seed ? 1 - u : v)
      rgba[i + 3] = 255
    }
  }
  return rgba
}

/** Limited-range BT.709 yuv420p, chroma averaged over each 2x2 block, as the runner's export path writes it. */
export function toPlanes(rgba: Uint8Array, width: number, height: number, channels = 4): Uint8Array[] {
  const y = new Uint8Array(width * height), u = new Uint8Array(width * height / 4), v = new Uint8Array(width * height / 4)
  const luma = (i: number): number => (0.2126 * (rgba[i] ?? 0) + 0.7152 * (rgba[i + 1] ?? 0) + 0.0722 * (rgba[i + 2] ?? 0)) / 255
  for (let i = 0; i < width * height; i += 1) y[i] = Math.round(16 + 219 * luma(i * channels))
  for (let cy = 0; cy < height / 2; cy += 1) {
    for (let cx = 0; cx < width / 2; cx += 1) {
      let cb = 0, cr = 0
      for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
        const i = ((cy * 2 + dy) * width + cx * 2 + dx) * channels
        const l = luma(i)
        cb += ((rgba[i + 2] ?? 0) / 255 - l) / 1.8556 / 4
        cr += ((rgba[i] ?? 0) / 255 - l) / 1.5748 / 4
      }
      u[cy * width / 2 + cx] = Math.round(128 + 224 * cb)
      v[cy * width / 2 + cx] = Math.round(128 + 224 * cr)
    }
  }
  return [y, u, v]
}

export function interleave(planes: Uint8Array[], width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height * 1.5)
  out.set(planes[0] ?? [])
  for (let i = 0; i < width * height / 4; i += 1) {
    out[width * height + i * 2] = planes[1]?.[i] ?? 0
    out[width * height + i * 2 + 1] = planes[2]?.[i] ?? 0
  }
  return out
}

/**
 * The RGB the export path decodes from `planes`: chroma sited at block centres and interpolated bilinearly, clamped at
 * the edges, as the export shader samples it. The preview then sees the same pictures, so thresholds fall alike.
 */
export function fromPlanes(planes: Uint8Array[], width: number, height: number): Uint8Array {
  const rgba = new Uint8ClampedArray(width * height * 4)
  const cw = width / 2, ch = height / 2
  const chroma = (plane: Uint8Array | undefined, x: number, y: number): number => {
    const kx = Math.min(Math.max((x + 0.5) / 2, 0.5), cw - 0.5) - 0.5, ky = Math.min(Math.max((y + 0.5) / 2, 0.5), ch - 0.5) - 0.5
    const x0 = Math.floor(kx), y0 = Math.floor(ky), fx = kx - x0, fy = ky - y0
    const at = (cx: number, cy: number): number => plane?.[Math.min(cy, ch - 1) * cw + Math.min(cx, cw - 1)] ?? 0
    return (at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy) + (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy
  }
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4
      const l = ((planes[0]?.[y * width + x] ?? 0) - 16) / 219, cb = (chroma(planes[1], x, y) - 128) / 224, cr = (chroma(planes[2], x, y) - 128) / 224
      rgba[i] = Math.round(255 * (l + 1.5748 * cr))
      rgba[i + 1] = Math.round(255 * (l - 0.18732 * cb - 0.46812 * cr))
      rgba[i + 2] = Math.round(255 * (l + 1.8556 * cb))
      rgba[i + 3] = 255
    }
  }
  return new Uint8Array(rgba.buffer)
}

export function meanDifference(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let sum = 0
  for (let i = 0; i < a.length; i += 1) sum += Math.abs((a[i] ?? 0) - (b[i] ?? 0))
  return sum / a.length
}

export function outliers(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let count = 0
  for (let i = 0; i < a.length; i += 1) if (Math.abs((a[i] ?? 0) - (b[i] ?? 0)) > 8) count += 1
  return count / a.length
}
