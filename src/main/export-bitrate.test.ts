import { describe, expect, it } from 'vitest'
import type { ExportRequest, MediaMetadata } from '../types'
import {
  bitrateProfileForCodec,
  codecEfficiency,
  DEFAULT_PROBE_H264_BPS,
  exportBitrateTarget,
  muxVideoAudioArgs,
  softwareBitrateArgs,
  vaapiBitrateArgs,
  withExportBitrate,
  youtubeH264BitrateBps
} from './export-bitrate'

function makeSource(overrides: Partial<MediaMetadata> = {}): MediaMetadata {
  return {
    path: '/video/source.mp4',
    name: 'source.mp4',
    size: 100_000_000,
    modifiedAt: 1,
    duration: 40,
    width: 2560,
    height: 1440,
    fps: 60,
    videoCodec: 'av1',
    hasAudio: true,
    ...overrides
  }
}

function makeRequest(overrides: Partial<ExportRequest> = {}): ExportRequest {
  const source = makeSource()
  return {
    canvas: { width: 2560, height: 1440, fps: 60, fit: 'contain' },
    sources: [{ id: 'src-1', metadata: source }],
    segments: [{ id: 'seg-1', sourceId: 'src-1', sourceStart: 0, sourceEnd: 10 }],
    overlays: [],
    outputPath: '/out/final.mp4',
    ...overrides
  }
}

describe('YouTube bitrate sweet-spot model', () => {
  it.each([
    ['720p30', { width: 1280, height: 720, fps: 30 }, 5_000_000],
    ['720p60', { width: 1280, height: 720, fps: 60 }, 7_500_000],
    ['1080p30', { width: 1920, height: 1080, fps: 30 }, 8_000_000],
    ['1080p60', { width: 1920, height: 1080, fps: 60 }, 12_000_000],
    ['1080x1920 Short 60fps', { width: 1080, height: 1920, fps: 60 }, 12_000_000],
    ['1440p30', { width: 2560, height: 1440, fps: 30 }, 16_000_000],
    ['1440p60', { width: 2560, height: 1440, fps: 60 }, 24_000_000],
    ['1440x2560 Short 60fps', { width: 1440, height: 2560, fps: 60 }, 24_000_000],
    ['4K30', { width: 3840, height: 2160, fps: 30 }, 40_000_000],
    ['4K60', { width: 3840, height: 2160, fps: 60 }, 60_000_000],
    ['4K Short 60fps', { width: 2160, height: 3840, fps: 60 }, 60_000_000]
  ])('matches YouTube SDR H.264 anchor for %s', (_label, canvas, expectedBps) => {
    expect(youtubeH264BitrateBps(canvas)).toBe(expectedBps)
  })

  it('handles sub-360p floors, interpolated aspect ratios, >4K caps, and >60fps scaling', () => {
    expect(youtubeH264BitrateBps({ width: 64, height: 64, fps: 10 })).toBe(500_000)
    expect(youtubeH264BitrateBps({ width: 0, height: 720, fps: 30 })).toBe(DEFAULT_PROBE_H264_BPS)
    // Ultrawide 3440x1440 sits strictly between 1440p and 4K.
    const ultrawide = youtubeH264BitrateBps({ width: 3440, height: 1440, fps: 60 })
    expect(ultrawide).toBeGreaterThan(24_000_000)
    expect(ultrawide).toBeLessThan(60_000_000)
    // 48 fps sits halfway between 30 fps and 60 fps multipliers.
    expect(youtubeH264BitrateBps({ width: 1920, height: 1080, fps: 48 })).toBe(10_400_000)
    // 120 fps scales sub-linearly above 60 fps and 8K stays capped.
    expect(youtubeH264BitrateBps({ width: 1920, height: 1080, fps: 120 })).toBeGreaterThan(12_000_000)
    expect(youtubeH264BitrateBps({ width: 7680, height: 4320, fps: 60 })).toBe(100_000_000)
    expect(youtubeH264BitrateBps({ width: 1920, height: 1080, fps: Number.NaN })).toBe(8_000_000)
  })

  it('maps codec efficiencies consistently and defaults unknown codecs to H.264 baseline', () => {
    expect(codecEfficiency('AV1')).toBe(0.65)
    expect(codecEfficiency('hevc_vaapi')).toBe(0.75)
    expect(codecEfficiency('h264')).toBe(1)
    expect(codecEfficiency('vp8')).toBe(1.35)
    expect(codecEfficiency('mystery-codec')).toBe(1)
  })
})

describe('source-bitrate equivalence capping', () => {
  it('targets YouTube 1440p60 AV1 sweet spot when OBS AV1 source has headroom (17.8 Mbps)', () => {
    // 17.8 Mbps video + ~192 kbps audio over 100s => ~225 MB.
    const source = makeSource({ size: 225_000_000, duration: 100, videoCodec: 'av1', hasAudio: true })
    const targetBps = exportBitrateTarget(makeRequest({ sources: [{ id: 'src-1', metadata: source }] }))
    expect(targetBps).toBe(24_000_000)
    expect(bitrateProfileForCodec('av1_vaapi', targetBps)).toEqual({
      targetKbps: 15_600,
      maxrateKbps: 19_500,
      bufsizeKbps: 31_200
    })
  })

  it('never inflates a low-bitrate AV1 source above its source bitrate', () => {
    // ~5.39 Mbps AV1 video without audio over 100s => 67,375,000 bytes.
    const source = makeSource({ size: 67_375_000, duration: 100, videoCodec: 'av1', hasAudio: false })
    const targetBps = exportBitrateTarget(makeRequest({ sources: [{ id: 'src-1', metadata: source }] }))
    expect(bitrateProfileForCodec('av1_vaapi', targetBps).targetKbps).toBe(5_390)
  })

  it('caps AV1 output to the AV1 equivalent of an H.264 source', () => {
    // 10 Mbps H.264 1080p60 without audio => 6.5 Mbps AV1 equivalent (below 7.8 Mbps YT 1080p60 AV1).
    const source = makeSource({
      size: 125_000_000, duration: 100, width: 1920, height: 1080, fps: 60, videoCodec: 'h264', hasAudio: false
    })
    const targetBps = exportBitrateTarget(makeRequest({
      canvas: { width: 1920, height: 1080, fps: 60, fit: 'contain' },
      sources: [{ id: 'src-1', metadata: source }]
    }))
    expect(targetBps).toBe(10_000_000)
    expect(bitrateProfileForCodec('av1_vaapi', targetBps).targetKbps).toBe(6_500)
  })

  it('caps high-bitrate 4K60 sources at YouTube sweet spot instead of wasting bits', () => {
    // 50 Mbps AV1 4K60 source => capped at YouTube 4K60 AV1 sweet spot (39 Mbps).
    const source = makeSource({
      size: 625_000_000, duration: 100, width: 3840, height: 2160, fps: 60, videoCodec: 'av1', hasAudio: false
    })
    const targetBps = exportBitrateTarget(makeRequest({
      canvas: { width: 3840, height: 2160, fps: 60, fit: 'contain' },
      sources: [{ id: 'src-1', metadata: source }]
    }))
    expect(targetBps).toBe(60_000_000)
    expect(bitrateProfileForCodec('av1_vaapi', targetBps).targetKbps).toBe(39_000)
  })

  it('uses the highest-bitrate referenced source and ignores unreferenced or synthetic sources', () => {
    const low = makeSource({ size: 50_000_000, duration: 100, videoCodec: 'av1', hasAudio: false }) // 4 Mbps
    const high = makeSource({ size: 150_000_000, duration: 100, videoCodec: 'av1', hasAudio: false }) // 12 Mbps
    const unused = makeSource({ size: 500_000_000, duration: 100, videoCodec: 'av1', hasAudio: false }) // 40 Mbps
    const targetBps = exportBitrateTarget(makeRequest({
      sources: [
        { id: 'low', metadata: low },
        { id: 'high', metadata: high },
        { id: 'unused', metadata: unused }
      ],
      segments: [
        { id: 's1', sourceId: 'low', sourceStart: 0, sourceEnd: 5 },
        { id: 's2', sourceId: 'high', sourceStart: 0, sourceEnd: 5 }
      ]
    }))
    expect(bitrateProfileForCodec('av1_vaapi', targetBps).targetKbps).toBe(12_000)

    // Synthetic test fixture metadata (size: 1) falls back to pure YouTube target.
    const synthetic = makeSource({ size: 1, duration: 3 })
    expect(exportBitrateTarget(makeRequest({
      sources: [{ id: 'src-1', metadata: synthetic }],
      segments: []
    }))).toBe(24_000_000)

    // Tiny invalid duration or sub-100kbps source is also ignored cleanly.
    expect(exportBitrateTarget(makeRequest({
      sources: [{ id: 'src-1', metadata: makeSource({ size: 2000, duration: 0.05 }) }]
    }))).toBe(24_000_000)
    expect(exportBitrateTarget(makeRequest({
      sources: [{ id: 'src-1', metadata: makeSource({ size: 5000, duration: 10, hasAudio: false }) }]
    }))).toBe(24_000_000)
  })

  it('leaves mezzanine sources uncapped and scales source quality tier only during AI upscaling', () => {
    const prores = makeSource({ videoCodec: 'prores', size: 200_000_000, duration: 10 })
    expect(exportBitrateTarget(makeRequest({ sources: [{ id: 'src-1', metadata: prores }] }))).toBe(24_000_000)

    // 1080p60 12 Mbps H.264 placed on a 4K60 canvas:
    // - Without AI upscale: stays capped at 12 Mbps H.264-equiv (linear stretch adds no detail).
    // - With AI upscale: scales by 4K60/1080p60 (5x) up to 4K60 YouTube sweet spot (60 Mbps).
    const source = makeSource({
      size: 150_000_000, duration: 100, width: 1920, height: 1080, fps: 60, videoCodec: 'h264', hasAudio: false
    })
    const req = makeRequest({
      canvas: { width: 3840, height: 2160, fps: 60, fit: 'contain' },
      sources: [{ id: 'src-1', metadata: source }]
    })
    expect(exportBitrateTarget(req, req.canvas, false)).toBe(12_000_000)
    expect(exportBitrateTarget(req, req.canvas, true)).toBe(60_000_000)
  })
})

describe('encoder bitrate argument builders', () => {
  it('builds VAAPI VBR and CPU VBV flags and leaves uncoded mock encoders untouched', () => {
    expect(vaapiBitrateArgs('av1_vaapi', 24_000_000)).toEqual([
      '-c:v', 'av1_vaapi', '-rc_mode', 'VBR', '-b:v', '15600k', '-maxrate', '19500k', '-bufsize', '31200k',
      '-async_depth', '8', '-compression_level', '6'
    ])
    expect(softwareBitrateArgs()).toEqual([
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-threads', '4', '-pix_fmt', 'yuv420p'
    ])
    expect(softwareBitrateArgs(12_000_000)).toEqual([
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-threads', '4', '-pix_fmt', 'yuv420p',
      '-maxrate', '15000k', '-bufsize', '24000k'
    ])

    const mockEncoder = { output: ['-c:v', 'custom'] }
    expect(withExportBitrate(mockEncoder, 24_000_000)).toBe(mockEncoder)

    const realAv1 = { output: vaapiBitrateArgs('av1_vaapi'), codec: 'av1_vaapi' as const }
    expect(withExportBitrate(realAv1, 24_000_000).output).toEqual(vaapiBitrateArgs('av1_vaapi', 24_000_000))
    expect(withExportBitrate(realAv1, undefined)).toBe(realAv1)

    const realCpu = { output: softwareBitrateArgs(), codec: 'libx264' as const }
    expect(withExportBitrate(realCpu, 12_000_000).output).toEqual(softwareBitrateArgs(12_000_000))
  })

  it('builds consistent final remux arguments stripping metadata and chapters', () => {
    expect(muxVideoAudioArgs('/tmp/v.mp4', '/tmp/a.m4a', '/out/final.mp4')).toEqual([
      '-hide_banner', '-y', '-i', '/tmp/v.mp4', '-i', '/tmp/a.m4a', '-map', '0:v:0', '-map', '1:a:0',
      '-c', 'copy', '-map_metadata:g', '-1', '-map_metadata:s', '-1', '-map_chapters', '-1',
      '-movflags', '+faststart', '-progress', 'pipe:1', '-nostats', '/out/final.mp4'
    ])
  })
})
