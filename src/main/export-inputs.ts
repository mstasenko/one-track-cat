import { writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import type { Overlay } from '../types'

async function prepareRenderedImage(
  overlay: Pick<Overlay, 'id' | 'name'>,
  dataUrl: string | undefined,
  directory: string
): Promise<string> {
  if (!dataUrl?.startsWith('data:image/png;base64,')) {
    throw new Error(`Overlay “${overlay.name}” was not rendered before export`)
  }
  const path = join(directory, `${overlay.id}.png`)
  const encoded = dataUrl.slice('data:image/png;base64,'.length)
  await writeFile(path, Buffer.from(encoded, 'base64'))
  return path
}

async function prepareVisualPath(overlay: Overlay, directory: string): Promise<string> {
  if (overlay.type === 'text') return prepareRenderedImage(overlay, overlay.renderedTextBitmap?.dataUrl, directory)
  if (overlay.type === 'avatar') {
    if (!overlay.renderedVideoPath) throw new Error(`Avatar “${overlay.name}” was not rendered before export`)
    return overlay.renderedVideoPath
  }
  if (overlay.type === 'audio') throw new Error('Audio overlays do not have a visual path')
  if (extname(overlay.path).toLowerCase() !== '.svg') return overlay.path
  return prepareRenderedImage(
    overlay,
    overlay.type === 'image' ? overlay.renderedImageDataUrl : undefined,
    directory
  )
}

function needsAudioValidation(overlay: Overlay): boolean {
  return overlay.type === 'video' && overlay.audioEnabled && !overlay.hasAudio
}

export function loopsInput(overlay: Overlay): boolean {
  return overlay.type === 'gif' || (overlay.type === 'video' && overlay.loop)
}

/** Clone the one decoded still frame on demand instead of decoding a PNG video
 * ahead of its overlay. Hundreds of caption loops can otherwise retain GiB. */
export function stillFrameFilter(duration: number): string {
  return `tpad=stop_mode=clone:stop_duration=${Math.max(0, duration).toFixed(6)}`
}

/** Back up input-side seek by 1 s so held low-fps overlay frames survive PTS resampling. A seek in whole seconds keeps
 * the frames on their own grid in every timebase; `prerollTrim` cuts the rest. */
export function overlayPrerollSeek(seekSeconds: number): { inputSeek: number; trimOffset: number } {
  if (seekSeconds <= 0) return { inputSeek: 0, trimOffset: 0 }
  const inputSeek = Math.max(0, Math.floor(seekSeconds) - 1)
  return { inputSeek, trimOffset: seekSeconds - inputSeek }
}

/** A clip seeked `trimOffset` s early, on the canvas grid from 0 for `duration` s: each frame gets the latest clip frame at
 * or before its time, as the whole export's overlay picks it. The 10 us keep exact grid times from rounding up a frame. */
export function prerollTrim(trimOffset: number, duration: number, fps: number): string {
  const frames = Math.ceil(duration * fps - 1e-6)
  return `settb=AVTB,setpts=PTS-${trimOffset.toFixed(6)}/TB-10,fps=${fps}:round=up,trim=start_pts=0:end_pts=${frames}`
}

export async function overlayInputArgs(overlay: Overlay, directory: string, seekSeconds = 0): Promise<string[]> {
  if (needsAudioValidation(overlay)) throw new Error(`Video clip has no audio stream: ${overlay.name}`)
  const path = overlay.type === 'audio' ? overlay.path : await prepareVisualPath(overlay, directory)
  const options: string[] = []
  if (seekSeconds > 0 && (overlay.type === 'avatar' || overlay.type === 'video')) {
    const { inputSeek } = overlayPrerollSeek(seekSeconds)
    if (inputSeek > 0) options.push('-ss', inputSeek.toFixed(6))
  }
  // Explicit libvpx-vp9 decoder preserves yuva420p alpha on our VP9 avatar renders without breaking VP8/AV1 WebMs.
  if (overlay.type === 'avatar') options.push('-c:v', 'libvpx-vp9')
  if (loopsInput(overlay)) options.push('-stream_loop', '-1')
  return [...options, '-threads', '2', '-i', path]
}
