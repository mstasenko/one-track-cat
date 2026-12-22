import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultAvatarSettings } from '../avatar-types'
import type { ExportRequest, Overlay } from '../types'
import { buildHybridVaapiFilterGraph, canUseHybridVaapiGraph, HYBRID_VAAPI_DECODE_ARGS } from './vaapi-filter-graph'

const fsMocks = vi.hoisted(() => ({
  mkdir: vi.fn(), mkdtemp: vi.fn(), rename: vi.fn(), rm: vi.fn(),
  stat: vi.fn(), statfs: vi.fn(), writeFile: vi.fn()
}))
const encoderMocks = vi.hoisted(() => ({
  exportEncoders: vi.fn(),
  softwareEncoder: vi.fn(),
  integratedDecodeDevice: vi.fn(),
  probeVaapiSurfaceDecode: vi.fn()
}))
const jobMocks = vi.hoisted(() => ({ run: vi.fn() }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  const replacement = { ...actual, ...fsMocks }
  return { ...replacement, default: replacement }
})
vi.mock('./export-encoder', () => encoderMocks)
vi.mock('./intel-device', () => ({ restrictedIntelRenderNode: vi.fn().mockResolvedValue(undefined) }))
vi.mock('./face-preview-cache', () => ({ tryReuseFacePreview: vi.fn().mockResolvedValue(false) }))
vi.mock('./jobs', () => ({ jobs: jobMocks }))
vi.mock('./binaries', () => ({ ffmpegPath: () => '/usr/bin/ffmpeg' }))

import { exportVideo } from './exporter'

function baseRequest(overrides: Partial<ExportRequest> = {}): ExportRequest {
  return {
    canvas: { width: 2560, height: 1440, fps: 60, fit: 'contain' },
    sources: [{
      id: 's1',
      metadata: {
        path: '/input.mp4', name: 'input.mp4', size: 100_000_000, modifiedAt: 1,
        duration: 30, width: 2560, height: 1440, fps: 60, videoCodec: 'av1', hasAudio: true
      }
    }],
    segments: [{ id: 'seg1', sourceId: 's1', sourceStart: 0, sourceEnd: 30 }],
    overlays: [],
    outputPath: '/exports/out.mp4',
    ...overrides
  }
}

const vaapiArc = {
  executable: '/usr/bin/ffmpeg',
  devicePath: '/dev/dri/renderD130',
  input: ['-init_hw_device', 'vaapi=enc:/dev/dri/renderD130', '-filter_hw_device', 'enc'],
  filterSuffix: 'format=nv12,hwupload[hardwarev]',
  videoLabel: () => 'hardwarev',
  output: ['-c:v', 'av1_vaapi', '-rc_mode', 'VBR', '-b:v', '15600k'],
  codec: 'av1_vaapi' as const,
  hardwareLabel: 'dGPU' as const
}

beforeEach(() => {
  vi.clearAllMocks()
  fsMocks.mkdir.mockResolvedValue(undefined)
  fsMocks.mkdtemp.mockResolvedValue('/exports/.otc-export-vaapi')
  fsMocks.statfs.mockResolvedValue({ bavail: 100_000_000_000, bsize: 1 })
  fsMocks.stat.mockResolvedValue({ dev: 1 })
  fsMocks.rename.mockResolvedValue(undefined)
  fsMocks.rm.mockResolvedValue(undefined)
  fsMocks.writeFile.mockResolvedValue(undefined)
  encoderMocks.exportEncoders.mockResolvedValue([vaapiArc])
  encoderMocks.integratedDecodeDevice.mockResolvedValue(undefined)
  encoderMocks.probeVaapiSurfaceDecode.mockResolvedValue(true)
  encoderMocks.softwareEncoder.mockReturnValue({
    executable: '/usr/bin/ffmpeg', input: [], filterSuffix: '', videoLabel: (l: string) => l, output: ['-c:v', 'libx264'], codec: 'libx264', hardwareLabel: 'CPU'
  })
  jobMocks.run.mockResolvedValue(undefined)
})

describe('hybrid VAAPI filter graph', () => {
  it('checks eligibility strictly for VAAPI-safe timelines and overlays', () => {
    expect(canUseHybridVaapiGraph(baseRequest())).toBe(true)
    // Exact-geometry Shorts without camera tracking stay eligible; tracked or mismatched Shorts fall back.
    const meta = baseRequest().sources[0]?.metadata
    if (!meta) throw new Error('missing test source metadata')
    const shortReq = baseRequest({
      canvas: { width: 1080, height: 1920, fps: 60, fit: 'cover' },
      sources: [{ id: 's1', metadata: { ...meta, width: 1080, height: 1920 } }]
    })
    expect(canUseHybridVaapiGraph(shortReq)).toBe(true)
    expect(canUseHybridVaapiGraph({ ...shortReq, shortFramePoints: [{ id: 'p1', time: 0, position: 0.5 }] })).toBe(false)
    expect(canUseHybridVaapiGraph({ ...shortReq, sources: [{ id: 's1', metadata: { ...meta, width: 720, height: 1280 } }] })).toBe(true)
    expect(canUseHybridVaapiGraph({ ...shortReq, sources: [{ id: 's1', metadata: { ...meta, width: 1082, height: 1920 } }] })).toBe(false)
    expect(canUseHybridVaapiGraph(baseRequest({ canvas: { width: 1080, height: 1920, fps: 60, fit: 'cover' } }))).toBe(false)
    expect(canUseHybridVaapiGraph(baseRequest({ focusZooms: [{ id: 'z', start: 0, duration: 1, zoom: 2, focusX: 0.5, focusY: 0.5 }] }))).toBe(false)
    expect(canUseHybridVaapiGraph(baseRequest({ videoTransitions: [{ id: 'v', start: 1, duration: 1, into: { effect: 'fade', duration: 0.5 } }] }))).toBe(false)
    expect(canUseHybridVaapiGraph(baseRequest({ segments: [{ kind: 'freeze', id: 'f', sourceId: 's1', sourceTime: 1, duration: 2 }] }))).toBe(false)
    expect(canUseHybridVaapiGraph(baseRequest({
      segments: [
        { id: 'a', sourceId: 's1', sourceStart: 0, sourceEnd: 5 },
        { id: 'b', sourceId: 's1', sourceStart: 6, sourceEnd: 10, transition: { effect: 'dissolve', duration: 0.5 } }
      ]
    }))).toBe(true)
    expect(canUseHybridVaapiGraph(baseRequest({
      segments: [
        { id: 'a', sourceId: 's1', sourceStart: 0, sourceEnd: 5 },
        { id: 'b', sourceId: 's1', sourceStart: 6, sourceEnd: 10, transition: { effect: 'fade', duration: 0.5 } }
      ]
    }))).toBe(true)
    // Same aspect scales cleanly on GPU; mismatched aspect falls back to CPU graph.
    const sameAspect = baseRequest({ sources: [{ id: 's1', metadata: { ...meta, width: 1920, height: 1080 } }] })
    expect(canUseHybridVaapiGraph(sameAspect)).toBe(true)
    const mismatched = baseRequest({ sources: [{ id: 's1', metadata: { ...meta, width: 1440, height: 1080 } }] })
    expect(canUseHybridVaapiGraph(mismatched)).toBe(false)
    // Pop/bounce/shake fall back to CPU; none/fade stay eligible.
    const textPop: Overlay = {
      id: 't', type: 'text', name: 'T', start: 0, duration: 2, zIndex: 1, x: 0.1, y: 0.1, width: 0.3, height: 0.2,
      opacity: 1, text: 'Hi', fontFamily: 'sans-serif', fontSize: 24, color: '#fff', outlineColor: '#000',
      outlineWidth: 1, shadow: false, align: 'left', animation: 'pop'
    }
    expect(canUseHybridVaapiGraph(baseRequest({ overlays: [textPop] }))).toBe(false)
    expect(canUseHybridVaapiGraph(baseRequest({ overlays: [{ ...textPop, animation: 'fade' }] }))).toBe(true)
  })

  it('keeps single-clip bodies on VAAPI and downloads only short transition handles', () => {
    const meta = baseRequest().sources[0]?.metadata
    if (!meta) throw new Error('missing test source metadata')
    const single = buildHybridVaapiFilterGraph(baseRequest(), [])
    expect(single.graph).not.toContain('hwdownload')
    expect(single.graph).not.toContain('hwupload')
    expect(single.videoLabel).toBe('basev')

    const withScaledSource = buildHybridVaapiFilterGraph(baseRequest({
      sources: [{ id: 's1', metadata: { ...meta, width: 1920, height: 1080 } }]
    }), [])
    expect(withScaledSource.graph).toContain('scale_vaapi=w=2560:h=1440:format=nv12')

    const multi = baseRequest({
      sources: [
        { id: 's1', metadata: { ...meta, duration: 12 } },
        { id: 's2', metadata: { ...meta, duration: 12 } }
      ],
      segments: [
        { id: 'a', sourceId: 's1', sourceStart: 0, sourceEnd: 10 },
        { id: 'b', sourceId: 's2', sourceStart: 0, sourceEnd: 10, transition: { effect: 'fade', duration: 0.5 } }
      ]
    })
    const multiGraph = buildHybridVaapiFilterGraph(multi, [])
    // Only [outgoing] and [incomingHead] download; [prefix] and [incomingRemainder] stay on GPU.
    expect(multiGraph.graph.match(/hwdownload,format=nv12,format=yuv420p/g)).toHaveLength(2)
    expect(multiGraph.graph.match(/format=nv12,hwupload/g)).toHaveLength(1)
    expect(multiGraph.graph).toContain('[vprefix1trimmed][vmixed1][vremainder1trimmed]concat=n=3:v=1:a=0[vjoin1]')

    const dissolve = buildHybridVaapiFilterGraph({
      ...multi,
      segments: [
        { id: 'a', sourceId: 's1', sourceStart: 0, sourceEnd: 10 },
        { id: 'b', sourceId: 's2', sourceStart: 0, sourceEnd: 10, transition: { effect: 'dissolve', duration: 0.5 } }
      ]
    }, [])
    expect(dissolve.graph).toContain('blend@vfade1=')
    expect(dissolve.graph).toContain('gblur@vdissolve1=sigma=0:sigmaV=0:steps=2')
    expect(dissolve.graph.match(/hwdownload,format=nv12,format=yuv420p/g)).toHaveLength(2)
    expect(dissolve.graph.match(/format=nv12,hwupload/g)).toHaveLength(1)
  })

  it('uploads static text/image once before clone and composites overlays with overlay_vaapi pass/no-repeatlast', () => {
    const textStatic: Overlay = {
      id: 't1', type: 'text', name: 'T1', start: 2, duration: 4, zIndex: 1, x: 0.1, y: 0.1, width: 0.2, height: 0.1,
      opacity: 1, text: 'Hi', fontFamily: 'sans-serif', fontSize: 24, color: '#fff', outlineColor: '#000',
      outlineWidth: 1, shadow: false, align: 'left',
      renderedTextBitmap: { dataUrl: 'data:image/png;base64,', x: 40, y: 50, anchorX: 60, anchorY: 60 }
    }
    const imgStatic: Overlay = {
      id: 'i1', type: 'image', name: 'I1', path: '/logo.png', start: 3, duration: 5, zIndex: 2, x: 0.2, y: 0.2,
      width: 0.2, height: 0.2, opacity: 0.8
    }
    const imgFade: Overlay = { ...imgStatic, id: 'i2', start: 4, zIndex: 3, animation: 'fade' }
    const imgShortFade: Overlay = { ...imgStatic, id: 'i3', start: 4, duration: 0.6, zIndex: 5, animation: 'fade' }
    const avatar: Overlay = {
      id: 'a1', type: 'avatar', name: 'Cat', path: '/cat.jpg', renderedVideoPath: '/cat.webm',
      start: 1, duration: 6, zIndex: 4, x: 0.6, y: 0.5, width: 0.3, height: 0.38, opacity: 1,
      avatar: { ...defaultAvatarSettings, desk: 'none', speechMode: 'standard' }
    }
    const { graph, videoLabel } = buildHybridVaapiFilterGraph(baseRequest({ overlays: [textStatic, imgStatic, imgFade, imgShortFade, avatar] }), [
      { overlay: textStatic, index: 1 },
      { overlay: imgStatic, index: 2 },
      { overlay: imgFade, index: 3 },
      { overlay: imgShortFade, index: 5 },
      { overlay: avatar, index: 4 }
    ])
    expect(videoLabel).toBe('vout4')
    expect(graph).toContain('[1:v:0]format=rgba,null,settb=AVTB,hwupload,tpad=stop_mode=clone:stop_duration=4.000000,trim=duration=4.000000,setpts=PTS-STARTPTS+2.000000/TB[ov0]')
    expect(graph).toContain('settb=AVTB,hwupload,tpad=stop_mode=clone:stop_duration=5.000000,trim=duration=5.000000,setpts=PTS-STARTPTS+3.000000/TB[ov1]')
    // Long faded image splits into fade-in, 1-frame GPU-cloned hold, and fade-out.
    expect(graph).toContain('split=3[hin2][hhold2][hout2]')
    expect(graph).toContain('[hovin2][hovhold2][hovout2]concat=n=3:v=1:a=0,setpts=PTS-STARTPTS+4.000000/TB[ov2]')
    expect(graph).toContain('setpts=PTS-STARTPTS+4.000000/TB,hwupload[ov4]')
    expect(graph).toContain('[4:v:0]trim=duration=6.000000,setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=6.000000')
    expect(graph.match(/overlay_vaapi=x=\d+:y=\d+:eof_action=pass:repeatlast=0/g)).toHaveLength(5)

    // Expanded Light Wings avatar exceeding 1.0×1.0 must stay contain-scaled instead of full-screen cover.
    const wingedAvatar: Overlay = {
      ...avatar, id: 'a2', x: -0.252, y: -0.144, width: 1.104, height: 1.044,
      avatar: { ...defaultAvatarSettings, neckwear: 'angel-light-wings', speechMode: 'standard' }
    }
    const winged = buildHybridVaapiFilterGraph(baseRequest({ overlays: [wingedAvatar] }), [{ overlay: wingedAvatar, index: 1 }])
    expect(winged.graph).not.toContain('force_original_aspect_ratio=increase')
    expect(winged.graph).toContain('force_original_aspect_ratio=decrease')
    expect(winged.graph).toContain('overlay_vaapi=x=-645:y=-207:eof_action=pass:repeatlast=0')
  })

  it('attempts hybrid VAAPI first and falls back to software filters on non-cancellation failure', async () => {
    await exportVideo(baseRequest())
    expect(jobMocks.run).toHaveBeenCalledTimes(1)
    const firstArgs = jobMocks.run.mock.calls[0]?.[1] as string[]
    expect(firstArgs).toEqual(expect.arrayContaining(['-init_hw_device', 'vaapi=enc:/dev/dri/renderD130', '-filter_hw_device', 'enc', ...HYBRID_VAAPI_DECODE_ARGS]))
    expect(firstArgs).toContain('[basev]')
    expect(encoderMocks.integratedDecodeDevice).not.toHaveBeenCalled()

    jobMocks.run.mockReset()
    jobMocks.run.mockRejectedValueOnce(new Error('overlay_vaapi unsupported')).mockResolvedValueOnce(undefined)
    await exportVideo(baseRequest())
    expect(jobMocks.run).toHaveBeenCalledTimes(2)
    expect(encoderMocks.integratedDecodeDevice).toHaveBeenCalledTimes(1)
    expect(fsMocks.rm).toHaveBeenCalledWith(expect.stringMatching(/\.otc\.mp4$/), { force: true })

    jobMocks.run.mockReset()
    jobMocks.run.mockRejectedValueOnce(new Error('Job cancelled'))
    await expect(exportVideo(baseRequest())).rejects.toThrow('Job cancelled')
    expect(jobMocks.run).toHaveBeenCalledTimes(1)
  })
})
