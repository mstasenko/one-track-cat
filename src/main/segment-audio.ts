import type { SourceSegment } from '../types'

/** Shared by ordinary export and narration's audio-only selected-range render. */
export function audioTempoFilter(rate: number): string {
  if (rate === 1) return 'anull'
  const factors = rate === 0.25 ? [0.5, 0.5] : rate === 4 ? [2, 2] : [rate]
  return factors.map((factor) => `atempo=${factor}`).join(',')
}

/** Audio of source seconds start..end placed by its own timestamps: a track that starts late or ends early is padded
 * with silence instead of being moved to the segment start or shortening the segment. Padding of a range without any
 * audio has no timestamps, which concat rejects, hence the final sample-count timestamps. */
export function segmentSourceAudio(start: number, end: number): string {
  const [from, to, duration] = [start, end, end - start].map((value) => Math.max(0, value).toFixed(6))
  return `atrim=start=${from}:end=${to},asetpts=PTS-${from}/TB,aresample=async=1:first_pts=0,` +
    `apad=whole_dur=${duration},atrim=duration=${duration},asetpts=N/SR/TB`
}

export function segmentDeClick(duration: number): number {
  return Math.min(0.01, duration / 2)
}

/** Exact output sample count on a cumulative output grid so tempo drift never accumulates. */
export function segmentSampleCount(outputStart: number, segmentDuration: number, sampleRate = 48_000): number {
  return Math.max(1, Math.round((outputStart + segmentDuration) * sampleRate) - Math.round(outputStart * sampleRate))
}

export function segmentAudioEnvelope(duration: number, fadeIn: boolean, fadeOut: boolean, offset = 0): string {
  const edge = segmentDeClick(duration)
  if (edge <= 0) return ''
  const entrance = fadeIn && offset === 0 ? `,afade=t=in:st=0:d=${edge.toFixed(6)}` : ''
  const exit = fadeOut ? `,afade=t=out:st=${Math.max(0, duration - edge - offset).toFixed(6)}:d=${edge.toFixed(6)}` : ''
  return entrance + exit
}

/** Shared by CPU export and hybrid VAAPI export so freeze silence, tempo fitting and de-click envelopes stay identical. */
export function addSegmentAudioFilter(
  filters: string[],
  inputIndex: number,
  hasAudio: boolean,
  segment: SourceSegment,
  index: number,
  outputStart: number,
  segmentDuration: number,
  playbackRate: number,
  hasPrev: boolean,
  hasNext: boolean,
  audioSegments: string[]
): void {
  if (hasAudio && segment.kind !== 'freeze') {
    const samples = segmentSampleCount(outputStart, segmentDuration)
    const sampleFit = playbackRate !== 1 ? `,apad=whole_len=${samples},atrim=end_sample=${samples},asetpts=N/SR/TB` : ''
    const deClick = segmentAudioEnvelope(segmentDuration, hasPrev, hasNext)
    filters.push(
      `[${inputIndex}:a:0]${segmentSourceAudio(segment.sourceStart, segment.sourceEnd)},` +
      `${audioTempoFilter(playbackRate)},aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo` +
      `${sampleFit}${deClick}[aseg${index}]`
    )
  } else {
    filters.push(`anullsrc=channel_layout=stereo:sample_rate=48000:d=${Math.max(0, segmentDuration).toFixed(6)}[aseg${index}]`)
  }
  audioSegments.push(`[aseg${index}]`)
}
