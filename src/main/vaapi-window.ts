import type { ExportRequest } from '../types'
import { timelineDuration } from '../segment-time'

/** Reads VAAPI frames back for CPU filters. Every cut decodes into a frame pool of its own and concat passes them all
 * on, while hwdownload accepts only frames of its link's pool; hwmap maps each frame through its own. */
export const VAAPI_READBACK = 'hwmap=mode=read,format=nv12,format=yuv420p'

/** Frames [first, end) of a timeline stream. */
export interface FrameWindow { first: number; end: number }

/** The frames around [start, start + duration] s, with a frame of margin each side so that filters keep deciding the
 * first and last frame by their own timestamps. */
export function frameWindow(start: number, duration: number, fps: number): FrameWindow {
  return { first: Math.max(0, Math.floor(start * fps) - 1), end: Math.ceil((start + duration) * fps) + 1 }
}

/** Sorts windows and joins those that overlap or touch. */
export function mergeFrameWindows(windows: readonly FrameWindow[]): FrameWindow[] {
  const merged: FrameWindow[] = []
  for (const window of [...windows].sort((left, right) => left.first - right.first)) {
    const last = merged[merged.length - 1]
    if (last && window.first <= last.end) last.end = Math.max(last.end, window.end)
    else merged.push({ ...window })
  }
  return merged
}

/**
 * Runs `process` only on the given disjoint, sorted frame windows of a CFR hardware stream that starts at frame 0; the
 * other frames pass by on hardware split, trim and concat. `process` gets each window's label (timeline timestamps)
 * and the frames it holds, and pushes its filters, the last one ending in `tail`. Concat re-times by mean frame duration, so the joined frames
 * get their exact CFR timestamps back. A window that reaches the timeline's last frame takes every frame to the end: the base may hold a
 * frame more or fewer than the rounded total.
 */
export function addWindowedFilters(
  filters: string[], request: ExportRequest, input: string, windows: readonly FrameWindow[], output: string,
  process: (label: string, tail: string, window: FrameWindow, index: number) => void
): void {
  const { fps } = request.canvas
  const total = Math.round(timelineDuration(request.segments) * fps)
  const pieces: { first: number; end?: number; window?: number }[] = []
  let cursor = 0
  windows.forEach((window, index) => {
    if (window.first >= total - 1 || window.end <= cursor) return
    if (window.first > cursor) pieces.push({ first: cursor, end: window.first })
    cursor = Math.max(cursor, window.first)
    pieces.push({ first: cursor, end: window.end, window: index })
    cursor = window.end
  })
  const last = pieces[pieces.length - 1]
  if (last && cursor >= total - 1) delete last.end
  else pieces.push({ first: cursor })
  const only = pieces.length === 1 ? pieces[0] : undefined
  if (only) {
    if (only.window !== undefined) process(`[${input}]`, `[${output}]`, { first: 0, end: total }, only.window)
    else filters.push(`[${input}]null[${output}]`)
    return
  }
  filters.push(`[${input}]split=${pieces.length}${pieces.map((_, index) => `[${output}s${index}]`).join('')}`)
  const joined = pieces.map((piece, index) => {
    const trim = `trim=start_frame=${piece.first}${piece.end === undefined ? '' : `:end_frame=${piece.end}`}`
    if (piece.window === undefined) {
      filters.push(`[${output}s${index}]${trim},setpts=PTS-STARTPTS[${output}p${index}]`)
    } else {
      filters.push(`[${output}s${index}]${trim}[${output}w${index}]`)
      process(`[${output}w${index}]`, `,setpts=PTS-STARTPTS[${output}p${index}]`, { first: piece.first, end: piece.end ?? total }, piece.window)
    }
    return `[${output}p${index}]`
  })
  // Rounded as fps and settb round, so the frame times match the overlays put on the same grid (setpts alone truncates).
  filters.push(`${joined.join('')}concat=n=${joined.length}:v=1:a=0,settb=AVTB,setpts=round(N/(${fps}*TB))[${output}]`)
}
