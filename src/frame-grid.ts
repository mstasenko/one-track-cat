/** The frame a timeline time snaps to. Every export graph snaps an absolute time once and then subtracts a part's start
 * (a span's or a window's first frame) as a whole number of frames: snapping a time measured from a part's start in
 * float seconds can land on the neighbouring frame (0.35 s - 0.3 s is 0.04999... s, 1 frame at 30 fps, not 2). */
export function frameAt(time: number, fps: number): number {
  return Math.round(time * fps)
}

/** Timeline frames [first, end) of a face effect, by the face worker's own test: frame n is inside while
 * start <= n / fps < end, in doubles. Math.ceil(time * fps) is one frame late where the product rounds up
 * (8.3 * 30 = 249.00000000000003), never more. Cache policies, cache coverage and the worker's effect rows all use this. */
export function effectFrames(effect: { start: number; duration: number }, fps: number): [number, number] {
  const firstFrom = (time: number): number => {
    let frame = Math.max(0, Math.ceil(time * fps) - 1)
    while (frame / fps < time) frame += 1
    return frame
  }
  return [firstFrom(effect.start), firstFrom(effect.start + effect.duration)]
}
