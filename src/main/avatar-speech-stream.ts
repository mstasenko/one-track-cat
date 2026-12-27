import type { Readable } from 'node:stream'
import type { AvatarSpeechRawFrame } from '../avatar-types'

const FFT_SIZE = 512
const HALF_FFT = FFT_SIZE >> 1
const HOP = 160 // 10 ms at 16 kHz
const MAX_LAG = Math.floor(16000 / 73) // 219 samples
const MIN_LAG = Math.floor(16000 / 475) // 33 samples
const PITCH_SPAN = Math.round(16000 * 0.03) // 480 samples
const HALF_PITCH = PITCH_SPAN >> 1
const LOOKAHEAD = Math.max(HALF_FFT, HALF_PITCH + MAX_LAG) + 2

const hann = new Float64Array(FFT_SIZE)
const bitReverse = new Uint16Array(FFT_SIZE)
const twiddleCos = new Float64Array(FFT_SIZE)
const twiddleSin = new Float64Array(FFT_SIZE)
for (let i = 0, j = 0; i < FFT_SIZE; i += 1) {
  hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FFT_SIZE)
  bitReverse[i] = j
  let b = FFT_SIZE >> 1
  for (; j & b; b >>= 1) j ^= b
  j |= b
}
for (let w = 2; w <= FFT_SIZE; w *= 2) {
  const half = w >> 1
  for (let k = 0; k < half; k += 1) {
    twiddleCos[half + k] = Math.cos((2 * Math.PI * k) / w)
    twiddleSin[half + k] = -Math.sin((2 * Math.PI * k) / w)
  }
}

function computeSpectrum(
  ring: Float32Array, center: number, rate: number, re: Float64Array, im: Float64Array
): [number, number, number, number, number, number] {
  im.fill(0)
  const start = center - HALF_FFT
  for (let i = 0; i < FFT_SIZE; i += 1) {
    re[bitReverse[i] ?? 0] = (ring[start + i] ?? 0) * (hann[i] ?? 0)
  }
  for (let w = 2; w <= FFT_SIZE; w *= 2) {
    const half = w >> 1
    for (let k = 0; k < half; k += 1) {
      const a = twiddleCos[half + k] ?? 0
      const b = twiddleSin[half + k] ?? 0
      for (let i = k; i < FFT_SIZE; i += w) {
        const j = i + half
        const r = a * (re[j] ?? 0) - b * (im[j] ?? 0)
        const s = b * (re[j] ?? 0) + a * (im[j] ?? 0)
        re[j] = (re[i] ?? 0) - r
        im[j] = (im[i] ?? 0) - s
        re[i] = (re[i] ?? 0) + r
        im[i] = (im[i] ?? 0) + s
      }
    }
  }
  const bands: [number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0]
  for (let i = 2; i < HALF_FFT; i += 1) {
    const hz = (i * rate) / FFT_SIZE
    const bucket = hz < 335 ? 0 : hz < 580 ? 1 : hz < 1040 ? 2 : hz < 1600 ? 3 : hz < 3100 ? 4 : 5
    const rv = re[i] ?? 0
    const iv = im[i] ?? 0
    bands[bucket] += rv * rv + iv * iv
  }
  return [
    Math.sqrt(bands[0]), Math.sqrt(bands[1]), Math.sqrt(bands[2]),
    Math.sqrt(bands[3]), Math.sqrt(bands[4]), Math.sqrt(bands[5])
  ]
}

function computePitch(ring: Float32Array, center: number, rate: number): number {
  const start = center - HALF_PITCH
  let xx = 0
  for (let i = start; i < start + PITCH_SPAN; i += 4) {
    const x = ring[i] ?? 0
    xx += x * x
  }
  const scoreLag = (k: number): number => {
    let xy = 0
    let yy = 0
    for (let i = start; i < start + PITCH_SPAN; i += 4) {
      const x = ring[i] ?? 0
      const y = ring[i + k] ?? 0
      xy += x * y
      yy += y * y
    }
    return xy / Math.sqrt(xx * yy + 1e-10)
  }
  // Coarse stride-2 search then fine ±2 refinement (~4x faster with equivalent F0 accuracy).
  let coarsePeak = 0
  let coarseLag = 0
  for (let k = MIN_LAG; k <= MAX_LAG; k += 2) {
    const weighted = scoreLag(k) - 0.00115 * k
    if (weighted > coarsePeak) {
      coarsePeak = weighted
      coarseLag = k
    }
  }
  if (coarsePeak <= 0.24 || coarseLag === 0) return 0
  let best = 0
  let lag = 0
  const lo = Math.max(MIN_LAG, coarseLag - 2)
  const hi = Math.min(MAX_LAG, coarseLag + 2)
  for (let k = lo; k <= hi; k += 1) {
    const weighted = scoreLag(k) - 0.00115 * k
    if (weighted > best) {
      best = weighted
      lag = k
    }
  }
  return best > 0.29 && lag > 0 ? rate / lag : 0
}

function extractFrame(
  ring: Float32Array, center: number, index: number, rate: number, re: Float64Array, im: Float64Array
): AvatarSpeechRawFrame {
  const bands = computeSpectrum(ring, center, rate, re, im)
  const energy = Math.hypot(bands[0], bands[1], bands[2], bands[3], bands[4], bands[5])
  const norm = bands[0] + bands[1] + bands[2] + bands[3] + bands[4] + bands[5] + 0.0001
  const f0 = energy > 0.012 ? computePitch(ring, center, rate) : 0
  return {
    time: index / 100,
    energy,
    f0,
    bands: [bands[0] / norm, bands[1] / norm, bands[2] / norm, bands[3] / norm, bands[4] / norm, bands[5] / norm]
  }
}

/** Longest avatar audio span: speech frames, AI curves, motion and audio all end here. */
export const AVATAR_MAX_AUDIO_SECONDS = 7200

/** Stream 16 kHz mono f32le PCM into compact 100 Hz speech frames with O(1) RAM. */
export async function analyzeSpeechStream(
  stream: Readable,
  rate = 16000,
  maxFrames = AVATAR_MAX_AUDIO_SECONDS * 100 + 1,
  onChunk?: (chunk: Buffer) => void | Promise<void>
): Promise<AvatarSpeechRawFrame[]> {
  const frames: AvatarSpeechRawFrame[] = []
  const re = new Float64Array(FFT_SIZE)
  const im = new Float64Array(FFT_SIZE)
  let ring = new Float32Array(8192)
  // Leading zeros match negative sample indices at t = 0.
  let writePos = HALF_FFT
  let nextCenter = HALF_FFT
  let leftover = Buffer.alloc(0)

  const appendSamples = (floats: Float32Array): void => {
    if (writePos + floats.length > ring.length) {
      const keepStart = Math.max(0, nextCenter - HALF_FFT)
      const kept = writePos - keepStart
      const needed = kept + floats.length
      if (needed > ring.length) {
        const grown = new Float32Array(Math.max(ring.length * 2, needed))
        grown.set(ring.subarray(keepStart, writePos))
        ring = grown
      } else {
        ring.copyWithin(0, keepStart, writePos)
      }
      writePos = kept
      nextCenter -= keepStart
    }
    ring.set(floats, writePos)
    writePos += floats.length
  }

  for await (const chunk of stream as AsyncIterable<Buffer>) {
    if (onChunk) await onChunk(chunk)
    // Once the frame cap is reached, drain remaining PCM without growing the ring.
    if (frames.length >= maxFrames) {
      leftover = Buffer.alloc(0)
      continue
    }
    const merged = leftover.length > 0 ? Buffer.concat([leftover, chunk]) : chunk
    const usable = merged.length - (merged.length % 4)
    leftover = usable < merged.length ? Buffer.from(merged.subarray(usable)) : Buffer.alloc(0)
    if (usable === 0) continue
    const floats = new Float32Array(usable / 4)
    new Uint8Array(floats.buffer).set(merged.subarray(0, usable))
    appendSamples(floats)
    while (nextCenter + LOOKAHEAD <= writePos && frames.length < maxFrames) {
      frames.push(extractFrame(ring, nextCenter, frames.length, rate, re, im))
      nextCenter += HOP
    }
  }
  // Flush remaining tail frames with zero padding.
  const totalPcmSamples = writePos - HALF_FFT
  if (totalPcmSamples > 0) {
    appendSamples(new Float32Array(LOOKAHEAD))
    const finalLimit = writePos - LOOKAHEAD
    while (nextCenter < finalLimit && frames.length < maxFrames) {
      frames.push(extractFrame(ring, nextCenter, frames.length, rate, re, im))
      nextCenter += HOP
    }
  }
  return frames
}
