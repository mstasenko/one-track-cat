import { stat } from 'node:fs/promises'
import type { ExportRequest, MediaMetadata, ProjectCanvas } from '../types'

/**
 * YouTube's published SDR H.264 upload bitrates at standard frame rates (<= 30 fps),
 * keyed by pixel area so landscape 16:9 and vertical 9:16 Shorts share the same curve.
 */
const YOUTUBE_H264_30FPS_ANCHORS: readonly (readonly [pixels: number, bps: number])[] = [
  [640 * 360, 1_000_000],
  [854 * 480, 2_500_000],
  [1280 * 720, 5_000_000],
  [1920 * 1080, 8_000_000],
  [2560 * 1440, 16_000_000],
  [3840 * 2160, 40_000_000]
]

/**
 * Relative bitrate needed by each codec to match H.264 perceptual quality on
 * fast hardware/live-speed encoders. Expressing targets in H.264-equivalent bps
 * keeps capping symmetric across AV1, HEVC, H.264, and CPU fallbacks.
 */
const CODEC_EFFICIENCY: Readonly<Record<string, number>> = {
  av1: 0.65,
  av1_vaapi: 0.65,
  hevc: 0.75,
  h265: 0.75,
  hevc_vaapi: 0.75,
  vp9: 0.75,
  h264: 1.0,
  avc1: 1.0,
  h264_vaapi: 1.0,
  libx264: 1.0,
  vp8: 1.35,
  mpeg4: 1.35,
  mpeg2video: 1.35,
  mjpeg: 1.35
}

/** Mezzanine/lossless inputs vastly exceed delivery bitrates and should not cap exports. */
const UNCAPPED_SOURCE_CODECS = new Set(['prores', 'dnxhd', 'ffv1', 'utvideo', 'rawvideo', 'huffyuv', 'magicyuv'])

export const DEFAULT_PROBE_H264_BPS = 5_000_000
const MIN_BITRATE_BPS = 500_000
const MAX_H264_TARGET_BPS = 100_000_000
const MIN_TRUSTED_SOURCE_BPS = 100_000
const AUDIO_ALLOWANCE_BPS = 192_000

/** Strips source container metadata and chapter markers from exported MP4 files. */
export const STRIP_METADATA_ARGS = ['-map_metadata:g', '-1', '-map_metadata:s', '-1', '-map_chapters', '-1'] as const

export type VaapiVideoCodec = 'av1_vaapi' | 'hevc_vaapi' | 'h264_vaapi'
export type ExportVideoCodec = VaapiVideoCodec | 'libx264'

export interface BitrateProfile {
  targetKbps: number
  maxrateKbps: number
  bufsizeKbps: number
}

export const FFMPEG_MUX_MIN_STALL_MS = 10 * 60_000
const MAX_MUX_STALL_LIMIT_MS = 60 * 60_000
const MUX_MS_PER_GIB = 20_000

export function stallLimitForBytes(bytes: number): number {
  const estimated = Math.ceil(bytes / (1024 ** 3)) * MUX_MS_PER_GIB + 60_000
  return Math.min(MAX_MUX_STALL_LIMIT_MS, Math.max(FFMPEG_MUX_MIN_STALL_MS, estimated))
}

/** Bounded size-based stall deadline for final `+faststart` MP4 relocation (~20 s/GiB on HDD, floor 10 min, cap 60 min). */
export async function muxStallLimitMs(filePaths: readonly string[]): Promise<number> {
  let bytes = 0
  for (const file of filePaths) {
    bytes += await stat(file).then((info) => info.size, () => 0)
  }
  return stallLimitForBytes(bytes)
}

/** Builds final MP4 remux args combining an encoded video file and AAC audio file without re-encoding. */
export function muxVideoAudioArgs(video: string, audio: string, output: string): string[] {
  return [
    '-hide_banner', '-y', '-i', video, '-i', audio, '-map', '0:v:0', '-map', '1:a:0',
    '-c', 'copy', ...STRIP_METADATA_ARGS, '-movflags', '+faststart',
    '-progress', 'pipe:1', '-nostats', output
  ]
}

/** Multiplier relative to YouTube's 30 fps baseline (60 fps is exactly 1.5x at every tier). */
function frameRateFactor(fps: number): number {
  if (!Number.isFinite(fps) || fps <= 30) return 1
  if (fps <= 60) return 1 + 0.5 * ((fps - 30) / 30)
  return 1.5 * Math.min(2, (fps / 60) ** 0.6)
}

function interpolateBase30FpsBps(pixels: number): number {
  let previous = YOUTUBE_H264_30FPS_ANCHORS[0]
  if (!previous) return DEFAULT_PROBE_H264_BPS
  if (pixels <= previous[0]) return Math.max(MIN_BITRATE_BPS, previous[1] * (pixels / previous[0]))
  for (const current of YOUTUBE_H264_30FPS_ANCHORS.slice(1)) {
    if (pixels <= current[0]) {
      const ratio = (pixels - previous[0]) / (current[0] - previous[0])
      return previous[1] + (current[1] - previous[1]) * ratio
    }
    previous = current
  }
  return Math.min(MAX_H264_TARGET_BPS, previous[1] * (pixels / previous[0]) ** 0.85)
}

/** Returns YouTube's SDR H.264 target bitrate (bps) for an output canvas. */
export function youtubeH264BitrateBps(canvas: Pick<ProjectCanvas, 'width' | 'height' | 'fps'> | undefined): number {
  if (!canvas) return DEFAULT_PROBE_H264_BPS
  const pixels = canvas.width * canvas.height
  if (!Number.isFinite(pixels) || pixels <= 0) return DEFAULT_PROBE_H264_BPS
  const target = interpolateBase30FpsBps(pixels) * frameRateFactor(canvas.fps)
  return Math.round(Math.min(MAX_H264_TARGET_BPS, Math.max(MIN_BITRATE_BPS, target)))
}

export function codecEfficiency(codec: string): number {
  const key = codec.trim().toLowerCase()
  return Object.hasOwn(CODEC_EFFICIENCY, key) ? (CODEC_EFFICIENCY[key] ?? 1) : 1
}

function normalizedCodec(codec: string): string {
  return codec.trim().toLowerCase()
}

function estimatedSourceVideoBps(source: MediaMetadata): number | undefined {
  if (!Number.isFinite(source.size) || source.size <= 1024) return undefined
  if (!Number.isFinite(source.duration) || source.duration <= 0.1) return undefined
  const totalBps = (source.size * 8) / source.duration
  const audioBps = source.hasAudio ? Math.min(AUDIO_ALLOWANCE_BPS, totalBps * 0.25) : 0
  const videoBps = totalBps - audioBps
  return Number.isFinite(videoBps) && videoBps >= MIN_TRUSTED_SOURCE_BPS ? videoBps : undefined
}

/**
 * Estimates a source's H.264-equivalent video bitrate from container size and duration.
 * Returns `Infinity` for mezzanine codecs and `undefined` when metadata is missing or synthetic.
 */
function sourceH264EquivalentBps(
  source: MediaMetadata,
  outputTargetBps: number,
  upscaled: boolean
): number | undefined {
  const codec = normalizedCodec(source.videoCodec)
  if (UNCAPPED_SOURCE_CODECS.has(codec)) return Infinity
  const videoBps = estimatedSourceVideoBps(source)
  if (videoBps === undefined) return undefined
  const equivalentBps = videoBps / codecEfficiency(codec)
  if (!upscaled || source.width <= 0 || source.height <= 0) return equivalentBps
  // AI upscaling synthesizes genuine spatial/temporal detail; preserve the source's
  // quality tier proportionally to the output-vs-source YouTube bitrate ratio.
  const sourceTierBps = youtubeH264BitrateBps({ width: source.width, height: source.height, fps: source.fps })
  return equivalentBps * Math.max(1, outputTargetBps / sourceTierBps)
}

function referencedSources(request: ExportRequest): MediaMetadata[] {
  if (request.segments.length === 0) return request.sources.map((source) => source.metadata)
  const usedIds = new Set(request.segments.map((segment) => segment.sourceId))
  return request.sources
    .filter((source) => usedIds.has(source.id))
    .map((source) => source.metadata)
}

/**
 * Computes the export's canonical H.264-equivalent target bitrate (bps):
 * YouTube's sweet spot for the output canvas, capped so we never inflate
 * bitrate above the highest-quality referenced source's codec-equivalent rate.
 */
export function exportBitrateTarget(
  request: ExportRequest,
  canvas: Pick<ProjectCanvas, 'width' | 'height' | 'fps'> = request.canvas,
  upscaled = false
): number {
  const youtubeTargetBps = youtubeH264BitrateBps(canvas)
  let sourceCeilingBps = 0
  for (const source of referencedSources(request)) {
    const equivalent = sourceH264EquivalentBps(source, youtubeTargetBps, upscaled)
    if (equivalent === undefined) continue
    if (equivalent === Infinity) return youtubeTargetBps
    sourceCeilingBps = Math.max(sourceCeilingBps, equivalent)
  }
  if (sourceCeilingBps <= 0) return youtubeTargetBps
  return Math.round(Math.max(MIN_BITRATE_BPS, Math.min(youtubeTargetBps, sourceCeilingBps)))
}

/** Converts an H.264-equivalent target (bps) into VBR target/peak/buffer rates (kbps) for a codec. */
export function bitrateProfileForCodec(codec: string, h264TargetBps: number): BitrateProfile {
  const scaledBps = h264TargetBps * codecEfficiency(codec)
  const targetKbps = Math.max(500, Math.round(scaledBps / 1000))
  return {
    targetKbps,
    // 1.25x peak keeps high-motion action crisp while bounding bitrate tightly near target.
    maxrateKbps: Math.round(targetKbps * 1.25),
    bufsizeKbps: targetKbps * 2
  }
}

/**
 * Intel Arc VAAPI supports VBR across AV1, HEVC, and H.264 (AV1 rejects QVBR).
 * VBR keeps static scenes tiny while targeting the YouTube/source-capped rate.
 */
export function vaapiBitrateArgs(codec: VaapiVideoCodec, h264TargetBps = DEFAULT_PROBE_H264_BPS): string[] {
  const { targetKbps, maxrateKbps, bufsizeKbps } = bitrateProfileForCodec(codec, h264TargetBps)
  const tuning = codec === 'av1_vaapi' ? ['-async_depth', '8', '-compression_level', '6'] : []
  return [
    '-c:v', codec, '-rc_mode', 'VBR',
    '-b:v', `${targetKbps}k`, '-maxrate', `${maxrateKbps}k`, '-bufsize', `${bufsizeKbps}k`,
    ...tuning
  ]
}

/**
 * CPU fallback stays on CRF 16 so simple scenes remain compact, adding a VBV
 * ceiling when an export target is supplied so complex scenes match the cap.
 */
export function softwareBitrateArgs(h264TargetBps?: number): string[] {
  const base = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-threads', '4', '-pix_fmt', 'yuv420p']
  if (h264TargetBps === undefined) return base
  const { maxrateKbps, bufsizeKbps } = bitrateProfileForCodec('libx264', h264TargetBps)
  return [...base, '-maxrate', `${maxrateKbps}k`, '-bufsize', `${bufsizeKbps}k`]
}

/** Returns a shallow encoder copy specialized to `h264TargetBps` when the codec is known. */
export function withExportBitrate<T extends { output: string[]; codec?: ExportVideoCodec }>(
  encoder: T,
  h264TargetBps?: number
): T {
  if (h264TargetBps === undefined || !encoder.codec) return encoder
  const output = encoder.codec === 'libx264'
    ? softwareBitrateArgs(h264TargetBps)
    : vaapiBitrateArgs(encoder.codec, h264TargetBps)
  return { ...encoder, output }
}
