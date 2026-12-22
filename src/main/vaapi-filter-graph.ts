import type { ExportRequest, Overlay, SourceSegment } from '../types'
import { segmentOutputDuration, segmentPlaybackRate, timelineDuration } from '../segment-time'
import { isShortCanvas } from '../short-frame'
import { creativeTransitionFilters } from '../creative-transitions'
import { spinTransitionFilters } from '../spin-transition'
import { addAudioOverlayFilters } from './audio-filters'
import { frameAlphaFilter } from './frame-alpha'
import { audioTempoFilter, segmentAudioEnvelope } from './segment-audio'
import { textAnimationFilterExpressions } from './text-filters'
import { clipDissolveFilter, clipFadeFilter } from './video-range-transition'
import { fillsFrame, visualGeometry, visualScaleFilter, type PreparedInput } from './visual-filters'

export const HYBRID_VAAPI_DECODE_ARGS = [
  '-hwaccel', 'vaapi', '-hwaccel_device', 'enc', '-hwaccel_output_format', 'vaapi'
] as const

function seconds(value: number): string {
  return Math.max(0, value).toFixed(6)
}

function segmentSource(request: ExportRequest, segment: SourceSegment): { inputIndex: number; source: ExportRequest['sources'][number]['metadata'] } {
  const inputIndex = request.sources.findIndex((source) => source.id === segment.sourceId)
  const source = request.sources[inputIndex]?.metadata
  if (inputIndex < 0 || !source) throw new Error('A timeline video source is missing')
  return { inputIndex, source }
}

function dimensionsCompatible(
  source: { width: number; height: number },
  canvas: { width: number; height: number },
  exactAspect: boolean
): boolean {
  if (source.width <= 0 || source.height <= 0 || canvas.width <= 0 || canvas.height <= 0) return false
  if (source.width === canvas.width && source.height === canvas.height) return true
  if (exactAspect) return source.width * canvas.height === source.height * canvas.width
  return Math.abs(source.width / source.height - canvas.width / canvas.height) < 0.005
}

/** Returns true when the timeline can keep video surfaces resident on the encoding VAAPI device. */
export function canUseHybridVaapiGraph(request: ExportRequest): boolean {
  if (request.segments.length === 0) return false
  const short = isShortCanvas(request.canvas)
  if (short && request.shortFramePoints?.length) return false
  if (request.focusZooms?.length || request.videoTransitions?.length) return false
  for (const segment of request.segments) {
    if (segment.kind === 'freeze') return false
    const source = request.sources.find((item) => item.id === segment.sourceId)?.metadata
    if (!source || !dimensionsCompatible(source, request.canvas, short)) return false
  }
  return request.overlays.every((overlay) =>
    overlay.type === 'audio' || overlay.type === 'gif' || !overlay.animation || overlay.animation === 'none' || overlay.animation === 'fade'
  )
}

function addHybridSegmentFilters(
  filters: string[],
  request: ExportRequest,
  includeVideo = true,
  includeAudio = true
): { videoSegments: string[]; audioSegments: string[] } {
  const videoSegments: string[] = []
  const audioSegments: string[] = []
  const { width, height, fps } = request.canvas
  request.segments.forEach((segment, index) => {
    if (segment.kind === 'freeze') throw new Error('Freeze segments require the standard CPU filter graph')
    const { inputIndex, source } = segmentSource(request, segment)
    const playbackRate = segmentPlaybackRate(segment)
    const segmentDuration = segmentOutputDuration(segment)
    const next = request.segments[index + 1]
    const handle = next?.kind !== 'freeze' ? next?.transition?.duration ?? 0 : 0
    const videoDuration = segmentDuration + handle
    if (includeVideo) {
      const scale = source.width === width && source.height === height
        ? ''
        : `,scale_vaapi=w=${width}:h=${height}:format=nv12`
      filters.push(
        `[${inputIndex}:v:0]trim=start=${seconds(segment.sourceStart)}:end=${seconds(segment.sourceEnd + handle * playbackRate)},` +
        `setpts=(PTS-STARTPTS)/${playbackRate}${scale},setsar=1,fps=${fps},` +
        (handle > 0 ? `tpad=stop_mode=clone:stop_duration=${seconds(handle)},trim=duration=${seconds(videoDuration)},` : '') +
        `settb=AVTB[vseg${index}]`
      )
      videoSegments.push(`[vseg${index}]`)
    }
    if (includeAudio) {
      const deClick = segmentAudioEnvelope(segmentDuration, index > 0, Boolean(next))
      audioSegments.push(`[aseg${index}]`)
      if (source.hasAudio) {
        filters.push(
          `[${inputIndex}:a:0]atrim=start=${seconds(segment.sourceStart)}:end=${seconds(segment.sourceEnd)},` +
          `asetpts=PTS-STARTPTS,${audioTempoFilter(playbackRate)},aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo${deClick}[aseg${index}]`
        )
      } else {
        filters.push(`anullsrc=channel_layout=stereo:sample_rate=48000:d=${seconds(segmentDuration)}[aseg${index}]`)
      }
    }
  })
  return { videoSegments, audioSegments }
}

function addHybridVideoJoins(filters: string[], videoSegments: string[], request: ExportRequest): void {
  const firstSegment = request.segments[0]
  let currentLabel = videoSegments[0]
  if (!firstSegment || !currentLabel) throw new Error('The timeline is empty')
  let outputDuration = segmentOutputDuration(firstSegment)

  for (let index = 1; index < request.segments.length; index += 1) {
    const segment = request.segments[index]
    const nextLabel = videoSegments[index]
    if (!segment || !nextLabel) throw new Error('A timeline video segment is missing')
    const joinedLabel = `[vjoin${index}]`
    if (segment.kind !== 'freeze' && segment.transition) {
      const duration = segment.transition.duration
      const prefix = `vprefix${index}`
      const outgoing = `voutgoing${index}`
      const incomingHead = `vincoming${index}`
      const incomingRemainder = `vremainder${index}`
      const mixedRaw = `[vmixedraw${index}]`
      const mixed = `[vmixed${index}]`
      const nextSegment = request.segments[index + 1]
      const nextHandle = nextSegment?.kind !== 'freeze' ? nextSegment?.transition?.duration ?? 0 : 0
      const hasRemainder = segmentOutputDuration(segment) + nextHandle > duration
      const resetTs = 'setpts=PTS-STARTPTS,settb=AVTB'
      // Download only the short overlapping transition handles; clip bodies stay on VAAPI surfaces.
      filters.push(
        `${currentLabel}split=2[${prefix}][${outgoing}]`,
        `[${prefix}]trim=end=${seconds(outputDuration)},${resetTs}[${prefix}trimmed]`,
        `[${outgoing}]trim=start=${seconds(outputDuration)}:duration=${seconds(duration)},${resetTs},fps=${request.canvas.fps},hwdownload,format=nv12,format=yuv420p[${outgoing}trimmed]`
      )
      if (hasRemainder) {
        filters.push(
          `${nextLabel}split=2[${incomingHead}][${incomingRemainder}]`,
          `[${incomingHead}]trim=duration=${seconds(duration)},${resetTs},fps=${request.canvas.fps},hwdownload,format=nv12,format=yuv420p[${incomingHead}trimmed]`,
          `[${incomingRemainder}]trim=start=${seconds(duration)},${resetTs}[${incomingRemainder}trimmed]`
        )
      } else {
        filters.push(`${nextLabel}trim=duration=${seconds(duration)},${resetTs},fps=${request.canvas.fps},hwdownload,format=nv12,format=yuv420p[${incomingHead}trimmed]`)
      }
      const creative = creativeTransitionFilters(
        segment.transition.effect, `[${outgoing}trimmed]`, `[${incomingHead}trimmed]`,
        outgoing, incomingHead, mixedRaw, request.canvas.fps, duration, request.canvas.width, request.canvas.height
      )
      if (creative) filters.push(...creative)
      else if (segment.transition.effect === 'spin') {
        filters.push(...spinTransitionFilters(`[${outgoing}trimmed]`, `[${incomingHead}trimmed]`,
          outgoing, incomingHead, mixedRaw, request.canvas.fps, duration, request.canvas.width, request.canvas.height))
      } else if (segment.transition.effect === 'fade') {
        filters.push(`[${outgoing}trimmed][${incomingHead}trimmed]${clipFadeFilter(`vfade${index}`, duration, request.canvas.fps, 'fade')}${mixedRaw}`)
      } else if (segment.transition.effect === 'dissolve') {
        const fade = clipFadeFilter(`vfade${index}`, duration, request.canvas.fps, 'dissolve')
        const blur = clipDissolveFilter(`vdissolve${index}`, duration, request.canvas.fps)
        filters.push(`[${outgoing}trimmed][${incomingHead}trimmed]${fade},${blur}${mixedRaw}`)
      } else {
        filters.push(`[${outgoing}trimmed][${incomingHead}trimmed]xfade=transition=${segment.transition.effect}:duration=${seconds(duration)}:offset=0${mixedRaw}`)
      }
      filters.push(`${mixedRaw}format=nv12,hwupload${mixed}`)
      const concatInputs = hasRemainder ? `[${prefix}trimmed]${mixed}[${incomingRemainder}trimmed]` : `[${prefix}trimmed]${mixed}`
      filters.push(`${concatInputs}concat=n=${hasRemainder ? 3 : 2}:v=1:a=0${joinedLabel}`)
    } else {
      filters.push(`${currentLabel}${nextLabel}concat=n=2:v=1:a=0${joinedLabel}`)
    }
    currentLabel = joinedLabel
    outputDuration += segmentOutputDuration(segment)
  }
  filters.push(`${currentLabel}null[basev]`)
}

function addHybridStaticOrFadedFilter(
  filters: string[],
  inputIndex: number,
  prep: string,
  overlay: Extract<Overlay, { type: 'text' | 'image' }>,
  order: number,
  fps: number,
  isFade: boolean
): void {
  const dur = seconds(overlay.duration)
  const start = seconds(overlay.start)
  const timing = { duration: overlay.animationDuration, fadeIn: overlay.animationFadeIn, fadeOut: overlay.animationFadeOut }
  const defaultRamp = Math.min(0.22, overlay.duration / 2)
  const fadeIn = Math.min(overlay.duration, timing.fadeIn ?? defaultRamp)
  const fadeOut = Math.min(overlay.duration, timing.fadeOut ?? defaultRamp)
  if (!isFade || (fadeIn === 0 && fadeOut === 0)) {
    const alpha = frameAlphaFilter(`halpha${order}`, overlay.opacity, '1')
    filters.push(
      `[${inputIndex}:v:0]${prep},${alpha},settb=AVTB,hwupload,tpad=stop_mode=clone:stop_duration=${dur},trim=duration=${dur},setpts=PTS-STARTPTS+${start}/TB[ov${order}]`
    )
    return
  }
  const inDur = fadeIn > 0 ? Math.ceil(fadeIn * fps) / fps : 0
  const outDur = fadeOut > 0 ? Math.ceil(fadeOut * fps) / fps : 0
  const holdDur = overlay.duration - inDur - outDur
  if (overlay.duration <= fadeIn + fadeOut + 0.5 || holdDur <= 0.25) {
    const expr = textAnimationFilterExpressions('fade', overlay.duration, 'T', timing)
    const alpha = frameAlphaFilter(`halpha${order}`, overlay.opacity, expr.opacity)
    filters.push(
      `[${inputIndex}:v:0]${prep},tpad=stop_mode=clone:stop_duration=${dur},trim=duration=${dur},settb=AVTB,setpts=PTS-STARTPTS,${alpha},setpts=PTS-STARTPTS+${start}/TB,hwupload[ov${order}]`
    )
    return
  }
  // Upload only the short fade ramps per frame; the constant middle hold clones 1 GPU surface.
  const branches: string[] = []
  const splitLabels: string[] = []
  if (inDur > 0) splitLabels.push(`[hin${order}]`)
  splitLabels.push(`[hhold${order}]`)
  if (outDur > 0) splitLabels.push(`[hout${order}]`)
  filters.push(`[${inputIndex}:v:0]${prep},split=${splitLabels.length}${splitLabels.join('')}`)
  if (inDur > 0) {
    const expr = textAnimationFilterExpressions('fade', overlay.duration, 'T', timing)
    const alpha = frameAlphaFilter(`hin_alpha${order}`, overlay.opacity, expr.opacity)
    const len = seconds(inDur)
    filters.push(`[hin${order}]tpad=stop_mode=clone:stop_duration=${len},trim=duration=${len},settb=AVTB,setpts=PTS-STARTPTS,${alpha},hwupload[hovin${order}]`)
    branches.push(`[hovin${order}]`)
  }
  const holdAlpha = frameAlphaFilter(`hhold_alpha${order}`, overlay.opacity, '1')
  const holdLen = seconds(holdDur)
  filters.push(`[hhold${order}]${holdAlpha},settb=AVTB,hwupload,tpad=stop_mode=clone:stop_duration=${holdLen},trim=duration=${holdLen},setpts=PTS-STARTPTS[hovhold${order}]`)
  branches.push(`[hovhold${order}]`)
  if (outDur > 0) {
    const holdEnd = inDur + holdDur
    const expr = textAnimationFilterExpressions('fade', overlay.duration, `(T+${seconds(holdEnd)})`, timing)
    const alpha = frameAlphaFilter(`hout_alpha${order}`, overlay.opacity, expr.opacity)
    const len = seconds(outDur)
    filters.push(`[hout${order}]tpad=stop_mode=clone:stop_duration=${len},trim=duration=${len},settb=AVTB,setpts=PTS-STARTPTS,${alpha},hwupload[hovout${order}]`)
    branches.push(`[hovout${order}]`)
  }
  filters.push(`${branches.join('')}concat=n=${branches.length}:v=1:a=0,setpts=PTS-STARTPTS+${start}/TB[ov${order}]`)
}

function addHybridOverlayFilter(
  filters: string[],
  overlay: Exclude<Overlay, { type: 'audio' }>,
  inputIndex: number,
  order: number,
  inputLabel: string,
  request: ExportRequest
): string {
  const outputLabel = `vout${order}`
  const dur = seconds(overlay.duration)
  const start = seconds(overlay.start)
  const timing = overlay.type === 'gif'
    ? {}
    : { duration: overlay.animationDuration, fadeIn: overlay.animationFadeIn, fadeOut: overlay.animationFadeOut }
  const isFade = overlay.type !== 'gif' && overlay.animation === 'fade'
  if (overlay.type === 'text') {
    const x = overlay.renderedTextBitmap?.x ?? 0
    const y = overlay.renderedTextBitmap?.y ?? 0
    addHybridStaticOrFadedFilter(filters, inputIndex, 'format=rgba', overlay, order, request.canvas.fps, isFade)
    filters.push(`[${inputLabel}][ov${order}]overlay_vaapi=x=${x}:y=${y}:eof_action=pass:repeatlast=0[${outputLabel}]`)
    return outputLabel
  }

  const { canvas } = request
  const fullScreen = overlay.type !== 'avatar' && fillsFrame(overlay)
  const geometry = visualGeometry(overlay, canvas.width, canvas.height)
  const bounds = fullScreen ? { x: 0, y: 0, width: canvas.width, height: canvas.height } : geometry
  const scale = visualScaleFilter(overlay, bounds, canvas)

  if (overlay.type === 'image') {
    addHybridStaticOrFadedFilter(filters, inputIndex, scale, overlay, order, canvas.fps, isFade)
  } else {
    const trim = 'sourceIn' in overlay
      ? `trim=start=${seconds(overlay.sourceIn)}:end=${seconds(overlay.sourceIn + overlay.duration)}`
      : `trim=duration=${dur}`
    const expr = isFade ? textAnimationFilterExpressions('fade', overlay.duration, `(T-${start})`, timing) : null
    const alpha = frameAlphaFilter(`halpha${order}`, overlay.opacity, expr ? expr.opacity : '1')
    filters.push(
      `[${inputIndex}:v:0]${trim},setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=${dur},trim=duration=${dur},settb=AVTB,setpts=PTS-STARTPTS+${start}/TB,${scale},${alpha},hwupload[ov${order}]`
    )
  }
  filters.push(`[${inputLabel}][ov${order}]overlay_vaapi=x=${bounds.x}:y=${bounds.y}:eof_action=pass:repeatlast=0[${outputLabel}]`)
  return outputLabel
}

/** Builds a hybrid filtergraph keeping timeline video and overlays on VAAPI surfaces except short transition handles. */
export function buildHybridVaapiFilterGraph(
  request: ExportRequest,
  inputs: PreparedInput[],
  options: { videoOnly?: boolean } = {}
): { graph: string; videoLabel: string; audioLabel: string } {
  const filters: string[] = []
  const includeAudio = !options.videoOnly
  const { videoSegments, audioSegments } = addHybridSegmentFilters(filters, request, true, includeAudio)
  addHybridVideoJoins(filters, videoSegments, request)
  if (includeAudio) {
    if (request.segments.length === 1) filters.push(`${audioSegments[0]}anull[basea]`)
    else filters.push(`${audioSegments.join('')}concat=n=${request.segments.length}:v=0:a=1[basea]`)
  }

  let videoLabel = 'basev'
  const visualInputs = inputs
    .filter(({ overlay }) => overlay.type !== 'audio')
    .sort((left, right) => left.overlay.zIndex - right.overlay.zIndex)
  visualInputs.forEach(({ overlay, index }, order) => {
    if (overlay.type === 'audio') return
    videoLabel = addHybridOverlayFilter(filters, overlay, index, order, videoLabel, request)
  })
  if (includeAudio) addAudioOverlayFilters(filters, inputs, timelineDuration(request.segments))
  return { graph: filters.join(';'), videoLabel, audioLabel: 'aout' }
}

/** Builds an audio-only filtergraph matching the hybrid timeline for unprivileged audio encoding. */
export function buildHybridAudioOnlyFilterGraph(
  request: ExportRequest,
  inputs: PreparedInput[]
): { graph: string; audioLabel: string } {
  const filters: string[] = []
  const { audioSegments } = addHybridSegmentFilters(filters, request, false, true)
  if (request.segments.length === 1) filters.push(`${audioSegments[0]}anull[basea]`)
  else filters.push(`${audioSegments.join('')}concat=n=${request.segments.length}:v=0:a=1[basea]`)
  addAudioOverlayFilters(filters, inputs, timelineDuration(request.segments))
  return { graph: filters.join(';'), audioLabel: 'aout' }
}
