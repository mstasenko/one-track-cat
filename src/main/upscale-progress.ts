export type UpscaleStageKind = 'vaapi' | 'passthrough' | 'rife' | 'flash'

export interface UpscaleProgressSegment {
  startFrame: number
  endFrame: number
  kind: UpscaleStageKind
}

export interface ProgressSpanLike {
  kind: 'ai' | 'vaapi'
  startFrame: number
  endFrame: number
  spatialFrameRanges?: readonly [number, number][]
  interpolationFrameRanges?: readonly [number, number][]
}

export const STAGE_WEIGHT: Record<UpscaleStageKind, number> = {
  vaapi: 1,
  passthrough: 3,
  rife: 6,
  flash: 150
}

const PRIOR_SEC_PER_FRAME: Record<UpscaleStageKind, number> = {
  vaapi: 0.006,
  passthrough: 0.018,
  rife: 0.036,
  flash: 0.90
}

function appendDecomposedRange(
  out: UpscaleProgressSegment[],
  spanStart: number,
  spanEnd: number,
  flashLocal: readonly [number, number][],
  rifeLocal: readonly [number, number][]
): void {
  const len = spanEnd - spanStart
  if (len <= 0) return
  const points = new Set<number>([0, len])
  for (const [a, b] of [...flashLocal, ...rifeLocal]) {
    points.add(Math.max(0, Math.min(len, a)))
    points.add(Math.max(0, Math.min(len, b)))
  }
  const sorted = [...points].sort((a, b) => a - b)
  const covers = (ranges: readonly [number, number][], pos: number): boolean =>
    ranges.some(([a, b]) => pos >= a && pos < b)
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const a = sorted[i]
    const b = sorted[i + 1]
    if (a === undefined || b === undefined || b <= a) continue
    const kind: UpscaleStageKind = covers(flashLocal, a)
      ? 'flash'
      : covers(rifeLocal, a)
        ? 'rife'
        : 'passthrough'
    const prev = out.at(-1)
    if (prev?.kind === kind && prev.endFrame === spanStart + a) {
      prev.endFrame = spanStart + b
    } else {
      out.push({ startFrame: spanStart + a, endFrame: spanStart + b, kind })
    }
  }
}

/** Decomposes alternating VAAPI and AI spans into cost-weighted progress segments. */
export function buildSpanProgressSegments(spans: readonly ProgressSpanLike[]): UpscaleProgressSegment[] {
  const out: UpscaleProgressSegment[] = []
  for (const span of spans) {
    if (span.endFrame <= span.startFrame) continue
    if (span.kind === 'vaapi') {
      const prev = out.at(-1)
      if (prev?.kind === 'vaapi' && prev.endFrame === span.startFrame) {
        prev.endFrame = span.endFrame
      } else {
        out.push({ startFrame: span.startFrame, endFrame: span.endFrame, kind: 'vaapi' })
      }
    } else {
      appendDecomposedRange(out, span.startFrame, span.endFrame, span.spatialFrameRanges ?? [], span.interpolationFrameRanges ?? [])
    }
  }
  return out
}

/** Decomposes a single-pass selective AI worker timeline into cost-weighted progress segments. */
export function buildWorkerProgressSegments(
  totalFrames: number,
  spatialFrameRanges: readonly [number, number][] = [],
  interpolationFrameRanges: readonly [number, number][] = []
): UpscaleProgressSegment[] {
  const out: UpscaleProgressSegment[] = []
  appendDecomposedRange(out, 0, Math.max(0, totalFrames), spatialFrameRanges, interpolationFrameRanges)
  return out
}

/** Tracks monotone cost-weighted progress and per-stage adaptive ETA across heterogeneous stages. */
export class UpscaleProgressTracker {
  private readonly segments: readonly UpscaleProgressSegment[]
  private readonly totalFrames: number
  private readonly totalWeight: number
  private readonly now: () => number
  private readonly measuredFrames: Record<UpscaleStageKind, number> = { vaapi: 0, passthrough: 0, rife: 0, flash: 0 }
  private readonly measuredSec: Record<UpscaleStageKind, number> = { vaapi: 0, passthrough: 0, rife: 0, flash: 0 }
  private lastFrame = 0
  private lastProgress = 0
  private lastTimeMs: number | null = null

  constructor(segments: readonly UpscaleProgressSegment[], now: () => number = () => Date.now()) {
    this.segments = segments
    this.totalFrames = segments.reduce((max, s) => Math.max(max, s.endFrame), 0)
    this.totalWeight = segments.reduce((sum, s) => sum + (s.endFrame - s.startFrame) * STAGE_WEIGHT[s.kind], 0)
    this.now = now
  }

  /** Returns the cost-weighted progress fraction in [0, 0.99] without mutating ETA state. */
  progressForFrame(frame: number): number {
    if (this.totalWeight <= 0) return 0
    const clamped = Math.max(0, Math.min(this.totalFrames, frame))
    let doneWeight = 0
    for (const seg of this.segments) {
      if (clamped <= seg.startFrame) break
      const done = Math.min(clamped, seg.endFrame) - seg.startFrame
      doneWeight += done * STAGE_WEIGHT[seg.kind]
    }
    return Math.min(0.99, Math.max(0, doneWeight / this.totalWeight))
  }

  update(completedFrames: number): { progress: number; etaSeconds?: number } {
    const timestamp = this.now()
    const clamped = Math.max(0, Math.min(this.totalFrames, completedFrames))
    const nextFrame = Math.max(this.lastFrame, clamped)
    const advanced = nextFrame > this.lastFrame
    if (this.lastTimeMs !== null && advanced) {
      const elapsedSec = Math.max(0, (timestamp - this.lastTimeMs) / 1000)
      this.recordElapsed(this.lastFrame, nextFrame, elapsedSec)
    }
    this.lastFrame = nextFrame
    if (this.lastTimeMs === null || advanced) this.lastTimeMs = timestamp
    this.lastProgress = Math.max(this.lastProgress, this.progressForFrame(nextFrame))
    const etaSeconds = this.estimateRemainingSeconds(nextFrame)
    return etaSeconds === undefined ? { progress: this.lastProgress } : { progress: this.lastProgress, etaSeconds }
  }

  private recordElapsed(fromFrame: number, toFrame: number, elapsedSec: number): void {
    const deltas: { kind: UpscaleStageKind; frames: number; weight: number }[] = []
    let deltaWeight = 0
    for (const seg of this.segments) {
      const a = Math.max(fromFrame, seg.startFrame)
      const b = Math.min(toFrame, seg.endFrame)
      if (b <= a) continue
      const frames = b - a
      const weight = frames * STAGE_WEIGHT[seg.kind]
      deltas.push({ kind: seg.kind, frames, weight })
      deltaWeight += weight
    }
    if (deltaWeight <= 0) return
    for (const item of deltas) {
      this.measuredFrames[item.kind] += item.frames
      this.measuredSec[item.kind] += elapsedSec * (item.weight / deltaWeight)
    }
  }

  private estimateRemainingSeconds(fromFrame: number): number | undefined {
    if (fromFrame <= 0 || this.totalWeight <= 0) return undefined
    let totalMeasuredSec = 0
    let totalMeasuredWeight = 0
    for (const kind of ['vaapi', 'passthrough', 'rife', 'flash'] as const) {
      if (this.measuredFrames[kind] > 0 && this.measuredSec[kind] > 0) {
        totalMeasuredSec += this.measuredSec[kind]
        totalMeasuredWeight += this.measuredFrames[kind] * STAGE_WEIGHT[kind]
      }
    }
    const secPerUnitWeight = totalMeasuredWeight > 0 ? totalMeasuredSec / totalMeasuredWeight : null
    let eta = 0
    let remainingFrames = 0
    for (const seg of this.segments) {
      if (seg.endFrame <= fromFrame) continue
      const rem = seg.endFrame - Math.max(fromFrame, seg.startFrame)
      if (rem <= 0) continue
      remainingFrames += rem
      const rate = this.measuredFrames[seg.kind] > 0 && this.measuredSec[seg.kind] > 0
        ? this.measuredSec[seg.kind] / this.measuredFrames[seg.kind]
        : secPerUnitWeight !== null
          ? secPerUnitWeight * STAGE_WEIGHT[seg.kind]
          : PRIOR_SEC_PER_FRAME[seg.kind]
      eta += rem * rate
    }
    if (remainingFrames <= 0 || !Number.isFinite(eta) || eta <= 0) return undefined
    return eta
  }
}
