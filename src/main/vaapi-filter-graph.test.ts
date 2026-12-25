import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultAvatarSettings } from '../avatar-types'
import type { ExportRequest, FocusZoomEffect, Overlay } from '../types'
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
    executable: '/usr/bin/ffmpeg', input: [], filterSuffix: '', videoLabel: (l: string) => l, output: ['-c:v', 'libx264'], codec: 'libx264',
    hardwareLabel: 'CPU'
  })
  jobMocks.run.mockResolvedValue(undefined)
})

describe('hybrid VAAPI filter graph', () => {
  it('checks eligibility strictly for VAAPI-safe timelines and overlays', () => {
    expect(canUseHybridVaapiGraph(baseRequest())).toBe(true)
    // Shorts stay on VAAPI with any source geometry and camera tracking: crop and pad run as VAAPI passes.
    const meta = baseRequest().sources[0]?.metadata
    if (!meta) throw new Error('missing test source metadata')
    const shortReq = baseRequest({
      canvas: { width: 1080, height: 1920, fps: 60, fit: 'cover' },
      sources: [{ id: 's1', metadata: { ...meta, width: 1080, height: 1920 } }]
    })
    expect(canUseHybridVaapiGraph(shortReq)).toBe(true)
    expect(canUseHybridVaapiGraph({ ...shortReq, shortFramePoints: [{ id: 'p1', time: 0, position: 0.5 }] })).toBe(true)
    expect(canUseHybridVaapiGraph({ ...shortReq, sources: [{ id: 's1', metadata: { ...meta, width: 720, height: 1280 } }] })).toBe(true)
    expect(canUseHybridVaapiGraph({ ...shortReq, sources: [{ id: 's1', metadata: { ...meta, width: 1082, height: 1920 } }] })).toBe(true)
    const landscapeShort = baseRequest({
      canvas: { width: 1080, height: 1920, fps: 60, fit: 'cover' }, shortFramePoints: [{ id: 'p1', time: 2, position: 0.2 }]
    })
    expect(canUseHybridVaapiGraph(landscapeShort)).toBe(true)
    // One VPP pass: the crop is the canvas's aspect in source pixels, which the scale_vaapi after it reads.
    expect(buildHybridVaapiFilterGraph(landscapeShort, []).graph).toContain("[0:v:0]trim=start=0.000000:end=30.000000,setpts=(PTS-STARTPTS)/1," +
      "crop=810:1440:x='(iw-ow)*(if(lt(t,2),0.5+(-0.3)*")
    expect(buildHybridVaapiFilterGraph(landscapeShort, []).graph).toContain(":y='(ih-oh)/2':exact=1,scale_vaapi=w=1080:h=1920:format=nv12,setsar=1")
    // Focus zooms stay eligible: only the zoomed frames are downloaded, and a circle's ring is uploaded while it shows.
    const zoomed = baseRequest({ focusZooms: [
      { id: 'z', start: 2, duration: 1, zoom: 2, focusX: 0.5, focusY: 0.5 },
      { id: 'c', start: 5, duration: 1, zoom: 2, focusX: 0.5, focusY: 0.5, mode: 'circle' }
    ] })
    expect(canUseHybridVaapiGraph(zoomed)).toBe(true)
    const zoomGraph = buildHybridVaapiFilterGraph(zoomed, []).graph
    expect(zoomGraph).toContain('[zsplit1]trim=start_frame=120:end_frame=180,setpts=PTS-STARTPTS,hwmap=mode=read,format=nv12,format=yuv420p,zoompan=')
    expect(zoomGraph).toContain(':fps=60,format=nv12,hwupload,setpts=PTS-STARTPTS,settb=AVTB[zseg1]')
    expect(zoomGraph).toContain('[zsplit0]trim=start_frame=0:end_frame=120,setpts=PTS-STARTPTS,settb=AVTB[zseg0]')
    expect(zoomGraph).toMatch(/,hwupload\[focusRing1\];\[camera\]\[focusRing1\]overlay_vaapi=x=\d+:y=\d+:eof_action=pass:repeatlast=0\[focusCircle1\]/)
    const focusZooms: FocusZoomEffect[] = [{ id: 'z', start: 0, duration: 30, zoom: 2, focusX: 0.5, focusY: 0.5 }]
    const wholeZoom = buildHybridVaapiFilterGraph(baseRequest({ focusZooms }), []).graph
    expect(wholeZoom).toContain('[basev]hwmap=mode=read,format=nv12,format=yuv420p,zoompan=')
    // An Intro edge runs the CPU graph's range transition on its own frames only (59-90 of 1800), moved to start there.
    const intro = baseRequest({ videoTransitions: [{ id: 'v', start: 1, duration: 1, into: { effect: 'fade', duration: 0.5 } }] })
    expect(canUseHybridVaapiGraph(intro)).toBe(true)
    const introGraph = buildHybridVaapiFilterGraph(intro, [])
    expect(introGraph.videoLabel).toBe('vranges')
    expect(introGraph.graph).toContain('[basev]split=3[vrangess0][vrangess1][vrangess2]')
    expect(introGraph.graph).toContain('[vrangess1]trim=start_frame=59:end_frame=91[vrangesw1];' +
      '[vrangesw1]setpts=PTS-STARTPTS,hwmap=mode=read,format=nv12,format=yuv420p[vranges0cpu]')
    expect(introGraph.graph).toContain('color=c=black:s=2560x1440:r=60:d=0.533333,settb=AVTB[w0vrblack0]')
    expect(introGraph.graph).toContain("enable='gt(between(t,0.016667,0.516667)")
    expect(introGraph.graph).toContain('[w0vrfade0]format=nv12,hwupload,setpts=PTS-STARTPTS[vrangesp1]')
    expect(introGraph.graph).toContain('[vrangesp0][vrangesp1][vrangesp2]concat=n=3:v=1:a=0,settb=AVTB,setpts=round(N/(60*TB))[vranges]')
    // A freeze holds one decoded surface on hardware: picked, scaled once, then cloned.
    const freeze = baseRequest({ segments: [{ kind: 'freeze', id: 'f', sourceId: 's1', sourceTime: 1, duration: 2 }] })
    expect(canUseHybridVaapiGraph(freeze)).toBe(true)
    expect(buildHybridVaapiFilterGraph(freeze, []).graph).toContain("[0:v:0]trim=start=1.000000,setpts=PTS-STARTPTS,select='eq(n,0)'," +
      'scale_vaapi=w=2560:h=1440:format=nv12,setsar=1,fps=60,tpad=stop_mode=clone:stop_duration=2.000000,trim=duration=2.000000,settb=AVTB[vseg0]')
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
    // Same aspect only scales; mismatched aspect pads (contain) or crops (cover) on the GPU.
    const sameAspect = baseRequest({ sources: [{ id: 's1', metadata: { ...meta, width: 1920, height: 1080 } }] })
    expect(canUseHybridVaapiGraph(sameAspect)).toBe(true)
    const mismatched = baseRequest({ sources: [{ id: 's1', metadata: { ...meta, width: 1440, height: 1080 } }] })
    expect(canUseHybridVaapiGraph(mismatched)).toBe(true)
    expect(buildHybridVaapiFilterGraph(mismatched, []).graph).toContain(
      'scale_vaapi=w=2560:h=1440:force_original_aspect_ratio=decrease:format=nv12,pad_vaapi=w=2560:h=1440:x=(ow-iw)/2:y=(oh-ih)/2:color=black,setsar=1'
    )
    expect(buildHybridVaapiFilterGraph({ ...mismatched, canvas: { ...mismatched.canvas, fit: 'cover' } }, []).graph).toContain(
      "setpts=(PTS-STARTPTS)/1,crop=1440:810:x='(iw-ow)/2':y='(ih-oh)/2':exact=1,scale_vaapi=w=2560:h=1440:format=nv12,setsar=1"
    )
    // Captions, images, clips and avatars move on the GPU path too.
    const textPop: Overlay = {
      id: 't', type: 'text', name: 'T', start: 0, duration: 2, zIndex: 1, x: 0.1, y: 0.1, width: 0.3, height: 0.2,
      opacity: 1, text: 'Hi', fontFamily: 'sans-serif', fontSize: 24, color: '#fff', outlineColor: '#000',
      outlineWidth: 1, shadow: false, align: 'left', animation: 'pop'
    }
    // Without its bitmap's size a caption cannot be clipped to the canvas.
    expect(canUseHybridVaapiGraph(baseRequest({ overlays: [textPop] }))).toBe(false)
    const clipPop: Overlay = {
      id: 'v', type: 'video', name: 'V', path: '/clip.mp4', start: 0, duration: 2, zIndex: 1, x: 0, y: 0, width: 0.5, height: 0.5,
      opacity: 1, animation: 'pop', loop: false, audioEnabled: false, hasAudio: false, sourceIn: 0, sourceDuration: 2, volume: 1
    }
    expect(canUseHybridVaapiGraph(baseRequest({ overlays: [clipPop] }))).toBe(true)
    // After its 17 moving frames the clip goes on unanimated: timed from its own first frame, then cut at tick 17.
    const popped = buildHybridVaapiFilterGraph(baseRequest({ overlays: [clipPop] }), [{ overlay: clipPop, index: 1 }]).graph
    expect(popped).toContain('[hstill0]trim=start=0.000000:end=2.000000,setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=2.000000')
    expect(popped).toContain('[ov0]setpts=PTS-10,fps=60:round=up,trim=start_pts=17:end_pts=120,settb=AVTB[vout0grid]')
    // The motion canvas starts on the first frame after 0.21 s, 0.023333 s into the bounce: it is placed at that time.
    const bounce: Overlay = {
      id: 'i', type: 'image', name: 'I', path: '/i.png', start: 0.21, duration: 2, zIndex: 1, x: 0.2, y: 0.2, width: 0.2, height: 0.2, opacity: 1,
      animation: 'bounce'
    }
    const thirty = baseRequest({ canvas: { width: 1280, height: 720, fps: 30, fit: 'contain' }, overlays: [bounce] })
    expect(buildHybridVaapiFilterGraph(thirty, [{ overlay: bounce, index: 1 }]).graph)
      .toMatch(/\[hcanvas0\]\[hmoving0\]overlay=x='[^']*':y='[^']*\(t\+0\.023333\)/)
    const bitmap = { dataUrl: 'data:image/png;base64,', x: 100, y: 200, anchorX: 150, anchorY: 220, width: 100, height: 40 }
    const moving = buildHybridVaapiFilterGraph(baseRequest({ overlays: [{ ...textPop, start: 1, renderedTextBitmap: bitmap }] }), [
      { overlay: { ...textPop, start: 1, renderedTextBitmap: bitmap }, index: 1 }
    ]).graph
    // The pop moves for its 0.28 s entrance (17 frames at 60 fps) on a transparent canvas, then the still holds, uploaded once.
    expect(moving).toContain('[1:v:0]split=2[hmove0][hstill0]')
    expect(moving).toContain('color=c=black@0.0:s=2560x1440:r=60:d=0.283333,format=rgba,settb=AVTB[hcanvas0]')
    expect(moving).toContain(":eval=frame:format=rgb:eof_action=pass,hwupload,setpts=PTS-STARTPTS+1.000000/TB[hmoveov0]")
    expect(moving).toContain('[hmotion0w1][hmotion0grid]overlay_vaapi=x=0:y=0:eof_action=pass:repeatlast=0,setpts=PTS-STARTPTS[hmotion0p1]')
    expect(moving).toContain('[hstill0]format=rgba,null,settb=AVTB,hwupload,tpad=stop_mode=clone:stop_duration=2.000000')
    expect(moving).toContain('[ov0]setpts=PTS-10,fps=60:round=up,trim=start_pts=77:end_pts=180,settb=AVTB[vout0grid]')
    expect(moving).toContain('[hmotion0]split=3[vout0s0][vout0s1][vout0s2]')
    expect(moving).toContain('[vout0w1][vout0grid]overlay_vaapi=x=100:y=200')
    expect(canUseHybridVaapiGraph(baseRequest({ overlays: [{ ...textPop, renderedTextBitmap: bitmap }] }))).toBe(true)
    expect(canUseHybridVaapiGraph(baseRequest({ overlays: [{ ...textPop, animation: 'fade', renderedTextBitmap: bitmap }] }))).toBe(true)
  })

  it('keeps single-clip bodies on VAAPI and downloads only short transition handles', () => {
    const meta = baseRequest().sources[0]?.metadata
    if (!meta) throw new Error('missing test source metadata')
    const single = buildHybridVaapiFilterGraph(baseRequest(), [])
    expect(single.graph).not.toContain('hwmap')
    expect(single.graph).not.toContain('hwupload')
    expect(single.videoLabel).toBe('basev')
    // Same size still converts: a 10-bit source must reach the encoder as NV12 (a passthrough for 8-bit frames).
    expect(single.graph).toContain('/1,scale_vaapi=w=2560:h=1440:format=nv12,setsar=1')

    const withScaledSource = buildHybridVaapiFilterGraph(baseRequest({
      sources: [{ id: 's1', metadata: { ...meta, width: 1920, height: 1080 } }]
    }), [])
    expect(withScaledSource.graph).toContain('scale_vaapi=w=2560:h=1440:format=nv12')

    // Hardware frames are not autorotated: the graph turns them upright, and refuses angles VAAPI cannot turn.
    const rotated = (rotation: number): ExportRequest => baseRequest({ sources: [{ id: 's1', metadata: { ...meta, rotation } }] })
    expect(buildHybridVaapiFilterGraph(rotated(90), []).graph).toContain('setpts=(PTS-STARTPTS)/1,transpose_vaapi=dir=cclock,')
    expect(canUseHybridVaapiGraph(rotated(270))).toBe(true)
    expect(canUseHybridVaapiGraph(rotated(45))).toBe(false)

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
    expect(multiGraph.graph.match(/hwmap=mode=read,format=nv12,format=yuv420p/g)).toHaveLength(2)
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
    expect(dissolve.graph.match(/hwmap=mode=read,format=nv12,format=yuv420p/g)).toHaveLength(2)
    expect(dissolve.graph.match(/format=nv12,hwupload/g)).toHaveLength(1)
  })

  it('uploads static text/image once before clone and composites overlays with overlay_vaapi pass/no-repeatlast', () => {
    const textStatic: Overlay = {
      id: 't1', type: 'text', name: 'T1', start: 2, duration: 4, zIndex: 1, x: 0.1, y: 0.1, width: 0.2, height: 0.1,
      opacity: 1, text: 'Hi', fontFamily: 'sans-serif', fontSize: 24, color: '#fff', outlineColor: '#000',
      outlineWidth: 1, shadow: false, align: 'left',
      renderedTextBitmap: { dataUrl: 'data:image/png;base64,', x: 40, y: 50, anchorX: 60, anchorY: 60, width: 200, height: 100 }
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
    expect(graph).toContain(
      '[1:v:0]format=rgba,null,settb=AVTB,hwupload,tpad=stop_mode=clone:stop_duration=4.000000,trim=duration=4.000000,' +
      'setpts=PTS-STARTPTS+2.000000/TB[ov0]'
    )
    expect(graph).toContain('settb=AVTB,hwupload,tpad=stop_mode=clone:stop_duration=5.000000,trim=duration=5.000000,setpts=PTS-STARTPTS+3.000000/TB[ov1]')
    // Long faded image splits into fade-in, 1-frame GPU-cloned hold, and fade-out.
    expect(graph).toContain('split=3[hin2][hhold2][hout2]')
    expect(graph).toContain('[hovin2][hovhold2][hovout2]concat=n=3:v=1:a=0,setpts=PTS-STARTPTS+4.000000/TB[ov2]')
    expect(graph).toContain('setpts=PTS-STARTPTS+4.000000/TB,hwupload[ov4]')
    expect(graph).toContain('[4:v:0]trim=duration=6.000000,setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=6.000000')
    expect(graph.match(/overlay_vaapi=x=\d+:y=\d+:eof_action=pass:repeatlast=0/g)).toHaveLength(5)
    // overlay_vaapi copies every frame it is given: the caption at 2-6 s gets frames 119-360 of 1800 (60 fps, one frame of
    // margin each side), the rest pass by on hardware and the join gets exact CFR timestamps back.
    expect(graph).toContain('[basev]split=3[vout0s0][vout0s1][vout0s2];[vout0s0]trim=start_frame=0:end_frame=119,setpts=PTS-STARTPTS[vout0p0]')
    // Each output frame of the span gets the overlay frame current at its time (fps on hardware frames only adds references).
    expect(graph).toContain('[ov0]setpts=PTS-10,fps=60:round=up,trim=start_pts=120:end_pts=360,settb=AVTB[vout0grid]')
    expect(graph).toContain('[vout0s1]trim=start_frame=119:end_frame=361[vout0w1];' +
      '[vout0w1][vout0grid]overlay_vaapi=x=40:y=50:eof_action=pass:repeatlast=0,setpts=PTS-STARTPTS[vout0p1]')
    expect(graph).toContain('[vout0s2]trim=start_frame=361,setpts=PTS-STARTPTS[vout0p2]')
    expect(graph).toContain('[vout0p0][vout0p1][vout0p2]concat=n=3:v=1:a=0,settb=AVTB,setpts=round(N/(60*TB))[vout0]')
    const whole = buildHybridVaapiFilterGraph(baseRequest({ overlays: [{ ...textStatic, start: 0, duration: 30 }] }), [
      { overlay: { ...textStatic, start: 0, duration: 30 }, index: 1 }
    ])
    expect(whole.graph).toContain('[basev][vout0grid]overlay_vaapi=x=40:y=50:eof_action=pass:repeatlast=0[vout0]')

    // Expanded Light Wings avatar exceeding 1.0×1.0 must stay contain-scaled instead of full-screen cover.
    const wingedAvatar: Overlay = {
      ...avatar, id: 'a2', x: -0.252, y: -0.144, width: 1.104, height: 1.044,
      avatar: { ...defaultAvatarSettings, neckwear: 'angel-light-wings', speechMode: 'standard' }
    }
    const winged = buildHybridVaapiFilterGraph(baseRequest({ overlays: [wingedAvatar] }), [{ overlay: wingedAvatar, index: 1 }])
    expect(winged.graph).not.toContain('force_original_aspect_ratio=increase')
    expect(winged.graph).toContain('force_original_aspect_ratio=decrease')
    expect(winged.graph).toContain(',crop=2181:1297:645:207,')
    expect(winged.graph).toContain('overlay_vaapi=x=0:y=0:eof_action=pass:repeatlast=0')

    // Fully in-bounds avatar emits no crop filter.
    const inBounds = buildHybridVaapiFilterGraph(baseRequest({ overlays: [avatar] }), [{ overlay: avatar, index: 1 }])
    expect(inBounds.graph).not.toContain('crop=')

    // Right/bottom overhang clips cleanly to the visible canvas intersection (2560x1440).
    const cornerAvatar: Overlay = {
      ...avatar, id: 'a3', x: 1665 / 2560, y: 759 / 1440, width: 1006 / 2560, height: 634 / 1440
    }
    const corner = buildHybridVaapiFilterGraph(baseRequest({ overlays: [cornerAvatar] }), [{ overlay: cornerAvatar, index: 1 }])
    expect(corner.graph).toContain(',crop=895:634:0:0,')
    expect(corner.graph).toContain('overlay_vaapi=x=1665:y=759:eof_action=pass:repeatlast=0')

    // Completely offscreen avatar is omitted entirely from the VAAPI graph.
    const offscreenAvatar: Overlay = { ...avatar, id: 'a4', x: 1.2, y: 0.2 }
    const offscreen = buildHybridVaapiFilterGraph(baseRequest({ overlays: [offscreenAvatar] }), [{ overlay: offscreenAvatar, index: 1 }])
    expect(offscreen.videoLabel).toBe('basev')
    expect(offscreen.graph).not.toContain('overlay_vaapi')

    // V2: text overlay with bitmap dimensions crops overhanging edges; negative origin without dimensions clamps.
    const overhangText: Overlay = {
      ...textStatic, id: 't2b',
      renderedTextBitmap: { dataUrl: 'data:image/png;base64,a', x: 1891, y: 1267, anchorX: 2240, anchorY: 1368, width: 698, height: 202 }
    }
    const croppedText = buildHybridVaapiFilterGraph(baseRequest({ overlays: [overhangText] }), [{ overlay: overhangText, index: 1 }])
    expect(croppedText.graph).toContain('format=rgba,crop=669:173:0:0')
    expect(croppedText.graph).toContain('overlay_vaapi=x=1891:y=1267:eof_action=pass:repeatlast=0')
    const negText: Overlay = {
      ...textStatic, id: 't2c',
      renderedTextBitmap: { dataUrl: 'data:image/png;base64,a', x: -29, y: -29, anchorX: 0, anchorY: 0, width: 698, height: 202 }
    }
    const negCropped = buildHybridVaapiFilterGraph(baseRequest({ overlays: [negText] }), [{ overlay: negText, index: 1 }])
    expect(negCropped.graph).toContain('format=rgba,crop=669:173:29:29')
    expect(negCropped.graph).toContain('overlay_vaapi=x=0:y=0:eof_action=pass:repeatlast=0')
    const legacyText: Overlay = {
      ...textStatic, id: 't2d',
      renderedTextBitmap: { dataUrl: 'data:image/png;base64,a', x: 40, y: 50, anchorX: 60, anchorY: 60 }
    }
    expect(canUseHybridVaapiGraph(baseRequest({ overlays: [legacyText] }))).toBe(false)
    // V1: A cut B fade C stays on hybrid VAAPI: the fade's outgoing handle comes from the join of two cuts, whose frames
    // belong to two VAAPI pools, so it is read back with hwmap.
    const cutThenFade = baseRequest({
      segments: [
        { id: 's1', sourceId: 's1', sourceStart: 0, sourceEnd: 2 },
        { id: 's2', sourceId: 's1', sourceStart: 2, sourceEnd: 4 },
        { id: 's3', sourceId: 's1', sourceStart: 4, sourceEnd: 6, transition: { effect: 'fade', duration: 0.5 } }
      ]
    })
    expect(canUseHybridVaapiGraph(cutThenFade)).toBe(true)
    expect(buildHybridVaapiFilterGraph(cutThenFade, []).graph).not.toContain('hwdownload')
    // V10: zero-opacity overlay is skipped cleanly.
    const invisible: Overlay = { ...avatar, id: 'a5', opacity: 0 }
    expect(buildHybridVaapiFilterGraph(baseRequest({ overlays: [invisible] }), [{ overlay: invisible, index: 1 }]).videoLabel).toBe('basev')
    // S1 + S2: normalized frame clock on [basev] and exact sample count fit on 0.5x audio leg.
    const slowReq = baseRequest({ segments: [{ id: 's1', sourceId: 's1', sourceStart: 0, sourceEnd: 2, playbackRate: 0.5 }] })
    const slowGraph = buildHybridVaapiFilterGraph(slowReq, [])
    expect(slowGraph.graph).toContain('settb=AVTB,setpts=round(N*1000000/60),fps=60,settb=AVTB[basev]')
    expect(slowGraph.graph).toContain('apad=whole_len=192000,atrim=end_sample=192000,asetpts=N/SR/TB')
    // V3: sub-frame 0.001 s tail caps moving overlay by integer frame count.
    const tailVid: Overlay = { ...avatar, id: 'a6', start: 0, duration: 0.001 }
    const tailGraph = buildHybridVaapiFilterGraph(baseRequest({ overlays: [tailVid] }), [{ overlay: tailVid, index: 1, trimOffset: 0.3 }])
    expect(tailGraph.graph).toContain('setpts=PTS-0.300000/TB-10,fps=60:round=up,trim=start_pts=0:end_pts=1')
    expect(tailGraph.graph).toContain('tpad=stop_mode=clone:stop=1,trim=end_frame=1')

    const clampedText: Overlay = {
      ...textStatic, id: 't2', renderedTextBitmap: { dataUrl: 'data:image/png;base64,a', x: -10, y: -5, anchorX: 0, anchorY: 0 }
    }
    const clamped = buildHybridVaapiFilterGraph(baseRequest({ overlays: [clampedText] }), [{ overlay: clampedText, index: 1 }])
    expect(clamped.graph).toContain('overlay_vaapi=x=0:y=0:eof_action=pass:repeatlast=0')
    const offscreenText: Overlay = {
      ...textStatic, id: 't3', renderedTextBitmap: { dataUrl: 'data:image/png;base64,a', x: 2600, y: 100, anchorX: 0, anchorY: 0 }
    }
    const skippedText = buildHybridVaapiFilterGraph(baseRequest({ overlays: [offscreenText] }), [{ overlay: offscreenText, index: 1 }])
    expect(skippedText.videoLabel).toBe('basev')
    expect(skippedText.graph).not.toContain('overlay_vaapi')

    // Prerolled constant-alpha avatar uploads at native fps before GPU fps resampling; faded preroll stays CPU-alpha first.
    const constantPreroll = buildHybridVaapiFilterGraph(baseRequest({ overlays: [avatar] }), [{ overlay: avatar, index: 1, trimOffset: 1 }])
    expect(constantPreroll.graph).toContain('trim=end=8.000000,')
    expect(constantPreroll.graph).toContain(
      ',hwupload,settb=AVTB,setpts=PTS-1.000000/TB-10,fps=60:round=up,trim=start_pts=0:end_pts=360,setpts=PTS-STARTPTS,' +
      'tpad=stop_mode=clone:stop=360,trim=end_frame=360,settb=AVTB,setpts=PTS-STARTPTS+1.000000/TB[ov0]'
    )
    const fadedAvatar: Overlay = { ...avatar, animation: 'fade' }
    const fadedPreroll = buildHybridVaapiFilterGraph(baseRequest({ overlays: [fadedAvatar] }), [{ overlay: fadedAvatar, index: 1, trimOffset: 1 }])
    expect(fadedPreroll.graph).toContain('[1:v:0]settb=AVTB,setpts=PTS-1.000000/TB-10,fps=60:round=up,trim=start_pts=0:end_pts=360,setpts=PTS-STARTPTS,')
    expect(fadedPreroll.graph).toMatch(/,hwupload\[ov0\]/)
  })

  it('attempts hybrid VAAPI first and falls back to software filters on non-cancellation failure', async () => {
    await exportVideo(baseRequest())
    expect(jobMocks.run).toHaveBeenCalledTimes(1)
    const firstArgs = jobMocks.run.mock.calls[0]?.[1] as string[]
    expect(firstArgs)
      .toEqual(expect.arrayContaining(['-init_hw_device', 'vaapi=enc:/dev/dri/renderD130', '-filter_hw_device', 'enc', ...HYBRID_VAAPI_DECODE_ARGS]))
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
