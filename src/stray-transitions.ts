export const strayEffects = ['straydigitize', 'straydefluxor', 'strayneon', 'straysentinel'] as const
export type StrayTransitionEffect = typeof strayEffects[number]
export function isStrayTransition(effect: string): effect is StrayTransitionEffect {
  return strayEffects.some(id => id === effect)
}

export interface StrayPixelSample {
  mix: number
  r: number
  g: number
  b: number
  a: number
}

export function strayGrid(aspect: number): [number, number] {
  return Number.isFinite(aspect) && aspect > 0 && aspect < 1 ? [90, 160] : [160, 90]
}

const { abs, floor, min, max, sin, cos, hypot } = Math
const byte = (z: number): number => floor(min(255, max(0, z)) + 0.50000001)
const mod = (x: number, n: number): number => x - n * floor(x / n)

interface Light {
  m: number
  tint: number
  alpha: number
}

// Two interlocked 14 × 8 lattices. Select one entire hexagon for recall.
function digitize(x: number, y: number, p: number, w: number, h: number): Light {
  const dx = mod(x + 7, 14) - 7
  const dy = mod(y + 4, 8) - 4
  const ex = mod(x, 14) - 7
  const ey = mod(y, 8) - 4
  const k = max(14 * abs(dy), 12 * abs(dx) + 7 * abs(dy))
  const l = max(14 * abs(ey), 12 * abs(ex) + 7 * abs(ey))
  const cx = x - (k <= l ? dx : ex)
  const cy = y - (k <= l ? dy : ey)
  const index = mod(cx * 3 + cy * 5 + cx * cy + 1235, 11)
  const s = (w + 0.3125 * h + 32) * p - 16
  const d = s - x - 0.3125 * y
  const m = 128 + 94 * (s - cx - 0.3125 * cy + (index - 5) * 0.75)
  const beam = 4 + y * 0.145
  const f = max(0, 1 - abs(d) / beam)
  const rim = min(k, l) >= 43
  const j = floor(y + 43 * p)
  const mote = mod(floor(x) * 27 + j * 43 + floor(x) * j, 97) < 3
  const core = 255 - 94 * abs(d)
  const chip = f * (rim ? 251 : 62 + 11 * index)
  const dust = mote ? 255 - abs(d + 3) * 9 : 0
  const alpha = abs(d) > 32 ? 0 : max(core, max(chip, dust))
  const tint = abs(d) < 1.2 || mote ? 0xd5ffff : rim ? 0x18faff : 0x008aff
  return { m, tint, alpha }
}

// A moving pair of differently colored rims produces the chromatic pulse.
function defluxor(x: number, y: number, p: number, w: number, h: number): Light {
  const r = hypot(x - w / 2, y - h / 16)
  const reach = hypot(w / 2, h * 15 / 16)
  const s = (reach + 24) * (p + 0.375 * p * (1 - p)) - 12
  const d = s - r
  const m = 128 + 78 * d
  const pulse = max(0, 1 - abs(p - 0.375) * 5)
  const seed = mod(floor(x) * 19 + floor(y) * 47 + floor(x) * floor(y) + floor(p * 36) * 31, 89)
  const spark = seed < 6 && abs(d + 2) < 4 + mod(seed * 7, 13)
  const arc = abs(d + mod(floor(x / 2) * 3 + floor(y / 2) + floor(p * 27), 5) - 2)
  const plasma = max(236 - 82 * arc, 197 - 20 * abs(d))
  const fringe = pulse * (218 - 98 * abs(d + 5))
  const alpha = abs(d) > 19 ? 0 : spark ? 255 : max(plasma, fringe)
  const tint = spark || arc < 0.75 ? 0xffdeff : d < -3 ? 0x764dff : d < 1.5 ? 0xff23cf : 0x9d26ff
  return { m, tint, alpha }
}

// Alternate up and down, like two rows of hanging light boxes. Draw 日 and 中 by strokes.
function neon(x: number, y: number, p: number, w: number, h: number): Light {
  const lane = w > h ? 20 : 18
  const i = floor(x / lane)
  const a = abs(mod(x, lane) - lane / 2)
  const j = mod(i * 3 + 1, 7)
  const z = mod(i, 2) < 1 ? y : h - y
  const d = (h + 72) * p - 12 - j * 8 - z
  const m = 128 + 76 * d
  const b = abs(d)
  const bar = abs(b - 8)
  const box = a < 5 && bar < 5 && (a > 3 || bar > 3)
  const glyph = box || (d < 0 ? a < 5 && bar < 1 : a < 1 && bar < 7)
  const frame = a > lane / 2 - 2 || b > 15
  const hum = mod(floor(y) + floor(p * 50), 4) < 1 ? 0.74 : 1
  const flicker = mod(floor(p * 32) + i * 7, 13) < 2 ? 0.56 : 1
  const sign = b < 17 ? (glyph ? 255 : frame ? 218 : 88) * flicker * hum : 0
  const seed = mod(floor(x) * floor(x) * 3 + floor(x) * 11, 101)
  const trail = mod(y + 512 + seed * 8 - p * (216 + seed), 41)
  const rain = seed < 36 && trail < 11 ? 138 - 11 * trail : 0
  const alpha = max(sign, rain)
  const band = mod(i, 3)
  const ink = band < 1 ? 0xffae32 : band < 2 ? 0x00f6ea : 0xff3873
  const tint = b < 17 && glyph ? 0xfff4d8 : ink
  return { m, tint, alpha }
}

// Signed perpendicular distance to a rotating ray. Its width grows with range.
function sentinel(x: number, y: number, p: number, w: number, h: number): Light {
  const xx = x + 6
  const yy = y + 6
  const theta = 1.8107963267948965 * p - 0.12
  const d = xx * sin(theta) - yy * cos(theta)
  const r = hypot(xx, yy)
  const m = 128 + 152 * d
  const width = 2 + r * 0.235
  const beam = d > 0 ? 116 * (1 - d / width) : 0
  const line = 255 - abs(d) * 107
  const stripe = abs(d - width) < 0.73 ? 90 : 0
  const tick = mod(r, 12) < 1.25 && abs(d - 2) < 4
  const lock = abs(r - 0.63 * hypot(w, h)) < 1.3 && abs(d) < 8
  const alpha = tick || lock ? 244 : max(line, max(beam, stripe))
  const tint = tick || lock ? 0xfff1b4 : d < 1.75 ? 0xff711c : 0x22edff
  return { m, tint, alpha }
}

const lights = { straydigitize: digitize, straydefluxor: defluxor, strayneon: neon, straysentinel: sentinel }

export function strayProgress(progress: number): number {
  return Number.isFinite(progress) ? floor(min(1, max(0, progress)) * 4096 + 0.50000001) / 4096 : 0
}

export function straySampler(effect: StrayTransitionEffect, progress: number, aspect: number) {
  const [w, h] = strayGrid(aspect)
  const p = strayProgress(progress)
  const e = min(1, max(0, (min(p, 1 - p) - 1 / 32) * 8))
  const light = lights[effect]
  return (x: number, y: number): StrayPixelSample => {
    if (!e) return { mix: Number(p > 0.5), r: 0, g: 0, b: 0, a: 0 }
    const { m, tint, alpha } = light(x + 0.5, y + 0.5, p, w, h)
    return { mix: byte(m) / 255, r: tint >> 16, g: (tint >> 8) & 255, b: tint & 255, a: byte(alpha * e * e) / 255 }
  }
}

export function evaluateStrayPixel(
  effect: StrayTransitionEffect, u: number, v: number, progress: number, aspectRatio = 16 / 9
): StrayPixelSample {
  const [w, h] = strayGrid(aspectRatio)
  const index = (s: number, n: number): number => max(0, min(n - 1, floor(s * n)))
  return straySampler(effect, progress, aspectRatio)(index(u, w), index(v, h))
}

// Match the two 8-bit source-over stages (masked B over A, then ink).
export function strayChannel(from: number, to: number, m: number, ink: number, a: number): number {
  const base = Math.round(from * (1 - m) + to * m)
  return Math.round(base * (1 - a) + ink * a)
}
