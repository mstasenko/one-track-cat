import { describe, expect, it } from 'vitest'
import {
  buildSpanProgressSegments,
  buildWorkerProgressSegments,
  STAGE_WEIGHT,
  UpscaleProgressTracker
} from './upscale-progress'

describe('upscale cost-weighted progress and adaptive ETA', () => {
  it('decomposes VAAPI, passthrough, RIFE, and Flash segments with Flash winning overlaps', () => {
    const spans = [
      { kind: 'vaapi' as const, startFrame: 0, endFrame: 600 },
      { kind: 'vaapi' as const, startFrame: 600, endFrame: 1200 },
      {
        kind: 'ai' as const, startFrame: 1200, endFrame: 2400,
        spatialFrameRanges: [[300, 900]] as [number, number][],
        interpolationFrameRanges: [[0, 600]] as [number, number][]
      },
      { kind: 'vaapi' as const, startFrame: 2400, endFrame: 3000 }
    ]
    expect(buildSpanProgressSegments(spans)).toEqual([
      { startFrame: 0, endFrame: 1200, kind: 'vaapi' },
      { startFrame: 1200, endFrame: 1500, kind: 'rife' },
      { startFrame: 1500, endFrame: 2100, kind: 'flash' },
      { startFrame: 2100, endFrame: 2400, kind: 'passthrough' },
      { startFrame: 2400, endFrame: 3000, kind: 'vaapi' }
    ])
    expect(buildWorkerProgressSegments(100, [[20, 40]], [[10, 60]])).toEqual([
      { startFrame: 0, endFrame: 10, kind: 'passthrough' },
      { startFrame: 10, endFrame: 20, kind: 'rife' },
      { startFrame: 20, endFrame: 40, kind: 'flash' },
      { startFrame: 40, endFrame: 60, kind: 'rife' },
      { startFrame: 60, endFrame: 100, kind: 'passthrough' }
    ])
    expect(buildWorkerProgressSegments(0)).toEqual([])
  })

  it('keeps progress smooth and monotone across a 20 s Flash zoom inside an 18.5 m export', () => {
    const fps = 60
    const totalFrames = 1110 * fps // 66,600 frames
    const zoomStart = 500 * fps
    const zoomEnd = 520 * fps // 1,200 frames
    const segments = buildSpanProgressSegments([
      { kind: 'vaapi', startFrame: 0, endFrame: zoomStart },
      { kind: 'ai', startFrame: zoomStart, endFrame: zoomEnd, spatialFrameRanges: [[0, 1200]] },
      { kind: 'vaapi', startFrame: zoomEnd, endFrame: totalFrames }
    ])
    let clock = 0
    const tracker = new UpscaleProgressTracker(segments, () => clock)
    expect(tracker.update(0)).toEqual({ progress: 0 })

    // Complete first VAAPI span in 150 s (0.005 s/frame).
    clock = 150_000
    const beforeZoom = tracker.update(zoomStart)
    const totalWeight = (totalFrames - 1200) * STAGE_WEIGHT.vaapi + 1200 * STAGE_WEIGHT.flash
    expect(beforeZoom.progress).toBeCloseTo((zoomStart * STAGE_WEIGHT.vaapi) / totalWeight, 5)
    expect(beforeZoom.progress).toBeLessThan(0.20)
    // Unseen flash stage scales from measured vaapi rate (0.005 * 150 = 0.75 s/frame -> ~900 s + remaining vaapi ~177 s).
    expect(beforeZoom.etaSeconds).toBeCloseTo(1200 * 0.75 + (totalFrames - zoomEnd) * 0.005, 1)

    // Mid-zoom: 600 Flash frames complete in 600 s (measured 1.0 s/frame for flash!).
    clock = 750_000
    const midZoom = tracker.update(zoomStart + 600)
    expect(midZoom.progress).toBeGreaterThan(0.45)
    expect(midZoom.progress).toBeLessThan(0.60)
    // Uses measured flash rate (1.0 s/frame) + measured vaapi rate (0.005 s/frame).
    expect(midZoom.etaSeconds).toBeCloseTo(600 * 1.0 + (totalFrames - zoomEnd) * 0.005, 1)

    // Regressions never decrease progress, and completion clamps at 0.99.
    const regressed = tracker.update(100)
    expect(regressed.progress).toBe(midZoom.progress)
    clock = 1_500_000
    expect(tracker.update(totalFrames).progress).toBe(0.99)
    expect(tracker.update(totalFrames).etaSeconds).toBeUndefined()
  })

  it('handles empty trackers and multi-segment crossing updates cleanly', () => {
    const empty = new UpscaleProgressTracker([])
    expect(empty.progressForFrame(10)).toBe(0)
    expect(empty.update(10)).toEqual({ progress: 0 })

    let clock = 0
    const tracker = new UpscaleProgressTracker([
      { startFrame: 0, endFrame: 10, kind: 'vaapi' },
      { startFrame: 10, endFrame: 20, kind: 'rife' }
    ], () => clock)
    tracker.update(0)
    clock = 700
    const update = tracker.update(15)
    expect(update.progress).toBeCloseTo((10 * 1 + 5 * 6) / (10 * 1 + 10 * 6), 6)
    expect(update.etaSeconds).toBeGreaterThan(0)
  })
})
