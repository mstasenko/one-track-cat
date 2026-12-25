import type { ExportRequest, MediaMetadata } from '../types'
import { isShortCanvas, shortFramePositionExpression } from '../short-frame'

function seconds(value: number): string {
  return Math.max(0, value).toFixed(6)
}

/** Fits one segment's frames to the canvas: cover crops, contain pads, a Short pans its crop over time.
 * The VAAPI form keeps frames on the GPU. Crop on hardware frames only sets the rectangle that the next scale_vaapi reads,
 * so one VPP pass cuts and scales: the crop is the canvas's aspect in source pixels, at an even size for 4:2:0 but at any
 * offset (exact), so a Short pan moves in whole source pixels where the CPU form moves in whole pixels of the scaled
 * frame. `color` holds scale_vaapi output options for the scale that writes the final frame. */
export function framingFilter(
  request: ExportRequest, source: Pick<MediaMetadata, 'width' | 'height'>, outputStart: number, vaapi = false, color = ''
): string {
  const { width, height, fit } = request.canvas
  const short = isShortCanvas(request.canvas)
  const final = `scale_vaapi=w=${width}:h=${height}:format=nv12${color}`
  // Exact aspect needs no crop or pad; same-size scale_vaapi is a passthrough that still converts 10-bit to NV12.
  if (vaapi && source.width * height === source.height * width) return final
  if (short || fit === 'cover') {
    const time = outputStart > 0 ? `(t+${seconds(outputStart)})` : 't'
    const x = short ? `(iw-ow)*(${shortFramePositionExpression(request.shortFramePoints ?? [], time, request.canvas.shortFramePosition)})` : ''
    if (!vaapi) {
      return `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}${short ? `:x='${x}':y='(ih-oh)/2'` : ''}`
    }
    const fill = Math.max(width / source.width, height / source.height)
    const even = (value: number, limit: number): number => Math.min(limit, Math.max(2, 2 * Math.round(value / 2)))
    return `crop=${even(width / fill, source.width)}:${even(height / fill, source.height)}:x='${x || '(iw-ow)/2'}':y='(ih-oh)/2':exact=1,${final}`
  }
  return vaapi
    ? `scale_vaapi=w=${width}:h=${height}:force_original_aspect_ratio=decrease:format=nv12${color},` +
      `pad_vaapi=w=${width}:h=${height}:x=(ow-iw)/2:y=(oh-ih)/2:color=black`
    : `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black`
}
