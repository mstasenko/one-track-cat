import { num } from './mesh'
import type { CatProfile, Vec2, Vec3 } from './types'

export const clamp = (x: number, lo = 0, hi = 1): number => Math.max(lo, Math.min(hi, x))
const hex = (c: readonly number[]): string => '#' + c.map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('')
const avg = (a: readonly number[]): number => a.reduce((s, v) => s + v, 0) / Math.max(1, a.length)
const color = (arr: readonly Vec3[]): Vec3 => [avg(arr.map((p) => p[0])), avg(arr.map((p) => p[1])), avg(arr.map((p) => p[2]))]
const light = ([r, g, b]: Vec3): number => 0.26 * r + 0.62 * g + 0.12 * b

interface PixelReader {
  px: (x: number, y: number) => Vec3
  oval: (x: number, y: number, rx: number, ry: number, keep?: (c: Vec3) => boolean) => Vec3[]
}

function makeReader(data: Uint8ClampedArray | Uint8Array, w: number, h: number): PixelReader {
  const px = (x: number, y: number): Vec3 => {
    const i = 4 * (clamp(Math.round(y), 0, h - 1) * w + clamp(Math.round(x), 0, w - 1))
    return [num(data, i), num(data, i + 1), num(data, i + 2)]
  }
  const oval = (x: number, y: number, rx: number, ry: number, keep: (c: Vec3) => boolean = () => true): Vec3[] => {
    const out: Vec3[] = []
    for (let j = -Math.floor(ry); j <= ry; j += 1) {
      for (let i = -Math.floor(rx); i <= rx; i += 1) {
        if ((i / rx) ** 2 + (j / ry) ** 2 <= 1) {
          const c = px(x + i, y + j)
          if (keep(c)) out.push(c)
        }
      }
    }
    return out
  }
  return { px, oval }
}

interface EyePoint { x: number; y: number }

function findBrightEyes(px: PixelReader['px'], w: number, h: number, delta: number): [EyePoint, EyePoint] | undefined {
  const candidates: { x: number; y: number; contrast: number }[] = []
  for (let y = 0.14 * h; y < 0.61 * h; y += delta) {
    for (let x = 0.14 * w; x < 0.86 * w; x += delta) {
      const v = light(px(x, y))
      if (v < 53) continue
      let contrast = 0
      for (let k = 0; k < 8; k += 1) {
        const a = k * Math.PI / 4
        contrast += clamp(v - light(px(x + 0.042 * w * Math.cos(a), y + 0.032 * w * Math.sin(a))), -90, 130)
      }
      if (contrast > 460) candidates.push({ x, y, contrast })
    }
  }
  let score = 0
  let eyes: [EyePoint, EyePoint] | undefined
  const best = candidates.sort((a, b) => b.contrast - a.contrast).slice(0, 650)
  for (const a of best) {
    for (const b of best) {
      const span = (b.x - a.x) / w
      const dy = Math.abs(b.y - a.y) / w
      if (span < 0.104 || span > 0.46 || dy > 0.045) continue
      const s = a.contrast + b.contrast - 3600 * dy - 300 * Math.abs(span - 0.19) - 500 * Math.abs((a.x + b.x) / w - 1)
        + 4 * light(px(b.x, b.y)) + 4 * light(px(a.x, a.y)) - 3 * light(px((a.x + b.x) / 2, a.y))
      if (s > score) {
        eyes = [{ x: a.x, y: a.y }, { x: b.x, y: b.y }]
        score = s
      }
    }
  }
  return eyes
}

function findSlitPupils(px: PixelReader['px'], w: number, h: number, delta: number): {
  pupils: { x: number; y: number; s: number }[]
  pupil?: EyePoint
  peak: number
} {
  const pupils: { x: number; y: number; s: number }[] = []
  let pupil: EyePoint | undefined
  let peak = 48
  const r = w * 0.021
  for (let j = 0.23 * h; j < 0.69 * h; j += delta) {
    for (let i = 0.23 * w; i < 0.77 * w; i += delta) {
      const mid = light(px(i, j))
      if (mid > 65) continue
      const a = light(px(i - r, j))
      const b = light(px(i + r, j))
      if (Math.min(a, b) < mid + 20) continue
      const top = light(px(i, j - 2 * r))
      const low = light(px(i, j + 2 * r))
      const v = light(px(i, j - 0.42 * r)) + light(px(i, j + 0.42 * r))
      const s = Math.min(a, b) + 0.55 * Math.min(top, low) - mid * 0.62 - v * 0.54 - 0.45 * Math.abs(a - b) - 0.29 * Math.abs(top - low) - 90 * Math.abs(i / w - 0.5)
      if (s > 42) pupils.push({ x: i, y: j, s })
      if (s > peak) {
        peak = s
        pupil = { x: i, y: j }
      }
    }
  }
  return { pupils, pupil, peak }
}

function locateEyes(px: PixelReader['px'], w: number, h: number): {
  found: boolean
  eyes: [EyePoint, EyePoint]
  side: number
  pupil?: EyePoint
} {
  const delta = Math.max(1, Math.round(w / 220))
  let eyes = findBrightEyes(px, w, h, delta)
  const { pupils, pupil, peak } = findSlitPupils(px, w, h, delta)
  let side = 0
  const paired = Boolean(eyes?.every((e) => Math.max(...px(e.x, e.y)) - Math.min(...px(e.x, e.y)) < 65))
  if (pupil && (!paired || eyes?.every((e) => Math.abs(e.y - pupil.y) > 0.10 * h))) {
    const mate = pupils
      .filter((e) => Math.abs(e.y - pupil.y) < 0.035 * w && Math.abs(e.x - pupil.x) > 0.12 * w && Math.abs(e.x - pupil.x) < 0.39 * w && e.s > peak * 0.57)
      .sort((a, b) => b.s - a.s)[0]
    if (mate) {
      const first = pupil.x <= mate.x ? { x: pupil.x, y: pupil.y } : { x: mate.x, y: mate.y }
      const second = pupil.x <= mate.x ? { x: mate.x, y: mate.y } : { x: pupil.x, y: pupil.y }
      eyes = [first, second]
    } else {
      let best = 0
      let span = 0
      for (const s of [-1, 1]) {
        for (let u = 0.082 * w; u < 0.19 * w; u += 2) {
          for (let v = 0.55 * u; v < 1.08 * u; v += 2) {
            const [r, g, b] = px(pupil.x + s * u, pupil.y + v)
            const sc = r - g - 1.6 * Math.abs(g - b) + 0.22 * r - 100 * Math.abs(v / u - 0.74)
            if (sc > best) {
              best = sc
              side = s
              span = 1.46 * u
            }
          }
        }
      }
      if (best > 52) {
        const other = { x: pupil.x + side * span, y: pupil.y }
        eyes = side > 0 ? [pupil, other] : [other, pupil]
      } else side = 0
    }
  }
  const found = Boolean(eyes)
  const resolved: [EyePoint, EyePoint] = eyes ?? [{ x: 0.39 * w, y: 0.40 * h }, { x: 0.61 * w, y: 0.40 * h }]
  if (!side) {
    for (const e of resolved) {
      let n = 0
      let sx = 0
      let sy = 0
      for (let j = -0.029 * w; j <= 0.029 * w; j += 1) {
        for (let i = -0.033 * w; i <= 0.033 * w; i += 1) {
          const v = light(px(e.x + i, e.y + j))
          if (v > 70 && v < 231) {
            sx += i
            sy += j
            n += 1
          }
        }
      }
      if (n) {
        e.x += sx / n
        e.y += sy / n
      }
    }
  }
  return { found, eyes: resolved, side, pupil }
}

function measureFluff(px: PixelReader['px'], edge: (s: number, v: number) => number, x: number, y: number, d: number, side: number): number {
  const widths: number[] = []
  const ragged: number[] = []
  for (const s of side ? [-side] : [-1, 1]) {
    let previous = 0
    for (let j = -0.08 * d; j < 0.69 * d; j += Math.max(1, d * 0.018)) {
      const t = edge(s, y + j)
      if (t <= 0.68 * d || t >= 1.63 * d) continue
      const at = (k: number): number => light(px(x + (t + k * d) * s, y + j))
      const grad = Math.abs(at(0.047) - at(-0.047))
      if (grad < 18) continue
      widths.push(1 - clamp(Math.abs(at(0.01) - at(-0.01)) / grad))
      if (previous) ragged.push(clamp(Math.abs(t - previous) / (0.065 * d)))
      previous = t
    }
  }
  const measured = clamp(0.83 * avg(widths) + 0.84 * avg(ragged) - 0.18)
  return widths.length < 7 ? 0.32 : side ? 0.57 * measured + 0.43 * 0.27 : measured
}

// All measurements are relative to the eye baseline. Prefer paired bright islands
// surrounded by darker fur, and fall back to a centered portrait for weak contrast.
export function analyzeCatPhoto({ data, width: w, height: h }: { data: Uint8ClampedArray | Uint8Array; width: number; height: number }): CatProfile {
  if (!Number.isSafeInteger(w) || !Number.isSafeInteger(h) || w < 1 || h < 1 || w * h !== data.length / 4) {
    throw new Error('Expected RGBA pixels for a single portrait')
  }
  const { px, oval } = makeReader(data, w, h)
  const { found, eyes, side, pupil } = locateEyes(px, w, h)
  const [l, r] = eyes
  const d = r.x - l.x
  const x = (l.x + r.x) / 2
  const y = (r.y + l.y) / 2
  const samples = side && pupil
    ? oval(pupil.x, pupil.y, 0.15 * d, 0.103 * d, (c) => light(c) > 61 && Math.max(...c) - Math.min(...c) < 38)
    : eyes.flatMap((e) => oval(e.x, e.y, d * 0.177, d * 0.14, (c) => light(c) > 85 && light(c) < 209))
  const raw: Vec3 = samples.length ? color(samples) : [143, 163, 138]
  if (side) {
    const tint: Vec3 = [71, 89, 69]
    for (let i = 0; i < 3; i += 1) raw[i] = num(raw, i) * 0.52 + num(tint, i)
  }
  // Pale irises lose saturation to window reflections. Restore chroma near the calibrated sage swatch.
  const sage = !side && raw[1] >= raw[0] && raw[1] >= raw[2] - 2 && Math.max(...raw) - Math.min(...raw) < 34
  const fur = color(oval(x, y - 0.35 * d, 0.44 * d, 0.24 * d))
  const coat = light(fur)
  const isFur = (u: number, v: number): boolean => Math.hypot(...px(u, v).map((a, i) => a - num(fur, i))) < clamp(coat * 0.65, 65, 112)
  const edge = (s: number, v: number): number => {
    let i = 0.66 * d
    for (; i < 1.65 * d && x + i * s > 0 && x + i * s < w; i += 1) {
      if (!isFur(x + i * s, v) && !isFur(x + (i + 2) * s, v)) break
    }
    return i
  }
  const width = avg([0.12, 0.26, 0.4, 0.54].map((t) => edge(-1, y + t * d) + edge(1, y + t * d)))
  const ears: [Vec2, Vec2] = ([-1, 1] as const).map((s): Vec2 => {
    for (let j = Math.max(0, y - 1.96 * d); j < y - 0.5 * d; j += 1) {
      const hits: number[] = []
      for (let i = 0.48 * d; i < width * 0.54; i += 1) if (isFur(x + s * i, j)) hits.push(i)
      if (hits.length > 0.07 * d) return [x + s * avg(hits), j]
    }
    return [x + s * d, y - 1.36 * d]
  }) as [Vec2, Vec2]
  let top = y - 0.2 * d
  while (top > y - 1.25 * d && isFur(x, top)) top -= 1
  const earHeight = (top - (ears[0][1] + ears[1][1]) / 2) / d
  const earColors = ears.flatMap(([u, v]) => oval(u + (x - u) * 0.08, v + 0.48 * d, d * 0.114, d * 0.21, (c) => light(c) > coat + 7 && light(c) < coat + 92))
  const patch: Vec3[] = []
  let sx = 0
  let sy = 0
  for (let j = Math.floor(1.52 * d); j <= 2.75 * d && y + j < h; j += 1) {
    for (let i = Math.floor(-0.55 * d); i < 0.55 * d; i += 1) {
      const c = px(x + i, y + j)
      if (light(c) > Math.max(118, coat + 66) && Math.max(...c) - Math.min(...c) < 50) {
        patch.push(c)
        sx += i
        sy += j
      }
    }
  }
  const muzzle = avg([0.72, 0.8, 0.87].map((t) => edge(1, y + t * d) + edge(-1, y + t * d))) / width
  const markings = Array.from({ length: 15 }, (_, j) => Array.from({ length: 21 }, (_, i) => {
    const u = (i - 10) * 0.1
    const v = (j - 5) * 0.1
    if (!found || Math.hypot((Math.abs(u) - 0.5) / 0.27, v / 0.24) < 1 || Math.hypot(u / 0.81, (v - 0.18) / 0.78) > 1) return fur
    return color(oval(x + d * u, y + d * v, 0.067 * d, 0.063 * d))
  }))
  const fluff = measureFluff(px, edge, x, y, d, side)
  const info: CatProfile = {
    found,
    eyes,
    markings,
    side,
    fluff,
    lengthScale: 0.78 + 1.48 * fluff,
    density: 0.74 + 0.81 * fluff,
    earTips: ears,
    eyeSpan: d,
    faceWidth: width,
    fur: hex(fur),
    cheek: hex(color(oval(x + 0.77 * d, y + 0.35 * d, 0.17 * d, 0.15 * d))),
    innerEar: earColors.length ? hex(color(earColors)) : hex(fur),
    nose: hex(color(oval(x + side * 0.17 * d, y + (side ? 0.50 : 0.435) * d, 0.084 * d, 0.05 * d))),
    iris: sage ? '#8FA38A' : hex(raw),
    measuredIris: hex(raw),
    chest: {
      coverage: patch.length / d ** 2,
      offset: patch.length ? [sx / patch.length / d, sy / patch.length / d] : [0, 2],
      color: patch.length ? hex(color(patch)) : hex(fur)
    },
    shape: side
      ? { aspect: 1.16, earHeight: 0.67, earSpread: 1.93, muzzleWidth: 1.07 }
      : { aspect: width / (y - top + 1.24 * d), earHeight, earSpread: (ears[1][0] - ears[0][0]) / d, muzzleWidth: muzzle }
  }
  if (side && pupil) {
    info.chest.coverage = 0
    info.cheek = hex(color(oval(x - side * 0.85 * d, y + 0.28 * d, 0.16 * d, 0.13 * d)))
    info.innerEar = hex(color(oval(pupil.x - side * 0.85 * d, y - 0.65 * d, 0.13 * d, 0.18 * d)))
  }
  Object.defineProperty(info, 'source', { value: { data, w, h, x, y, d, side } })
  return info
}

export function photoPixels(img: HTMLImageElement, size = 640): ImageData {
  const c = document.createElement('canvas')
  const k = c.getContext('2d')
  if (!k) throw new Error('2D canvas unavailable for portrait sampling')
  c.width = Math.min(size, img.naturalWidth, Math.ceil(1024 * img.naturalWidth / img.naturalHeight))
  c.height = Math.max(1, Math.round(c.width * img.naturalHeight / img.naturalWidth))
  k.drawImage(img, 0, 0, c.width, c.height)
  return k.getImageData(0, 0, c.width, c.height)
}

function sourceCoords(u: number, v: number, j: number, x: number, y: number, d: number, side: number): [number, number, boolean, boolean] {
  const r = Math.abs(u)
  let X = x + u * d
  let Y = y + v * d
  const ear = j < 250 && r > 0.56
  const body = j > 552
  if (side) {
    if (body) {
      X = x - side * d * (0.61 + 0.86 * r)
      Y = y + d * (1.31 + (v - 1.14) * 0.43 - 0.20 * r)
    } else if (ear) {
      X = x - side * d * (1.42 + (r - 1) * 0.65)
      Y = y + d * (v + 0.02)
    } else {
      const t = clamp(v * 2)
      X = x - side * d * (r * (1 + 0.39 * clamp((r - 0.45) * 2)) - 0.17 * t + 0.09 * clamp(-v))
      Y = y + d * (Math.max(-0.62, v * 0.96) - 0.14 * clamp(r - 0.48))
    }
  } else if (body) {
    X = x + d * (u * 0.82 - 0.11)
    Y = y + d * (1.15 + 0.96 * (v - 1.15))
  }
  if (!body && !ear) {
    const eye = (r - 0.5) / 0.254
    if (Math.abs(eye) < 1 && Math.abs(v) < 0.217 * Math.sqrt(1 - eye * eye)) {
      Y = y + d * (v < 0 ? -0.23 : 0.23) * Math.sqrt(1 - eye * eye)
    }
    if (r < 0.19 && v > 0.32 && v < 0.57) X += d * (side ? -side : u < 0 ? -1 : 1) * (0.23 - r)
  }
  return [X, Y, ear, body]
}

// Inverse-map the face, bib, shoulder and paw UVs to the portrait. Only
// mirror the visible cheek on oblique portraits. Paired-eye fits keep
// left and right markings independent, including asymmetric patches.
export function projectCoat(base: Uint8Array, cat: CatProfile): Uint8Array {
  const source = cat.source
  if (!source) return new Uint8Array(base)
  const { data, w, h, x, y, d, side } = source
  const pixels = new Uint8Array(base)
  const pigment: Vec3 = [1, 3, 5].map((i) => parseInt(cat.fur.slice(i, i + 2), 16)) as Vec3
  const tones = cat.markings.flat().map((c) => light(c as Vec3)).sort((a, b) => a - b)
  const black = clamp((66 - Math.max(tones[Math.floor(tones.length * 0.93)] ?? 0, light(pigment))) / 36)
  const read = (u: number, v: number): number => 4 * (clamp(v, 0, h - 1) * w + clamp(u, 0, w - 1))
  const contrast = side ? 1.32 : 1.07
  for (let j = 125; j < 934; j += 1) {
    for (let i = 206; i < 818; i += 1) {
      const k = 4 * (j * 1024 + i)
      const u = (i - 512) / 164
      const v = (j - 365) / 164
      const r = Math.abs(u)
      const [X, Y, ear, body] = sourceCoords(u, v, j, x, y, d, side)
      const bx = Math.floor(X)
      const by = Math.floor(Y)
      const dx = X - bx
      const dy = Y - by
      const a = read(bx, by)
      const b = read(bx + 1, by)
      const c = read(bx, by + 1)
      const e = read(bx + 1, by + 1)
      const l = num(base, k) * 0.26 + num(base, k + 1) * 0.62 + num(base, k + 2) * 0.12
      const detail = clamp((l - num(base, k - 12) * 0.5 - num(base, k + 12) * 0.5) * 0.009, -0.13, 0.13)
      const perimeter = body ? clamp((r - 0.99) * 4) : clamp((r - 0.77) * 4 + Math.max(0, -v - 0.47) * 4)
      const spill = clamp((num(data, a) + num(data, a + 1) + num(data, a + 2) - 212) / 96)
      const blend = black * Math.max(ear ? 0.95 : 0.64, perimeter, spill * (body && r < 0.5 && j < 763 ? 0 : 1))
      for (let n = 0; n < 3; n += 1) {
        const sample = (num(data, a + n) * (1 - dx) + num(data, b + n) * dx) * (1 - dy) + (num(data, c + n) * (1 - dx) + num(data, e + n) * dx) * dy
        const value = (sample * contrast + (1 - contrast) * num(pigment, n) + 4) * (1 + detail)
        pixels[k + n] = clamp(value * (1 - blend) + blend * num(base, k + n), 3, 255)
      }
      pixels[k + 3] = Math.round(255 * black)
    }
  }
  const stride = 4096
  for (let j = 408; j < 580; j += 1) {
    for (let i = 278; i < 747; i += 1) {
      if (Math.abs(i - 512) < 32) continue
      const k = j * stride + 4 * i
      for (let n = k; n < k + 3; n += 1) {
        const flank = Math.max(num(pixels, n - 4 * stride), num(pixels, n + 4 * stride))
        if (num(pixels, n) > flank + 6) pixels[n] = (num(pixels, n - 3 * stride) + num(pixels, n + 3 * stride)) >> 1
      }
    }
  }
  return pixels
}
