import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { creativeTransitionFilters } from '../creative-transitions'
import { spinTransitionFilters } from '../spin-transition'

const ffmpeg = join(process.cwd(), 'node_modules', 'ffmpeg-static', 'ffmpeg')
const width = 192
const height = 108
const fps = 24
const duration = 0.5
const frames = fps * duration
const outgoingLuma = 40
const incomingLuma = 200
const masked = ['ripple', 'shockwave', 'catclaw', 'catlaser', 'hexshatter', 'rainbowtrail', 'glitch'] as const
const faded = ['spin', 'vortex', 'datamosh', 'catpounce'] as const

function graph(effect: string): string {
  const steps = effect === 'spin'
    ? spinTransitionFilters('[a]', '[b]', 'o', 'i', '[out]', fps, duration, width, height)
    : creativeTransitionFilters(effect, '[a]', '[b]', 'o', 'i', '[out]', fps, duration, width, height)
  if (!steps) throw new Error(`no graph for ${effect}`)
  return steps.join(';')
}

/** Luma planes of the transition between two flat clips. */
function render(effect: string): Buffer[] {
  const flat = (luma: number): string => `color=c=0x${luma.toString(16).repeat(3)}:s=${width}x${height}:r=${fps}:d=${duration},format=yuv420p`
  const result = spawnSync(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-filter_complex',
    `${flat(outgoingLuma)}[a];${flat(incomingLuma)}[b];${graph(effect)};[out]format=gray`,
    '-frames:v', String(frames), '-f', 'rawvideo', 'pipe:1'
  ], { maxBuffer: 64 * 1024 * 1024, env: { ...process.env, otc_CPU_ONLY: '1' } })
  if (result.status !== 0) throw new Error(result.stderr.toString())
  const plane = width * height
  return Array.from({ length: result.stdout.length / plane }, (_, index) => result.stdout.subarray(index * plane, (index + 1) * plane))
}

describe('creative transition export graphs', () => {
  it('evaluate no per-pixel full-resolution xfade expression', () => {
    for (const effect of [...masked, ...faded]) expect(graph(effect), effect).not.toContain('xfade=transition=custom')
  })

  it('switch glitch bands on exact frames', () => {
    if (!existsSync(ffmpeg)) throw new Error(`missing test ffmpeg: ${ffmpeg}`)
    const output = render('glitch')
    expect(output).toHaveLength(frames)
    output.forEach((frame, index) => {
      const p = index / frames
      const step = Math.floor(p * 12 + 1e-6)
      for (let band = 0; band < 16; band += 1) {
        const incoming = p > Math.abs(Math.sin(band * 19.7 + step * 7.3)) * 0.85 + 0.05
        // The middle row of the band, so the chroma shift of the envelope cannot reach it.
        const row = Math.floor((band + 0.5) * height / 16)
        const luma = frame[row * width + width / 2] ?? 0
        expect(Math.abs(luma - (incoming ? incomingLuma : outgoingLuma)), `frame ${index} band ${band}`).toBeLessThanOrEqual(2)
      }
    })
  }, 30_000)

  it('reveal hexagon cells where the shatter expression puts them', () => {
    const output = render('hexshatter')
    let wrong = 0
    output.forEach((frame, index) => {
      const p = Math.min(1, index / fps / duration)
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const column = Math.floor(x / width * 12)
          const row = Math.floor(y / height * 7 + 0.5 * (column % 2))
          const threshold = (column / 12 * 0.45 + Math.abs(Math.sin(column * 12.9898 + row * 78.233)) * 0.55) * 0.92
          const expected = p > threshold ? incomingLuma : outgoingLuma
          if (Math.abs((frame[y * width + x] ?? 0) - expected) > 2) wrong += 1
        }
      }
    })
    // Only pixels on cell edges may land in the neighbour cell of the scaled-up mask grid.
    expect(wrong / (frames * width * height)).toBeLessThan(0.02)
  }, 30_000)

  it('keep every frame and move from the outgoing to the incoming clip', () => {
    for (const effect of [...masked, ...faded]) {
      const output = render(effect)
      expect(output, effect).toHaveLength(frames)
      const mean = (frame: Buffer | undefined): number => (frame ?? Buffer.alloc(1)).reduce((sum, value) => sum + value, 0) / (frame?.length ?? 1)
      expect(mean(output.at(-1)) - mean(output[0]), effect).toBeGreaterThan(40)
    }
  }, 120_000)
})
