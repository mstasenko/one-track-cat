import type { Readable } from 'node:stream'
import { AVATAR_FLASH_DIFF, type AvatarMotionFrame } from '../avatar-types'

export const AVATAR_MOTION_WIDTH = 96
export const AVATAR_MOTION_HEIGHT = 54
/** Decode clock of the motion branch: the two frames of a compared pair are always 40 ms apart. */
export const AVATAR_MOTION_DECODE_FPS = 25
export const AVATAR_MAX_MOTION_FRAMES = 15_000
const N = AVATAR_MOTION_WIDTH * AVATAR_MOTION_HEIGHT
const clamp = (x: number, k = 1): number => Math.max(-k, Math.min(k, x))
const num = (a: ArrayLike<number>, i: number): number => a[i] ?? 0

function coarseShift(a: Uint8Array, b: Uint8Array): { best: number; X: number; Y: number } {
  let A = 0
  let aa = 0
  let n = 0
  for (let j = 7; j < 47; j += 3) {
    const row = j * AVATAR_MOTION_WIDTH
    for (let i = row + 11; i < row + 85; i += 3) {
      const p = num(a, i)
      A += p
      aa += p * p
      n += 1
    }
  }
  const naaMinusAA = n * aa - A * A
  let best = -2
  let X = 0
  let Y = 0
  for (let y = -6; y <= 6; y += 1) {
    const yOffset = AVATAR_MOTION_WIDTH * y
    for (let x = -10; x <= 10; x += 1) {
      const shift = x + yOffset
      let ab = 0
      let bb = 0
      let B = 0
      for (let j = 7; j < 47; j += 3) {
        const row = j * AVATAR_MOTION_WIDTH
        for (let i = row + 11; i < row + 85; i += 3) {
          const p = num(a, i)
          const q = num(b, i + shift)
          B += q
          bb += q * q
          ab += p * q
        }
      }
      const score = (n * ab - A * B) / Math.sqrt(1 + naaMinusAA * (n * bb - B * B)) - 0.0005 * (x * x + y * y)
      if (score > best) {
        best = score
        X = x
        Y = y
      }
    }
  }
  return { best, X, Y }
}

// A motion vector has the camera sign (opposite image travel).
export function flow(a: Uint8Array, b: Uint8Array): Omit<AvatarMotionFrame, 'action'> {
  const { best, X, Y } = coarseShift(a, b)
  let diff = 0
  let xx = 0
  let yy = 0
  let xy = 0
  let xt = 0
  let yt = 0
  let fx = 0
  let fy = 0
  let weight = 0
  for (let i = 0; i < N; i += 1) diff += Math.abs(num(b, i) - num(a, i))
  diff /= N
  for (let cy = 7; cy < 47; cy += 8) {
    for (let cx = 11; cx < 83; cx += 8) {
      let u = 0
      let v = 0
      let w = 0
      let h = 0
      let k = 0
      let d = 0
      for (let j = cy; j < cy + 8; j += 1) {
        for (let i = j * AVATAR_MOTION_WIDTH + cx; i < j * AVATAR_MOTION_WIDTH + cx + 8; i += 1) {
          const l = i + X + Y * AVATAR_MOTION_WIDTH
          const dt = num(b, l) - num(a, i)
          const gx = (num(b, l + 1) - num(b, l - 1) + num(a, i + 1) - num(a, i - 1)) * 0.25
          const gy = (num(b, l + AVATAR_MOTION_WIDTH) - num(b, l - AVATAR_MOTION_WIDTH) + num(a, i + AVATAR_MOTION_WIDTH) - num(a, i - AVATAR_MOTION_WIDTH)) * 0.25
          u += gx * gx
          v += gy * gy
          w += gx * gy
          h += gx * dt
          k += gy * dt
          d += Math.abs(dt)
        }
      }
      xx += u
      yy += v
      xy += w
      xt += h
      yt += k
      const det = (u + 160) * (v + 160) - w * w
      const energy = Math.max(0, d - 32)
      fx += clamp((v * h - w * k) / det, 2) * energy
      fy += clamp((u * k - w * h) / det, 2) * energy
      weight += energy
    }
  }
  const cut = best < 0.38 || (diff > 25 && best < 0.8)
  const denom = (xx + 160) * (yy + 160) - xy * xy
  const dx = cut ? 0 : -X + clamp((yy * xt - xy * yt) / denom, 0.65)
  const dy = cut ? 0 : -Y + clamp((xx * yt - xy * xt) / denom, 0.65)
  const localX = cut ? 0 : fx / (weight + 150)
  const localY = cut ? 0 : fy / (weight + 150)
  // Undo the displacement penalty so confidence reflects the correlation match.
  const confidence = clamp(best + 0.0005 * (X * X + Y * Y))
  return { dx, dy, localX, localY, diff, cut, confidence }
}

export type MotionRawFrame = Omit<AvatarMotionFrame, 'action'>

export interface MotionRawChunk {
  rawFrames: MotionRawFrame[]
  firstGray: Buffer | null
  lastGray: Buffer | null
}

/** Collects raw optical-flow samples while retaining only the two 5 KB edge frames for parallel chunk merging. */
export async function collectMotionRawFrames(
  stream: Readable,
  maxFrames = 18_000
): Promise<MotionRawChunk> {
  const rawFrames: MotionRawFrame[] = []
  let previous = Buffer.alloc(N)
  let current = Buffer.alloc(N)
  let still: MotionRawFrame | undefined
  let firstGray: Buffer | null = null
  let lastGray: Buffer | null = null
  let pos = 0
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    for (let offset = 0; offset < chunk.length;) {
      const n = Math.min(N - pos, chunk.length - offset)
      chunk.copy(current, pos, offset, offset + n)
      offset += n
      pos += n
      if (pos === N) {
        if (rawFrames.length < maxFrames) {
          if (rawFrames.length === 0) firstGray = Buffer.from(current)
          if (rawFrames.length && !previous.equals(current)) {
            still = undefined
            rawFrames.push(flow(previous, current))
          } else {
            // flow() depends only on the two frames' bytes, so a run of identical decoded frames (a still scene)
            // repeats the first one's result, its cut flag included.
            still ??= flow(current, current)
            rawFrames.push({ ...still })
          }
          if (rawFrames.length === maxFrames) lastGray = Buffer.from(current)
        }
        const swap = previous
        previous = current
        current = swap
        pos = 0
      }
    }
  }
  if (rawFrames.length > 0 && !lastGray) lastGray = Buffer.from(previous)
  return { rawFrames, firstGray, lastGray }
}

/** Applies global 92.5th-percentile non-cut action normalization across a complete sequence of raw flow frames. */
export function finalizeMotionFrames(
  rawFrames: readonly MotionRawFrame[],
  fps: number
): { fps: number; width: number; frames: AvatarMotionFrame[] } {
  // Exclude cuts from action normalization so hard cuts never cause false paw clicks.
  const magnitudes = rawFrames.map((f) => (f.cut ? 0 : f.diff + 3 * Math.hypot(f.dx, f.dy)))
  const nonCut = magnitudes.filter((_, i) => !rawFrames[i]?.cut).sort((a, b) => a - b)
  const scale = Math.max(0.6, nonCut[Math.floor(nonCut.length * 0.925)] ?? 0.6)
  const frames: AvatarMotionFrame[] = rawFrames.map((frame, i) => ({
    ...frame,
    action: frame.cut ? 0 : Math.min(1, num(magnitudes, i) / scale)
  }))
  return { fps, width: AVATAR_MOTION_WIDTH, frames }
}

/**
 * Recomputes the seam frame between two consecutive decoded chunks before global action normalization. With a stride the
 * seam is the gap before the second chunk's first pair, so the merged flows equal those of one stream.
 */
export function mergeMotionChunks(
  first: MotionRawChunk,
  second: MotionRawChunk,
  fps: number,
  stride = 1
): { fps: number; width: number; frames: AvatarMotionFrame[] } {
  if (first.rawFrames.length === 0) return finalizeMotionFrames(pairMotionFrames(second.rawFrames, stride), fps)
  if (second.rawFrames.length === 0) return finalizeMotionFrames(pairMotionFrames(first.rawFrames, stride), fps)
  const firstOfSecond = second.rawFrames[0]
  const seam = first.lastGray && second.firstGray
    ? flow(first.lastGray, second.firstGray)
    : firstOfSecond
  const merged = seam
    ? [...first.rawFrames, seam, ...second.rawFrames.slice(1)]
    : [...first.rawFrames, ...second.rawFrames]
  return finalizeMotionFrames(pairMotionFrames(merged, stride), fps)
}

export interface MotionPlan {
  /** Motion frames per second. */
  fps: number
  /** Decoded frames per motion frame. Above 1 the decoder keeps the first two of every `stride` frames. */
  stride: number
}

/**
 * Flow searches 10.65 px on a 96 px frame, so it follows pans up to 2.77 screen widths per second only between frames
 * 40 ms apart. Long spans therefore keep fewer 40 ms pairs (at most 10 per second above two minutes, at most
 * AVATAR_MAX_MOTION_FRAMES in all) instead of comparing frames further apart.
 */
export function motionPlan(span: number): MotionPlan {
  const maxFps = span > 120 ? 10 : AVATAR_MOTION_DECODE_FPS
  const stride = Math.max(
    Math.ceil(AVATAR_MOTION_DECODE_FPS / maxFps),
    Math.ceil((AVATAR_MOTION_DECODE_FPS * span) / AVATAR_MAX_MOTION_FRAMES)
  )
  return { fps: AVATAR_MOTION_DECODE_FPS / stride, stride }
}

/** Raw flows that `motionFrames` motion frames take: with a stride every pair also has the gap before it. */
export function motionRawFrameCount(motionFrames: number, stride: number): number {
  return stride > 1 ? 2 * motionFrames : motionFrames
}

/**
 * With a stride, raw flows alternate between the gap before a pair and the 40 ms pair itself (raw[0] compares the first
 * frame with itself). Each pair gives one motion frame: its flow, scaled to the travel of one motion frame so that speed
 * stays in screen widths per second, or the gap when a cut fell between two pairs. A flash edge in the gap keeps the
 * pair's motion but carries the gap's brightness change. The gap can tell a cut or a flash from motion only while the
 * motion of the pairs around it, carried over the gap, stays inside the 10 by 6 px search window; otherwise a fast pan
 * would read as one.
 */
export function pairMotionFrames(raw: readonly MotionRawFrame[], stride: number): readonly MotionRawFrame[] {
  if (stride <= 1) return raw
  const followable = (f: MotionRawFrame | undefined): boolean =>
    !f || (Math.abs(f.dx) * (stride - 1) <= 10 && Math.abs(f.dy) * (stride - 1) <= 6)
  const frames: MotionRawFrame[] = []
  for (let i = 1; i < raw.length; i += 2) {
    const pair = raw[i]
    const gap = raw[i - 1]
    if (!pair || !gap) break
    const followed = i > 1 && followable(raw[i - 2]) && followable(pair)
    if (followed && gap.cut) {
      frames.push(gap)
      continue
    }
    frames.push({
      ...pair, dx: pair.dx * stride, dy: pair.dy * stride, localX: pair.localX * stride, localY: pair.localY * stride,
      diff: followed && gap.diff >= AVATAR_FLASH_DIFF ? gap.diff : pair.diff
    })
  }
  return frames
}

