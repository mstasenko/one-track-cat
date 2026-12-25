import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { creativeTransitionFilters } from './creative-transitions'

const ffmpeg = join(process.cwd(), 'node_modules/ffmpeg-static/ffmpeg')
const size = 128 * 72
const source = 'testsrc2=s=128x72:r=30:d=1'

function luma(filter: string, fps = 30, frame = 0): Buffer {
  return execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', source.replace('r=30', `r=${fps}`),
    '-f', 'lavfi', '-i', `color=c=blue:s=128x72:r=${fps}:d=1`, '-filter_complex', filter,
    '-map', '[out]', '-f', 'rawvideo', 'pipe:1'], { maxBuffer: 64 * 1024 ** 2 }).subarray(frame * size, (frame + 1) * size)
}

function meanDifference(a: Buffer, b: Buffer): number {
  return a.reduce((sum, value, index) => sum + Math.abs(value - (b[index] ?? 0)), 0) / size
}

function transitionLuma(effect: string, fps: number, frame: number): Buffer {
  const steps = creativeTransitionFilters(effect, '[a]', '[b]', 'out', 'in', '[mixed]', fps, 0.8, 128, 72) ?? []
  return luma(['[0:v]format=yuv420p[a]', '[1:v]format=yuv420p[b]', ...steps, '[mixed]format=gray[out]'].join(';'), fps, frame)
}

describe('exported transitions', () => {
  it.each(['cyberglitch', 'catpounce'] as const)('%s starts on the unchanged outgoing frame', (effect) => {
    const transition = transitionLuma(effect, 30, 0)
    expect(transition).toHaveLength(size)
    expect(meanDifference(transition, luma('[0:v]format=yuv420p,format=gray[out]'))).toBeLessThan(0.5)
  })

  it('shakes the cat pounce at the same pace at 30 and 60 fps', () => {
    // testsrc2 moves, so compare against the same source time at each rate.
    const at30 = meanDifference(transitionLuma('catpounce', 30, 3), luma('[0:v]format=yuv420p,format=gray[out]', 30, 3))
    const at60 = meanDifference(transitionLuma('catpounce', 60, 6), luma('[0:v]format=yuv420p,format=gray[out]', 60, 6))
    expect(Math.abs(at30 - at60)).toBeLessThan(1)
  })
})
