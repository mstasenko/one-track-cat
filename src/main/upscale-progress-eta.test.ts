import { describe, expect, it } from 'vitest'
import { buildWorkerProgressSegments, UpscaleProgressTracker } from './upscale-progress'

describe('UpscaleProgressTracker high-water time anchor (M5)', () => {
  it('preserves elapsed Flash time across lagging encoder updates and duplicates', () => {
    let nowMs = 0
    const tracker = new UpscaleProgressTracker(
      buildWorkerProgressSegments(100, [[0, 100]], []),
      () => nowMs
    )
    tracker.update(0)
    nowMs = 10_000
    tracker.update(10)
    // Lagging encoder reports frame 8 at 19s; time anchor must NOT advance.
    nowMs = 19_000
    tracker.update(8)
    // Duplicate frame 10 at 19.5s; time anchor must NOT advance.
    nowMs = 19_500
    tracker.update(10)
    // Frame 11 arrives at 20s -> total elapsed for 11 frames is 20s (not 11s!).
    nowMs = 20_000
    const result = tracker.update(11)
    expect(result.etaSeconds).toBeCloseTo((20 / 11) * 89, 5)
  })
})
