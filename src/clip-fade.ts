// Native 4:2:0 crossfades driven by per-frame `sendcmd` weights, shared by clip joins and creative transitions.

export function seconds(value: number): string {
  return Math.max(0, value).toFixed(6)
}

export function linearRamp(time: string, start: number, duration: number): string {
  return `min(1,max(0,((${time})-${seconds(start)})/${seconds(duration)}))`
}

export function smoothRamp(time: string, start: number, duration: number): string {
  const progress = linearRamp(time, start, duration)
  return `(${progress}*${progress}*(3-2*${progress}))`
}

export function activeWeight(weights: string[], time: string): string {
  return weights.map((weight) => weight.replaceAll(time, 't')).join('+')
}

export function frameBlend(name: string, weights: string[], initialOpacity: number, time: string, shortest = false): string {
  const weight = weights.length === 1 ? weights[0] : `max(${weights.join(',')})`
  // Evaluate once per frame, not once per pixel. Send after blending to avoid
  // framesync read-ahead applying future opacity to buffered frames. The command
  // sets the next frame's opacity; the first frame is initialized explicitly.
  const opacity = `1-(${weight})`.replaceAll(',', '\\\\,')
  const planes = [0, 1, 2, 3]
  const initial = planes.map((plane) => `c${plane}_opacity=${initialOpacity}`).join(':')
  // Set planes directly: FFmpeg's all_opacity command does not restore 1.0.
  const commands = planes.map((plane) => `[expr] blend@${name} c${plane}_opacity ${opacity}`).join(',')
  // Keep sendcmd priming the next frame, but bypass per-pixel blending between transition edges.
  return `blend@${name}=all_mode=normal:${initial}${shortest ? ':shortest=1' : ''}:enable='gt(${activeWeight(weights, time)},0)',sendcmd=c='0 ${commands}'`
}

export function nextFrameTime(fps: number): string {
  return `(round((round(T*${fps})+1)*1000000/${fps})/1000000)`
}

/** Keep crossfades in the native 4:2:0 timeline format. xfade
 * otherwise creates full-resolution 4:4:4 pools for every cut. */
export function clipFadeFilter(name: string, duration: number, fps: number, effect: 'fade' | 'dissolve' = 'fade'): string {
  const time = nextFrameTime(fps)
  const frameDuration = Math.max(1, Math.round(duration * fps)) / fps
  const weight = effect === 'fade' ? smoothRamp(time, 0, frameDuration) : linearRamp(time, 0, frameDuration)
  return `${frameBlend(name, [weight], 1, time, true)},format=yuv420p`
}
