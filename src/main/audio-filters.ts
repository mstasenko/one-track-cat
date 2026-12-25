import { DUCK_ATTACK, DUCK_RELEASE, NARRATION_EDGE, effectiveFadeDurations, isAudioEnabledOverlay, narrationReplacementRanges } from '../audio-envelope'
import type { AudioEnabledOverlay } from '../audio-envelope'
import type { Overlay } from '../types'
import { segmentSourceAudio } from './segment-audio'

interface AudioPreparedInput {
  overlay: Overlay
  index: number
}

function isAudioInput(input: AudioPreparedInput): input is AudioPreparedInput & { overlay: AudioEnabledOverlay } {
  return isAudioEnabledOverlay(input.overlay)
}

function decimal(value: number): string {
  return Math.max(0, value).toFixed(6)
}

function smoothstep(value: string): string {
  const progress = `min(1,max(0,${value}))`
  return `(${progress}*${progress}*(3-2*${progress}))`
}

function narrationGain(duration: number, time: string): string {
  const edge = decimal(Math.min(NARRATION_EDGE, duration / 2))
  return `if(between(${time},0,${decimal(duration)}),${smoothstep(`min(${time},${decimal(duration)}-(${time}))/${edge}`)},0)`
}

export function overlayVolumeExpression(
  overlay: Extract<Overlay, { type: 'audio' | 'video' }>
): string {
  if (overlay.type === 'audio' && overlay.narration) return narrationGain(overlay.duration, 't')
  const { fadeIn, fadeOut } = effectiveFadeDurations(overlay.duration, overlay.fadeIn, overlay.fadeOut)
  if (fadeIn === 0 && fadeOut === 0) return decimal(overlay.volume)
  const entrance = fadeIn > 0 ? smoothstep(`t/${decimal(fadeIn)}`) : '1'
  const exit = fadeOut > 0 ? smoothstep(`(${decimal(overlay.duration)}-t)/${decimal(fadeOut)}`) : '1'
  return `${decimal(overlay.volume)}*min(${entrance},${exit})`
}

function duckExpression(
  overlay: Extract<Overlay, { type: 'audio' | 'video' }>,
  timelineDuration: number
): string | null {
  if (overlay.type === 'audio' && overlay.narration?.enabled) {
    return null // The combined replacement ranges below keep touching sections muted continuously.
  }
  if (!overlay.duckGameAudio || overlay.volume <= 0.0001) return null
  const level = overlay.gameAudioLevel ?? 0.3
  const start = Math.min(timelineDuration, Math.max(0, overlay.start))
  const end = Math.min(timelineDuration, Math.max(start, overlay.start + overlay.duration))
  const attackStart = Math.max(0, start - DUCK_ATTACK)
  const releaseEnd = Math.min(timelineDuration, end + DUCK_RELEASE)
  const active = `if(lte(t,${decimal(end)}),${decimal(level)},` +
    `${decimal(level)}+(1-${decimal(level)})*${smoothstep(`(t-${decimal(end)})/${decimal(DUCK_RELEASE)}`)})`
  const withAttack = attackStart < start
    ? `if(lt(t,${decimal(start)}),1-(1-${decimal(level)})*${smoothstep(`(t-${decimal(attackStart)})/${decimal(start - attackStart)}`)},${active})`
    : active
  return `if(between(t,${decimal(attackStart)},${decimal(releaseEnd)}),${withAttack},1)`
}

const EDGE_LEAD = 0.03
const EDGE_TRAIL = 0.01
const MIN_GATED_SPAN = EDGE_LEAD + EDGE_TRAIL

function combinedDuckExpression(
  inputs: AudioPreparedInput[],
  timelineDuration: number
): { expression: string | null; hasNonNarrationDucker: boolean; narrationRanges: [number, number][] } {
  const narrationRanges = narrationReplacementRanges(inputs.map(({ overlay }) => overlay))
  const expressions = narrationRanges.map(([start, end]) =>
    `1-(${narrationGain(end - start, `(t-${decimal(start)})`)})`)
  const duckerExpressions = inputs.flatMap(({ overlay }) => {
    if (!isAudioEnabledOverlay(overlay)) return []
    const expression = duckExpression(overlay, timelineDuration)
    return expression ? [expression] : []
  })
  expressions.push(...duckerExpressions)
  return {
    expression: expressions.reduce<string | null>(
      (combined, expression) => combined ? `min(${combined},${expression})` : expression,
      null
    ),
    hasNonNarrationDucker: duckerExpressions.length > 0,
    narrationRanges
  }
}

function edgeGatedBaseFilter(duck: string, ranges: readonly [number, number][]): string {
  // At 48 kHz, 1024 samples span 21.33 ms. Keep double aeval on any block crossing
  // a replacement endpoint, zero wholly muted interior plateaus, and bypass the rest.
  const edges = ranges.flatMap(([start, end]) => [start, end])
    .map((edge) => `between(t,${decimal(edge - EDGE_LEAD)},${decimal(edge + EDGE_TRAIL)})`)
    .join('+')
  const plateaus = ranges
    .filter(([start, end]) => end - start > MIN_GATED_SPAN)
    .map(([start, end]) => `between(t,${decimal(start + EDGE_TRAIL)},${decimal(end - EDGE_LEAD)})`)
    .join('+')
  const mutePlateau = plateaus
    ? `,volume=0:precision=double:enable='gt(${plateaus},0)*eq(${edges},0)'`
    : ''
  return `[basea]asetnsamples=n=1024:p=0,aformat=sample_fmts=dblp,` +
    `aeval=exprs='val(0)*(${duck})|val(1)*(${duck})':c=stereo:enable='gt(${edges},0)'${mutePlateau}[duckedbase]`
}

function narrationOverlayGainFilter(duration: number, volume: string): string {
  const gate = duration > MIN_GATED_SPAN
    ? `:enable='lte(t,${decimal(EDGE_TRAIL)})+gte(t,${decimal(duration - EDGE_LEAD)})'`
    : ''
  return `aresample=48000,aformat=sample_fmts=dblp:channel_layouts=stereo,asetnsamples=n=1024:p=0,` +
    `aeval=exprs='val(0)*(${volume})|val(1)*(${volume})':c=stereo${gate}`
}

export function addAudioOverlayFilters(
  filters: string[],
  inputs: AudioPreparedInput[],
  timelineDuration: number
): void {
  const audibleInputs = inputs.filter(isAudioInput)
  const { expression: duck, hasNonNarrationDucker, narrationRanges } = combinedDuckExpression(audibleInputs, timelineDuration)
  const baseLabel = duck ? 'duckedbase' : 'basea'
  const replacement = audibleInputs.some(({ overlay }) => overlay.type === 'audio' && overlay.narration)
  if (duck) {
    if (replacement && narrationRanges.length > 0 && !hasNonNarrationDucker) {
      filters.push(edgeGatedBaseFilter(duck, narrationRanges))
    } else if (replacement) {
      filters.push(`[basea]aeval=exprs='val(0)*(${duck})|val(1)*(${duck})':c=stereo[duckedbase]`)
    } else {
      filters.push(`[basea]volume='${duck}':eval=frame[duckedbase]`)
    }
  }
  const audioLabels = [`[${baseLabel}]`]
  audibleInputs.forEach(({ overlay, index }, order) => {
    const delay = Math.round(overlay.start * 1000)
    const volume = overlayVolumeExpression(overlay)
    const evalOption = volume === decimal(overlay.volume) ? '' : ':eval=frame'
    const gain = overlay.type === 'audio' && overlay.narration
      ? narrationOverlayGainFilter(overlay.duration, volume)
      : `volume='${volume}'${evalOption}`
    // Placed by its own timestamps like a timeline segment: a clip whose audio starts after its video keeps that offset.
    filters.push(`[${index}:a:0]${segmentSourceAudio(overlay.sourceIn, overlay.sourceIn + overlay.duration)},${gain},adelay=${delay}|${delay}[aov${order}]`)
    audioLabels.push(`[aov${order}]`)
  })
  // Peak safety only: the defaults would also raise the level (level=1) and delay the audio by the lookahead (latency=0).
  const limiter = 'alimiter=limit=0.95:level=0:latency=1'
  if (audioLabels.length > 1) {
    filters.push(`${audioLabels.join('')}amix=inputs=${audioLabels.length}:duration=longest:normalize=0,` +
      `${replacement ? 'aformat=channel_layouts=stereo,' : ''}${limiter}[aout]`)
  } else {
    filters.push(`[${baseLabel}]${limiter}[aout]`)
  }
}
