import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { ExportRequest, Overlay } from '../src/types'

vi.mock('../src/main/binaries', () => ({ ffmpegPath: () => '/ffmpeg', ffprobePath: () => '/ffprobe' }))
vi.mock('../src/main/jobs', () => ({ jobs: { run: vi.fn() } }))

let buildFilterGraph: typeof import('../src/main/exporter').buildFilterGraph
let estimatedExportBytes: typeof import('../src/main/exporter').estimatedExportBytes
let loopsInput: typeof import('../src/main/exporter').loopsInput
let prepareTimelineInputs: typeof import('../src/main/exporter').prepareTimelineInputs

beforeAll(async () => {
  ;({ buildFilterGraph, estimatedExportBytes, loopsInput, prepareTimelineInputs } = await import('../src/main/exporter'))
})

describe('FFmpeg export graph', () => {

  it('estimates output space from timeline duration rather than source file size', () => {
    const source = { path: '/huge.mp4', name: 'huge.mp4', size: 100 * 1024 ** 3, modifiedAt: 1, duration: 3600, width: 1920, height: 1080, fps: 30, videoCodec: 'h264', hasAudio: true }
    const request: ExportRequest = {
      canvas: { width: 1920, height: 1080, fps: 30, fit: 'contain' },
      sources: [{ id: 's', metadata: source }], outputPath: '/out.mp4',
      segments: [{ id: 'short', sourceId: 's', sourceStart: 0, sourceEnd: 10 }], overlays: []
    }
    expect(estimatedExportBytes(request)).toBeLessThan(1024 ** 3)
  })

  it('always loops GIF input', () => {
    const gif: Overlay = {
      id: 'gif', type: 'gif', name: 'Reaction', path: '/reaction.gif', playbackPath: '/reaction.mp4',
      start: 0, duration: 2, zIndex: 1, x: 0, y: 0, width: 1, height: 1, opacity: 1,
      sourceIn: 0, sourceDuration: 2
    }
    expect(loopsInput(gif)).toBe(true)
  })

  it('holds freeze frames with silence and applies focus before overlays', () => {
    const source = { path: '/v.mp4', name: 'v.mp4', size: 1, modifiedAt: 1, duration: 2, width: 320, height: 180, fps: 30, videoCodec: 'h264', hasAudio: true }
    const graph = buildFilterGraph({ canvas: { width: 320, height: 180, fps: 30, fit: 'contain' }, sources: [{ id: 's', metadata: source }], outputPath: '/out.mp4', segments: [{ kind: 'freeze', id: 'f', sourceId: 's', sourceTime: 1, duration: 1 }], overlays: [], focusZooms: [{ id: 'z', start: 0, duration: 1, zoom: 1.5, focusX: 0.5, focusY: 0.5 }] }, []).graph
    expect(graph).toContain("select='eq(n,0)',scale=320:180:force_original_aspect_ratio=decrease,pad=320:180:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=30,tpad=stop_mode=clone:stop_duration=1.000000")
    expect(graph).not.toContain("select='eq(n,0)',tpad=stop_mode=clone")
    expect(graph).toContain('anullsrc=channel_layout=stereo:sample_rate=48000:d=1.000000')
    expect(graph).toContain('[basev]zoompan=')
  })

  it('animates the Short crop across segment-local clocks while leaving ordinary video centered', () => {
    const source = { path: '/wide.mp4', name: 'wide.mp4', size: 1, modifiedAt: 1, duration: 4, width: 1920, height: 1080, fps: 30, videoCodec: 'h264', hasAudio: false }
    const common = {
      sources: [{ id: 's', metadata: source }], outputPath: '/short.mp4', overlays: [],
      segments: [
        { id: 'one', sourceId: 's', sourceStart: 0, sourceEnd: 2 },
        { id: 'two', sourceId: 's', sourceStart: 2, sourceEnd: 4 }
      ]
    }
    const short = buildFilterGraph({
      ...common,
      canvas: { width: 1080, height: 1920, fps: 30, fit: 'cover' },
      shortFramePoints: [{ id: 'point', time: 1, position: 1 }]
    }, []).graph
    expect(short).toContain("crop=1080:1920:x='(iw-ow)*(")
    expect(short).toContain('if(lt(t,1),0.5')
    expect(short).toContain('if(lt((t+2.000000),1),0.5')
    expect(short).toContain('(3-2*')

    const ordinary = buildFilterGraph({
      ...common,
      canvas: { width: 1920, height: 1080, fps: 30, fit: 'cover' }
    }, []).graph
    expect(ordinary).toContain('crop=1920:1080')
    expect(ordinary).not.toContain("x='(iw-ow)*(")
  })

  it('exports every supported segment speed with matching video, audio, and silence timing', () => {
    const source = { path: '/speed.mp4', name: 'speed.mp4', size: 1, modifiedAt: 1, duration: 10, width: 320, height: 180, fps: 30, videoCodec: 'h264', hasAudio: true }
    const rates = [0.25, 0.5, 1, 2, 4] as const
    const graph = buildFilterGraph({ canvas: { width: 320, height: 180, fps: 30, fit: 'contain' }, sources: [{ id: 's', metadata: source }], outputPath: '/speed.mp4', segments: rates.map((playbackRate, index) => ({ id: `s${index}`, sourceId: 's', sourceStart: 0, sourceEnd: 1, playbackRate })), overlays: [] }, []).graph
    expect(graph).toContain('setpts=(PTS-STARTPTS)/0.25')
    expect(graph).toContain('atempo=0.5,atempo=0.5')
    expect(graph).toContain('setpts=(PTS-STARTPTS)/4')
    expect(graph).toContain('atempo=2,atempo=2')
  })

  it('exports Replay through the existing half-speed segment path without another source', () => {
    const source = { path: '/game.mp4', name: 'game.mp4', size: 1, modifiedAt: 1, duration: 4, width: 320, height: 180, fps: 30, videoCodec: 'h264', hasAudio: true }
    const graph = buildFilterGraph({
      canvas: { width: 320, height: 180, fps: 30, fit: 'contain' },
      sources: [{ id: 'game', metadata: source }], outputPath: '/replay.mp4', overlays: [],
      segments: [
        { id: 'original', sourceId: 'game', sourceStart: 0, sourceEnd: 1 },
        { id: 'replay', sourceId: 'game', sourceStart: 0, sourceEnd: 1, playbackRate: 0.5, replayGroupId: 'replay-one' }
      ]
    }, []).graph
    expect(graph).toContain('[0:v:0]trim=start=0.000000:end=1.000000')
    expect(graph).toContain('setpts=(PTS-STARTPTS)/0.5')
    expect(graph).toContain('atempo=0.5')
    expect(graph).not.toContain('[1:v:0]trim=')
  })

  it('opens each edited segment at its own source range to keep future frames unbuffered', () => {
    const source = { path: '/game.mp4', name: 'game.mp4', size: 1, modifiedAt: 1, duration: 20, width: 1920, height: 1080, fps: 60, videoCodec: 'h264', hasAudio: true }
    const request: ExportRequest = {
      canvas: { width: 1920, height: 1080, fps: 60, fit: 'contain' },
      sources: [{ id: 'game', metadata: source }], outputPath: '/edited.mp4', overlays: [],
      segments: [
        { id: 'first', sourceId: 'game', sourceStart: 2, sourceEnd: 7 },
        { id: 'second', sourceId: 'game', sourceStart: 10, sourceEnd: 14 },
        { kind: 'freeze', id: 'freeze', sourceId: 'game', sourceTime: 16, duration: 1 }
      ]
    }
    const args: string[] = []
    const prepared = prepareTimelineInputs(request, args)

    expect(args).toEqual([
      '-ss', '2.000000', '-t', '5.000000', '-threads', '1', '-i', '/game.mp4',
      '-ss', '10.000000', '-t', '4.000000', '-threads', '1', '-i', '/game.mp4',
      '-ss', '15.991667', '-t', '1', '-threads', '1', '-i', '/game.mp4' // half a frame before frame 960
    ])
    expect(prepared.sources.map((item) => item.id)).toEqual([
      'export-segment-0', 'export-segment-1', 'export-segment-2'
    ])
    expect(prepared.segments).toMatchObject([
      { sourceId: 'export-segment-0', sourceStart: 0, sourceEnd: 5 },
      { sourceId: 'export-segment-1', sourceStart: 0, sourceEnd: 4 },
      { sourceId: 'export-segment-2', sourceTime: 0, duration: 1 }
    ])
    const graph = buildFilterGraph(prepared, []).graph
    expect(graph).toContain('[0:v:0]trim=start=0.000000:end=5.000000')
    expect(graph).toContain('[1:v:0]trim=start=0.000000:end=4.000000')
    expect(graph).toContain('[2:v:0]trim=start=0.000000')
    expect(request.segments[0]).toMatchObject({ sourceId: 'game', sourceStart: 2, sourceEnd: 7 })
  })

  it('animates only a prepared local text bitmap while None stays static', () => {
    const source = { path: '/game.mp4', name: 'game.mp4', size: 1, modifiedAt: 1, duration: 3, width: 320, height: 180, fps: 30, videoCodec: 'h264', hasAudio: false }
    const text = {
      id: 'text', type: 'text' as const, name: 'Title', start: 0.5, duration: 2, zIndex: 1,
      x: 0.25, y: 0.25, width: 0.5, height: 0.2, opacity: 0.8, text: 'POP',
      fontFamily: 'Anton', fontSize: 7, color: '#fff', outlineColor: '#000', outlineWidth: 2,
      shadow: false, align: 'center' as const, animation: 'pop' as const,
      renderedTextBitmap: { dataUrl: 'data:image/png;base64,AA==', x: 70, y: 35, anchorX: 160, anchorY: 63 }
    }
    const request: ExportRequest = {
      canvas: { width: 320, height: 180, fps: 30, fit: 'contain' }, sources: [{ id: 'game', metadata: source }],
      outputPath: '/text.mp4', segments: [{ id: 'game', sourceId: 'game', sourceStart: 0, sourceEnd: 3 }], overlays: [text]
    }
    const animated = buildFilterGraph(request, [{ overlay: text, index: 1 }]).graph
    expect(animated).toContain("scale=w='max(2,2*round(iw*(")
    expect(animated).toContain("sendcmd=c='0 [expr] colorchannelmixer@textalpha0 aa 0.8*(")
    expect(animated).toContain('colorchannelmixer@textalpha0=aa=0.8')
    expect(animated).not.toContain('geq=')
    expect(animated).toContain("overlay=x='160-overlay_w/2")
    const still = { ...text, animation: 'none' as const }
    const staticGraph = buildFilterGraph({ ...request, overlays: [still] }, [{ overlay: still, index: 1 }]).graph
    expect(staticGraph).toContain('overlay=x=70:y=35')
    expect(staticGraph).not.toContain('eval=frame')
  })

  it('builds retained segments, visual overlays, and equal audio mixing', () => {
    const overlays: Overlay[] = [
      {
        id: 'v', type: 'video', name: 'meme', path: '/meme.mp4', start: 1, duration: 2,
        zIndex: 1, x: 0, y: 0, width: 1, height: 1, opacity: 1, loop: true,
        audioEnabled: true, hasAudio: true, volume: 1, sourceIn: 0.5, sourceDuration: 2
      },
      {
        id: 'a', type: 'audio', name: 'sound', path: '/sound.wav', start: 2, duration: 1,
        zIndex: 2, volume: 0.8, sourceIn: 0.25
      }
    ]
    const source = {
      path: '/source.mp4', name: 'source.mp4', size: 100, modifiedAt: 1, duration: 10,
      width: 1280, height: 720, fps: 30, videoCodec: 'h264',
      hasAudio: true
    }
    const request: ExportRequest = {
      canvas: { width: source.width, height: source.height, fps: source.fps, fit: 'contain' },
      sources: [{ id: 'source', metadata: source }],
      outputPath: '/output.mp4',
      segments: [
        { id: 's1', sourceId: 'source', sourceStart: 0, sourceEnd: 4 },
        { id: 's2', sourceId: 'source', sourceStart: 6, sourceEnd: 10 }
      ],
      overlays
    }
    const [video, audio] = overlays
    if (!video || !audio) throw new Error('Overlay fixture is incomplete')
    const result = buildFilterGraph(request, [{ overlay: video, index: 1 }, { overlay: audio, index: 2 }])
    expect(result.graph).toContain('concat=n=2:v=1:a=0')
    expect(result.graph).toContain('overlay=x=0:y=0')
    expect(result.graph).toContain('amix=inputs=3')
    expect(result.graph).toContain('trim=start=0.500000:end=2.500000')
    expect(result.graph).toContain('atrim=start=0.250000:end=1.250000')
    expect(result.graph).toContain('alimiter=limit=0.95')
    expect(result.videoLabel).toBe('vout0')
  })

  it('creates silence for a source without audio', () => {
    const source = {
      path: '/silent.mp4', name: 'silent.mp4', size: 10, modifiedAt: 1, duration: 3,
      width: 320, height: 180, fps: 24, videoCodec: 'h264',
      hasAudio: false
    }
    const request: ExportRequest = {
      canvas: { width: source.width, height: source.height, fps: source.fps, fit: 'contain' },
      sources: [{ id: 'source', metadata: source }],
      outputPath: '/output.mp4', segments: [{ id: 's', sourceId: 'source', sourceStart: 0, sourceEnd: 3 }], overlays: []
    }
    expect(buildFilterGraph(request, []).graph).toContain('anullsrc=channel_layout=stereo')
  })

  it('centers contained media and applies text opacity exactly once', () => {
    const overlays: Overlay[] = [
      {
        id: 'text', type: 'text', name: 'Title', start: 0, duration: 2, zIndex: 1,
        x: 0.1, y: 0.1, width: 0.8, height: 0.2, opacity: 0.5, text: 'Hello',
        fontFamily: 'Anton', fontSize: 7, color: '#fff', outlineColor: '#000',
        outlineWidth: 2, shadow: false, align: 'center'
      },
      {
        id: 'image', type: 'image', name: 'Picture', path: '/picture.png',
        start: 0, duration: 2, zIndex: 2, x: 0.25, y: 0.25,
        width: 0.5, height: 0.5, opacity: 1
      }
    ]
    const source = {
      path: '/source.mp4', name: 'source.mp4', size: 100, modifiedAt: 1, duration: 2,
      width: 1280, height: 720, fps: 60, videoCodec: 'h264',
      hasAudio: false
    }
    const request: ExportRequest = {
      canvas: { width: source.width, height: source.height, fps: source.fps, fit: 'contain' },
      sources: [{ id: 'source', metadata: source }],
      outputPath: '/output.mp4',
      segments: [{ id: 'source', sourceId: 'source', sourceStart: 0, sourceEnd: 2 }],
      overlays
    }
    const graph = buildFilterGraph(request, overlays.map((overlay, offset) => ({ overlay, index: offset + 1 }))).graph
    expect(graph.match(/colorchannelmixer=aa=0\.5/g)).toHaveLength(1)
    expect(graph).toContain('pad=640:360:(ow-iw)/2:(oh-ih)/2:color=black@0')
    expect(graph).toContain('overlay=x=320:y=180')
  })

  it('normalizes multiple sources into a cropped 9:16 Short canvas', () => {
    const landscape = {
      path: '/landscape.mp4', name: 'landscape.mp4', size: 100, modifiedAt: 1, duration: 2,
      width: 1920, height: 1080, fps: 30, videoCodec: 'h264',
      hasAudio: true
    }
    const silent = {
      ...landscape, path: '/silent.mp4', name: 'silent.mp4', width: 640, height: 480,
      fps: 24, hasAudio: false
    }
    const request: ExportRequest = {
      canvas: { width: 1080, height: 1920, fps: 30, fit: 'cover' },
      sources: [{ id: 'landscape', metadata: landscape }, { id: 'silent', metadata: silent }],
      outputPath: '/short.mp4',
      segments: [
        { id: 'a', sourceId: 'landscape', sourceStart: 0, sourceEnd: 2 },
        { id: 'b', sourceId: 'silent', sourceStart: 0, sourceEnd: 2 }
      ],
      overlays: []
    }
    const graph = buildFilterGraph(request, []).graph
    expect(graph).toContain('[0:v:0]trim=')
    expect(graph).toContain('[1:v:0]trim=')
    expect(graph).toContain('scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920')
    expect(graph).toContain('anullsrc=channel_layout=stereo:sample_rate=48000:d=2.000000')
    expect(graph).toContain('concat=n=2:v=1:a=0')
    expect(graph).toContain('concat=n=2:v=0:a=1')
    expect(graph).toContain('afade=t=out:st=1.990000:d=0.010000[aseg0]')
  })

  it('de-clicks both sides of an audio hard cut without changing video timing', () => {
    const source = {
      path: '/source.mp4', name: 'source.mp4', size: 100, modifiedAt: 1, duration: 4,
      width: 320, height: 180, fps: 30, videoCodec: 'h264', hasAudio: true
    }
    const graph = buildFilterGraph({
      canvas: { width: 320, height: 180, fps: 30, fit: 'contain' },
      sources: [{ id: 'source', metadata: source }], outputPath: '/joined.mp4',
      segments: [
        { id: 'first', sourceId: 'source', sourceStart: 0, sourceEnd: 2 },
        { id: 'second', sourceId: 'source', sourceStart: 2, sourceEnd: 4 }
      ],
      overlays: []
    }, []).graph

    expect(graph).toContain('afade=t=out:st=1.990000:d=0.010000[aseg0]')
    expect(graph).toContain('afade=t=in:st=0:d=0.010000[aseg1]')
    expect(graph).toContain('[vseg0][vseg1]concat=n=2:v=1:a=0')
  })

  it('cover-fits a full-frame video overlay on a Short canvas', () => {
    const source = {
      path: '/short.mp4', name: 'short.mp4', size: 100, modifiedAt: 1, duration: 1,
      width: 320, height: 180, fps: 30, videoCodec: 'h264', hasAudio: false
    }
    const overlay: Overlay = {
      id: 'video', type: 'video', name: 'Bright clip', path: '/bright.mp4',
      start: 0, duration: 1, zIndex: 1, x: 0, y: 0, width: 1, height: 1, opacity: 1,
      loop: false, audioEnabled: false, hasAudio: false, volume: 1, sourceIn: 0, sourceDuration: 1
    }
    const request: ExportRequest = {
      canvas: { width: 1080, height: 1920, fps: 30, fit: 'cover' },
      sources: [{ id: 'source', metadata: source }], outputPath: '/short-output.mp4',
      segments: [{ id: 'source', sourceId: 'source', sourceStart: 0, sourceEnd: 1 }], overlays: [overlay]
    }
    const graph = buildFilterGraph(request, [{ overlay, index: 1 }]).graph
    expect(graph).toContain(
      '[1:v:0]trim=start=0.000000:end=1.000000,settb=AVTB,setpts=PTS-STARTPTS+0.000000/TB,' +
      'scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,format=rgba,setsar=1'
    )
  })

  it('keeps contain fitting for smaller video, still-image and GIF overlays', () => {
    const source = {
      path: '/source.mp4', name: 'source.mp4', size: 100, modifiedAt: 1, duration: 1,
      width: 1080, height: 1920, fps: 30, videoCodec: 'h264', hasAudio: false
    }
    const baseRequest: Omit<ExportRequest, 'overlays'> = {
      canvas: { width: 1080, height: 1920, fps: 30, fit: 'cover' },
      sources: [{ id: 'source', metadata: source }], outputPath: '/short-output.mp4',
      segments: [{ id: 'source', sourceId: 'source', sourceStart: 0, sourceEnd: 1 }]
    }
    const overlays: Overlay[] = [
      {
        id: 'small-video', type: 'video', name: 'Small clip', path: '/small.mp4',
        start: 0, duration: 1, zIndex: 1, x: 0.25, y: 0.25, width: 0.5, height: 0.5, opacity: 1,
        loop: false, audioEnabled: false, hasAudio: false, volume: 1, sourceIn: 0, sourceDuration: 1
      },
      {
        id: 'image', type: 'image', name: 'Picture', path: '/picture.png',
        start: 0, duration: 1, zIndex: 2, x: 0, y: 0, width: 1, height: 1, opacity: 1
      },
      {
        id: 'gif', type: 'gif', name: 'Reaction', path: '/reaction.gif', playbackPath: '/reaction.mp4',
        start: 0, duration: 1, zIndex: 3, x: 0, y: 0, width: 1, height: 1, opacity: 1,
        sourceIn: 0, sourceDuration: 1
      }
    ]
    const graph = buildFilterGraph(
      { ...baseRequest, overlays },
      overlays.map((overlay, index) => ({ overlay, index: index + 1 }))
    ).graph
    expect(graph).toContain('scale=540:960:force_original_aspect_ratio=decrease,format=rgba,pad=540:960:(ow-iw)/2:(oh-ih)/2:color=black@0')
    expect(graph.match(/scale=1080:1920:force_original_aspect_ratio=decrease,format=rgba,pad=1080:1920/g)).toHaveLength(2)
    expect(graph.match(/crop=1080:1920/g)).toHaveLength(1)
  })

  it('blurs a dissolve on the frames its mix covers', () => {
    // 1.01 s and 0.35 s at 24 fps: the mix covers frames 24 to 31, so the blur ramps from 1 s over 8 frames, as on VAAPI.
    const source = { path: '/s.mp4', name: 's.mp4', size: 1, modifiedAt: 1, duration: 5, width: 320, height: 180, fps: 24, videoCodec: 'h264', hasAudio: false }
    const request: ExportRequest = {
      canvas: { width: 320, height: 180, fps: 24, fit: 'contain' },
      sources: [{ id: 'source', metadata: source }],
      outputPath: '/dissolve.mp4',
      segments: [
        { id: 'a', sourceId: 'source', sourceStart: 0, sourceEnd: 1.01 },
        { id: 'b', sourceId: 'source', sourceStart: 2, sourceEnd: 4, transition: { effect: 'dissolve', duration: 0.35 } }
      ],
      overlays: []
    }
    const blur = buildFilterGraph(request, []).graph.split(';').find((filter) => filter.includes('gblur@clipdissolve='))
    expect(blur).toContain('-1.000000)/0.333333')
  })

  it('keeps duration while transitioning into and back from an inserted clip', () => {
    const source = {
      path: '/source.mp4', name: 'source.mp4', size: 100, modifiedAt: 1, duration: 5,
      width: 320, height: 180, fps: 24, videoCodec: 'h264',
      hasAudio: true
    }
    const request: ExportRequest = {
      canvas: { width: 320, height: 180, fps: 24, fit: 'contain' },
      sources: [
        { id: 'source', metadata: source },
        { id: 'inserted', metadata: { ...source, path: '/inserted.mp4', name: 'inserted.mp4', duration: 1 } }
      ],
      outputPath: '/transitioned.mp4',
      segments: [
        { id: 'left', sourceId: 'source', sourceStart: 0, sourceEnd: 2 },
        {
          id: 'inserted', sourceId: 'inserted', sourceStart: 0, sourceEnd: 1,
          transition: { effect: 'fade', duration: 0.35 }
        },
        {
          id: 'right', sourceId: 'source', sourceStart: 2, sourceEnd: 5,
          transition: { effect: 'circleopen', duration: 0.65 }
        }
      ],
      overlays: []
    }
    const graph = buildFilterGraph(request, []).graph
    expect(graph).toContain('trim=start=0.000000:end=2.350000')
    expect(graph).toContain('[vseg0]split=2[vprefix1][voutgoing1]')
    expect(graph).toContain('[vprefix1]trim=end_frame=48,setpts=PTS-STARTPTS,settb=AVTB[vprefix1trimmed]')
    expect(graph).toContain('[voutgoing1]trim=start_frame=48:end_frame=56,setpts=PTS-STARTPTS,settb=AVTB,fps=24[voutgoing1trimmed]')
    expect(graph).toContain("[voutgoing1trimmed][vincoming1trimmed]blend@vfade1=all_mode=normal:c0_opacity=1:c1_opacity=1:c2_opacity=1:c3_opacity=1:shortest=1:enable='gt(")
    expect(graph).toContain("sendcmd=c='0 [expr] blend@vfade1")
    expect(graph).toContain('format=yuv420p[vmixed1]')
    expect(graph).toContain('[vprefix1trimmed][vmixed1][vremainder1trimmed]concat=n=3:v=1:a=0[vjoinraw1]')
    expect(graph).toContain('[vjoin1]split=2[vprefix2][voutgoing2]')
    expect(graph).toContain('[voutgoing2trimmed][vincoming2trimmed]xfade=transition=circleopen:duration=0.666667:offset=0[vmixed2]')
    expect(graph).toContain('[vprefix2trimmed][vmixed2][vremainder2trimmed]concat=n=3:v=1:a=0[vjoin2]')
    expect(graph).not.toContain('offset=2.000000')
    expect(graph).not.toContain('offset=3.000000')
    expect(graph).not.toContain('vtail')
    expect(graph).toContain('[vjoin2]settb=AVTB,setpts=round(N*1000000/24),fps=24,settb=AVTB[basev]')
    expect(graph).toContain('concat=n=3:v=0:a=1')
    expect(graph).toContain('afade=t=out:st=1.990000:d=0.010000[aseg0]')
    expect(graph).toContain('afade=t=in:st=0:d=0.010000,afade=t=out:st=0.990000:d=0.010000[aseg1]')
    expect(graph).toContain('afade=t=in:st=0:d=0.010000[aseg2]')
  })

  it('does not concatenate an empty remainder when a final transition consumes the incoming clip', () => {
    const source = {
      path: '/source.mp4', name: 'source.mp4', size: 100, modifiedAt: 1, duration: 2,
      width: 320, height: 180, fps: 24, videoCodec: 'h264', hasAudio: false
    }
    const graph = buildFilterGraph({
      canvas: { width: 320, height: 180, fps: 24, fit: 'contain' },
      sources: [{ id: 'source', metadata: source }], outputPath: '/transitioned.mp4',
      segments: [
        { id: 'left', sourceId: 'source', sourceStart: 0, sourceEnd: 1 },
        { id: 'right', sourceId: 'source', sourceStart: 1, sourceEnd: 2, transition: { effect: 'fade', duration: 1 } }
      ],
      overlays: []
    }, []).graph

    expect(graph).toContain('[vseg1]trim=end_frame=24,setpts=PTS-STARTPTS,settb=AVTB,fps=24[vincoming1trimmed]')
    expect(graph).toContain('[vprefix1trimmed][vmixed1]concat=n=2:v=1:a=0[vjoin1]')
    expect(graph).not.toContain('[vseg1]split=2[vincoming1][vremainder1]')
    expect(graph).not.toContain('[vremainder1]')
  })

  it('renders selected-range fade and blur edges before overlays', () => {
    const source = {
      path: '/source.mp4', name: 'source.mp4', size: 100, modifiedAt: 1, duration: 5,
      width: 320, height: 180, fps: 24, videoCodec: 'h264', hasAudio: true
    }
    const graph = buildFilterGraph({
      canvas: { width: 320, height: 180, fps: 24, fit: 'contain' },
      sources: [{ id: 'source', metadata: source }], outputPath: '/transitioned.mp4',
      segments: [{ id: 'source', sourceId: 'source', sourceStart: 0, sourceEnd: 5 }], overlays: [],
      videoTransitions: [{
        id: 'transition', start: 1, duration: 3,
        into: { effect: 'dissolve', duration: 0.5 },
        out: { effect: 'hblur', duration: 1 }
      }]
    }, []).graph
    expect(graph).toContain('[basev]null[vrfadeclean0]')
    expect(graph).toContain('color=c=black:s=320x180')
    expect(graph).toContain("[vrfadeclean0][vrblack0]blend@vrfade0=all_mode=normal:c0_opacity=1:c1_opacity=1:c2_opacity=1:c3_opacity=1:enable='gt(")
    expect(graph).toContain("enable='gt(between(t,1.000000,1.500000)")
    expect(graph).toContain(",sendcmd=c='")
    expect(graph).toContain('blend@vrfade0 c0_opacity')
    expect(graph).toContain('[vrfade0]split=2[vrclean0][vrblurin0]')
    expect(graph).toContain("[vrblurin0]gblur=sigma=18:steps=2:enable='gt(")
    expect(graph).toContain("[vrclean0][vrblur0]blend@vrout0=all_mode=normal:c0_opacity=1:c1_opacity=1:c2_opacity=1:c3_opacity=1:enable='gt(")
    expect(graph).toContain('+between(t,3.000000,4.000000)')
    expect(graph).not.toContain('blend=all_expr=')
  })
})
