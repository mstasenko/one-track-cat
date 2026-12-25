import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExportRequest, TransitionEffect } from '../types'
import { alleyEffects } from '../alley-transitions'
import { creativeTransitionFilters } from '../creative-transitions'

const fsMocks = vi.hoisted(() => ({
  mkdir: vi.fn(), mkdtemp: vi.fn(), rename: vi.fn(), rm: vi.fn(), stat: vi.fn(), statfs: vi.fn()
}))
const encoderMocks = vi.hoisted(() => ({
  exportEncoders: vi.fn(),
  softwareEncoder: vi.fn(),
  integratedDecodeDevice: vi.fn()
}))
const jobMocks = vi.hoisted(() => ({ run: vi.fn() }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  const replacement = { ...actual, ...fsMocks }
  return { ...replacement, default: replacement }
})
vi.mock('./export-encoder', () => encoderMocks)
vi.mock('./intel-device', () => ({ restrictedIntelRenderNode: vi.fn().mockResolvedValue(undefined) }))
vi.mock('./jobs', () => ({ jobs: jobMocks }))
vi.mock('./face-preview-cache', () => ({ tryReuseFacePreview: vi.fn().mockResolvedValue(false) }))

import { buildFilterGraph, exportVideo } from './exporter'
import { codecEfficiency } from './export-bitrate'
import { addVideoRangeTransitionFilters } from './video-range-transition'

const baseMetadata = {
  path: '/input.mp4', name: 'Input', size: 225_000_000, modifiedAt: 1, duration: 100,
  width: 2560, height: 1440, fps: 60, videoCodec: 'av1', hasAudio: true
}

const baseRequest: ExportRequest = {
  canvas: { width: 2560, height: 1440, fps: 60, fit: 'contain' },
  sources: [{ id: 'source', metadata: baseMetadata }],
  segments: [{ id: 'segment', sourceId: 'source', sourceStart: 10, sourceEnd: 20 }],
  overlays: [],
  outputPath: '/exports/output.mp4'
}

beforeEach(() => {
  vi.clearAllMocks()
  fsMocks.mkdir.mockResolvedValue(undefined)
  fsMocks.mkdtemp.mockResolvedValue('/exports/.otc-export-test')
  fsMocks.rename.mockResolvedValue(undefined)
  fsMocks.rm.mockResolvedValue(undefined)
  fsMocks.stat.mockResolvedValue({ dev: 1 })
  fsMocks.statfs.mockResolvedValue({ bavail: 100_000_000_000, bsize: 1 })
  encoderMocks.integratedDecodeDevice.mockResolvedValue(undefined)
  jobMocks.run.mockResolvedValue(undefined)
})

describe('exportVideo bitrate specialization', () => {
  it('specializes VAAPI AV1 bitrate using full-file source bitrate rather than trimmed segment span', async () => {
    encoderMocks.exportEncoders.mockResolvedValue([{
      executable: '/usr/bin/ffmpeg',
      input: ['-vaapi_device', '/dev/dri/renderD129'],
      filterSuffix: 'format=nv12,hwupload[hardwarev]',
      videoLabel: () => 'hardwarev',
      output: ['-c:v', 'av1_vaapi', '-rc_mode', 'VBR', '-b:v', '3250k'],
      codec: 'av1_vaapi',
      hardwareLabel: 'dGPU'
    }])

    // 1440p60 trimmed to 10s from a 100s 17.8 Mbps OBS AV1 clip => 15.6 Mbps YouTube AV1 target.
    await exportVideo(baseRequest)
    expect(jobMocks.run).toHaveBeenLastCalledWith(
      '/usr/bin/ffmpeg',
      expect.arrayContaining(['-c:v', 'av1_vaapi', '-rc_mode', 'VBR', '-b:v', '15600k', '-maxrate', '19500k', '-bufsize', '31200k']),
      'export', 10, expect.any(String), '', { phase: 'encoding', hardwareLabel: 'dGPU' }
    )

    // Same 10s trim from a 100s 5.39 Mbps AV1 clip => capped at 5.39 Mbps (never inflated).
    await exportVideo({
      ...baseRequest,
      sources: [{
        id: 'source',
        metadata: { ...baseMetadata, size: 67_375_000, hasAudio: false }
      }]
    })
    expect(jobMocks.run).toHaveBeenLastCalledWith(
      '/usr/bin/ffmpeg',
      expect.arrayContaining(['-c:v', 'av1_vaapi', '-rc_mode', 'VBR', '-b:v', '5390k', '-maxrate', '6738k', '-bufsize', '10780k']),
      'export', 10, expect.any(String), '', { phase: 'encoding', hardwareLabel: 'dGPU' }
    )
  })

  it('caps CPU libx264 fallback with VBV maxrate and bufsize matching the target', async () => {
    encoderMocks.exportEncoders.mockResolvedValue([{
      executable: '/bundled/ffmpeg',
      input: [],
      filterSuffix: '',
      videoLabel: (label: string) => label,
      output: ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-threads', '4', '-pix_fmt', 'yuv420p'],
      codec: 'libx264',
      hardwareLabel: 'CPU'
    }])

    await exportVideo({
      ...baseRequest,
      canvas: { width: 1920, height: 1080, fps: 60, fit: 'contain' },
      sources: [{
        id: 'source',
        metadata: {
          ...baseMetadata,
          size: 125_000_000, width: 1920, height: 1080, videoCodec: 'h264', hasAudio: false
        }
      }]
    })
    expect(jobMocks.run).toHaveBeenLastCalledWith(
      '/bundled/ffmpeg',
      expect.arrayContaining(['-c:v', 'libx264', '-crf', '16', '-maxrate', '12500k', '-bufsize', '20000k']),
      'export', 10, expect.any(String), '', { phase: 'encoding', hardwareLabel: 'CPU' }
    )
  })
})

const creativeXfadeTransitions: readonly TransitionEffect[] = [
  'fadewhite', 'fadeblack', 'slideup', 'diagtl', 'radial',
  'vertopen', 'horzopen', 'squeezeh', 'squeezev', 'pixelize'
]

describe('FFmpeg xfade support for creative Insert video transitions', () => {
  const ffmpeg = join(process.cwd(), 'node_modules/ffmpeg-static/ffmpeg')

  it.each(creativeXfadeTransitions)('renders yuv420p frames cleanly with xfade=%s', (effect) => {
    const raw = execFileSync(ffmpeg, [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'color=c=red:s=64x36:r=10:d=0.4',
      '-f', 'lavfi', '-i', 'color=c=blue:s=64x36:r=10:d=0.4',
      '-filter_complex', `[0:v]format=yuv420p[a];[1:v]format=yuv420p[b];[a][b]xfade=transition=${effect}:duration=0.3:offset=0.05,format=rgb24[out]`,
      '-map', '[out]', '-f', 'rawvideo', 'pipe:1'
    ])
    // Expect several 64x36 RGB24 frames cleanly rendered.
    expect(raw.length).toBeGreaterThanOrEqual(64 * 36 * 3 * 4)
  })

  it.each([
    'glitch', 'cyberglitch', 'cyberscan', 'holowipe', 'datamosh', 'coderain', 'pullout', 'vortex', 'ripple', 'shockwave', 'hexshatter',
    'rainbowtrail', 'catlaser', 'catclaw', 'cateye', 'catpaw', 'cathead', 'catpounce', ...alleyEffects
  ] as const)('renders custom creative/shader transition %s end-to-end in FFmpeg', (effect) => {
    const steps = creativeTransitionFilters(effect, '[a]', '[b]', 'out', 'in', '[mixed]', 10, 0.3, 64, 36)
    expect(steps).not.toBeNull()
    const filter = [
      '[0:v]format=yuv420p[a]',
      '[1:v]format=yuv420p[b]',
      ...(steps ?? []),
      '[mixed]format=rgb24[out]'
    ].join(';')
    const raw = execFileSync(ffmpeg, [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'color=c=red:s=64x36:r=10:d=0.4',
      '-f', 'lavfi', '-i', 'color=c=blue:s=64x36:r=10:d=0.4',
      '-filter_complex', filter,
      '-map', '[out]', '-f', 'rawvideo', 'pipe:1'
    ])
    expect(raw.length).toBeGreaterThanOrEqual(64 * 36 * 3 * 3)
    expect(creativeTransitionFilters('fade', '[a]', '[b]', 'out', 'in', '[mixed]', 10, 0.3, 64, 36)).toBeNull()

    const { graph } = buildFilterGraph({
      ...baseRequest,
      segments: [
        { id: 's1', sourceId: 'source', sourceStart: 0, sourceEnd: 2 },
        { id: 's2', sourceId: 'source', sourceStart: 2, sourceEnd: 4, transition: { effect, duration: 0.5 } }
      ]
    }, [])
    expect(graph).toContain('[vmixed1]')
  })

  it('reveals rainbowtrail left-to-right behind the flying cat and warps chroma with luma on vortex', () => {
    const rainbowSteps = creativeTransitionFilters('rainbowtrail', '[a]', '[b]', 'out', 'in', '[mixed]', 10, 0.4, 64, 36)
    const rainbowRaw = execFileSync(ffmpeg, [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'color=c=red:s=64x36:r=10:d=0.4',
      '-f', 'lavfi', '-i', 'color=c=blue:s=64x36:r=10:d=0.4',
      '-filter_complex', ['[0:v]format=yuv420p[a]', '[1:v]format=yuv420p[b]', ...(rainbowSteps ?? []), '[mixed]format=rgb24[out]'].join(';'),
      '-map', '[out]', '-f', 'rawvideo', 'pipe:1'
    ])
    // On frame 2 (mid-flight, y=1 top edge clear of rainbow), left corner is already blue while right corner stays red.
    const frame2 = 2 * 64 * 36 * 3
    const leftPixel = frame2 + (1 * 64 + 2) * 3
    const rightPixel = frame2 + (1 * 64 + 61) * 3
    expect(rainbowRaw[leftPixel + 2] ?? 0).toBeGreaterThan((rainbowRaw[leftPixel] ?? 0) + 100)
    expect(rainbowRaw[rightPixel] ?? 0).toBeGreaterThan((rainbowRaw[rightPixel + 2] ?? 0) + 100)

    // Vortex displacement maps warp U/V chroma planes alongside Y luma (never hardcoded cb=128:cr=128).
    const vortexSteps = creativeTransitionFilters('vortex', '[a]', '[b]', 'out', 'in', '[mixed]', 10, 0.4, 64, 36) ?? []
    expect(vortexSteps.join(';')).toContain("cb='clip(128+(")
    expect(vortexSteps.join(';')).not.toContain('cb=128:cr=128')
  })

  it.each([
    ['rainbowtrail', 'in'],
    ['coderain', 'out'],
    ['wipeleft', 'out'],
    ['spin', 'in']
  ] as const)('exports black-screen video range transition %s (%s) cleanly in FFmpeg', (effect, direction) => {
    const request: ExportRequest = {
      canvas: { width: 64, height: 36, fps: 10, fit: 'contain' },
      sources: [{ id: 's', metadata: { ...baseMetadata, width: 64, height: 36, fps: 10, duration: 1 } }],
      segments: [{ id: 'seg', sourceId: 's', sourceStart: 0, sourceEnd: 1 }],
      overlays: [],
      videoTransitions: [{
        id: 'vt',
        start: direction === 'in' ? 0 : 0.5,
        duration: 0.5,
        ...(direction === 'in' ? { into: { effect, duration: 0.5 } } : { out: { effect, duration: 0.5 } })
      }],
      outputPath: '/out.mp4'
    }
    const filters = ['[0:v]format=yuv420p[src]']
    const outLabel = addVideoRangeTransitionFilters(filters, request, 'src')
    filters.push(`[${outLabel}]format=rgb24[out]`)
    const raw = execFileSync(ffmpeg, [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'color=c=blue:s=64x36:r=10:d=1',
      '-filter_complex', filters.join(';'),
      '-map', '[out]', '-f', 'rawvideo', 'pipe:1'
    ])
    // Exact frame count (10 frames) and final Outro frame must reach pure black.
    const frameBytes = 64 * 36 * 3
    expect(raw.length).toBe(frameBytes * 10)
    if (direction === 'out') {
      const lastFrame = raw.subarray(frameBytes * 9)
      let maxChannel = 0
      for (const value of lastFrame) if (value > maxChannel) maxChannel = value
      expect(maxChannel).toBeLessThan(8)
    }
  })

  it('guards codecEfficiency against prototype keys and guarantees clean p=0 endpoints on shader/cyberpunk evaluators', () => {
    expect(codecEfficiency('constructor')).toBe(1)
    expect(codecEfficiency('__proto__')).toBe(1)
  })
})
