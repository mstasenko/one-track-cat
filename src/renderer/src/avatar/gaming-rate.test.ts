import { describe, expect, it } from 'vitest'
import { controller, demoTrack, screenReactions, type MotionTrackInput } from './gaming'

// The same motion as a long span measures it: one 40 ms pair per `stride` frames, travel scaled to one motion frame.
function strided(track: ReturnType<typeof demoTrack>, stride: number): MotionTrackInput {
  const frames = track.frames.filter((_, i) => i % stride === 0).map((frame) => ({
    ...frame, dx: frame.dx * stride, dy: frame.dy * stride, localX: frame.localX * stride, localY: frame.localY * stride
  }))
  return { fps: track.fps / stride, width: track.width, frames }
}

describe('gaming controller over motion frame rates', () => {
  it('moves the paw alike at 25 and at 8.3 motion frames per second', () => {
    const base = demoTrack(0.75)
    const full = controller(base)
    const sparse = controller(strided(base, 3))
    const error = { mouse: 0, action: 0, focus: 0 }
    const times = Array.from({ length: 225 }, (_, i) => 0.5 + i * 0.04)
    for (const t of times) {
      const a = full(t)
      const b = sparse(t)
      error.mouse += Math.abs(a.mouseX - b.mouseX) / 85 / times.length
      error.action += Math.abs(a.action - b.action) / times.length
      error.focus += Math.abs(a.focus - b.focus) / times.length
    }
    // Mean errors as fractions of the full range. The sparse track holds each frame for 120 ms, so a small lag
    // remains (0.04 each); per-frame constants gave 0.40, 0.23 and 0.26. Key taps follow the phase and drift apart.
    expect(error.mouse).toBeLessThan(0.06)
    expect(error.action).toBeLessThan(0.06)
    expect(error.focus).toBeLessThan(0.06)
  })

  it('reads local screen motion per 40 ms at any motion frame rate', () => {
    // A still screen, one second of slow local motion on the right (0.3 px per 40 ms, too slow for a radar glance),
    // then still again.
    const moving = (i: number): boolean => i >= 50 && i < 75
    const frames = Array.from({ length: 100 }, (_, i) => ({
      dx: 0, dy: 0, localX: moving(i) ? 0.3 : 0, localY: 0, diff: 20, action: moving(i) ? 0.7 : 0.1, confidence: 0.95, cut: false
    }))
    const full = screenReactions({ fps: 25, width: 96, frames })
    const sparse = screenReactions(strided({ fps: 25, width: 96, frames }, 3))
    expect(full.map((cue) => cue.kind)).toEqual(['question'])
    expect(sparse.map((cue) => [cue.kind, Math.round(cue.time)])).toEqual(full.map((cue) => [cue.kind, Math.round(cue.time)]))
  })
})
