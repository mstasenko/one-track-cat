import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ExportRequest, ImageOverlay, Overlay, TextOverlay } from '../types'
import { defaultAvatarSettings } from '../avatar-types'
import { timelineDuration } from '../segment-time'
import {
  closeFixtures, ffmpeg, fixture, legal, openFixtures, parity, render, renderNode, request, run, systemFfmpeg
} from '../../tests/vaapi-parity-fixture'
import { probeMedia } from './media'
import { canUseHybridVaapiGraph } from './vaapi-filter-graph'

// Real FFmpeg runs: the limit catches hangs, not speed (a busy host takes over 5 s).
vi.setConfig({ testTimeout: 30_000 })

/** Per frame, the width of the bright part of each column range (0 if none): white overlays over a black clip. */
function brightWidths(frames: Buffer, canvas: ExportRequest['canvas'], columns: [number, number][]): number[][] {
  const { width, height } = canvas
  const frameBytes = width * height * 3 / 2
  return Array.from({ length: frames.length / frameBytes }, (_, frame) => columns.map(([from, to]) => {
    let [left, right] = [to, from - 1]
    for (let y = 0; y < height; y += 1) {
      for (let x = from; x < to; x += 1) {
        if ((frames[frame * frameBytes + y * width + x] ?? 0) > 128) [left, right] = [Math.min(left, x), Math.max(right, x)]
      }
    }
    return Math.max(0, right - left + 1)
  }))
}

/** Per frame, the first bright column and row of each column range (-1 if none): white overlays over a black clip. */
function brightEdges(frames: Buffer, canvas: ExportRequest['canvas'], columns: [number, number][]): number[][] {
  const { width, height } = canvas
  const frameBytes = width * height * 3 / 2
  return Array.from({ length: frames.length / frameBytes }, (_, frame) => columns.flatMap(([from, to]) => {
    let [left, top] = [-1, -1]
    for (let y = 0; y < height; y += 1) {
      for (let x = from; x < to; x += 1) {
        if ((frames[frame * frameBytes + y * width + x] ?? 0) <= 128) continue
        if (top < 0) top = y
        if (left < 0 || x < left) left = x
      }
    }
    return [left, top]
  }))
}

// In the mean luma of a 32x32 patch the graphs differ by up to 16: VAAPI and libavfilter scale edges and alpha ramps
// differently, the hybrid graph places moving overlays on odd pixels and crops a Short in whole source pixels. A
// misplaced, rotated, mistimed, missing or wrongly blended picture is far above this in some patch. Both graphs share
// their audio filters, so their audio matches to the sample.
const patchTolerance = 20
const audioTolerance = 1e-4

async function expectParity(timeline: ExportRequest, patchSize?: number): Promise<void> {
  const checked = legal(timeline)
  expect(canUseHybridVaapiGraph(checked)).toBe(true)
  const { patch, audio } = await parity(checked, patchSize)
  expect(patch.difference, `frame ${patch.frame}, patch at ${patch.x},${patch.y}`).toBeLessThan(patchTolerance)
  expect(audio).toBeLessThan(audioTolerance)
}

type BitmapPlace = Partial<Record<'x' | 'y' | 'anchorX' | 'anchorY', number>>

/** A 64x32 caption bitmap at (40, 100) unless `place` moves it. */
function caption(
  id: string, start: number, duration: number, opacity: number, animation: TextOverlay['animation'], place: BitmapPlace = {}
): TextOverlay {
  const bitmap = `data:image/png;base64,${readFileSync(fixture('caption.png')).toString('base64')}`
  return {
    id, type: 'text', name: id, start, duration, zIndex: 2, x: 0.1, y: 0.6, width: 0.4, height: 0.2, opacity,
    text: id, fontFamily: 'sans', fontSize: 20, color: '#fff', outlineColor: '#000', outlineWidth: 0, shadow: false, align: 'center',
    animation, renderedTextBitmap: { dataUrl: bitmap, x: 40, y: 100, anchorX: 72, anchorY: 116, width: 64, height: 32, ...place }
  }
}

function white(id: string, start: number, duration: number, x: number): ImageOverlay {
  return { id, type: 'image', name: id, path: fixture('white.png'), start, duration, zIndex: 1, x, y: 0.1, width: 0.2, height: 0.3, opacity: 1 }
}

describe.skipIf(!systemFfmpeg || !renderNode)('hybrid VAAPI parity with the CPU graph', () => {
  // Eight FFmpeg encodes, one of them a blurred 1280x720 clip: about 1 s at load 17, past the default 10 s hook limit in
  // a gate's unit rerun at load 29 (where other tests ran up to 15 times slower than alone). The limit only catches hangs.
  beforeAll(() => {
    openFixtures()
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=320x192:rate=30:duration=2', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', fixture('landscape.mp4')])
    // A phone clip: coded landscape, shown portrait through its display matrix.
    ffmpeg(['-display_rotation', '90', '-i', fixture('landscape.mp4'), '-c', 'copy', fixture('portrait.mp4')])
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=256x192:rate=30:duration=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', fixture('four-three.mp4')])
    // Soft edges: a Short's crop moves in whole source pixels on the hybrid graph, 2.7 canvas pixels at 1080x1920.
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=2,gblur=sigma=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', fixture('wide.mp4')])
    ffmpeg(['-f', 'lavfi', '-i', 'color=c=black:size=320x192:rate=30:duration=2', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', fixture('black.mp4')])
    ffmpeg(['-f', 'lavfi', '-i', 'color=c=white:size=48x48', '-frames:v', '1', fixture('white.png')])
    // Soft alpha edges: a white bar whose alpha ramps from 0 to 255 across its width.
    ffmpeg(['-f', 'lavfi', '-i', 'color=c=white:size=64x32,format=rgba,geq=r=255:g=255:b=255:a=X*4', '-frames:v', '1', fixture('caption.png')])
    ffmpeg(['-f', 'lavfi', '-i', 'color=c=red:size=48x48,format=rgba,geq=r=255:g=40:b=40:a=Y*5', '-frames:v', '1', fixture('image.png')])
  }, 60_000)
  afterAll(closeFixtures)

  it('blends straight alpha, opacity and fades like the CPU graph', async () => {
    const image: ImageOverlay = {
      id: 'image', type: 'image', name: 'image', path: fixture('image.png'), start: 0.1, duration: 1.8, zIndex: 1,
      x: 0.5, y: 0.1, width: 0.25, height: 0.4, opacity: 0.7, animation: 'fade'
    }
    const timeline = await request(fixture('landscape.mp4'), [
      caption('static', 0, 2, 0.5, 'none'), caption('ramp', 0.2, 0.6, 1, 'fade'), image
    ])
    await expectParity(timeline)
  })

  it('moves captions and images with pop, bounce and shake like the CPU graph', async () => {
    const image: ImageOverlay = {
      id: 'image', type: 'image', name: 'image', path: fixture('image.png'), start: 0.9, duration: 0.6, zIndex: 3,
      x: 0.6, y: 0.2, width: 0.25, height: 0.4, opacity: 0.8, animation: 'pop'
    }
    // The shake ends after 0.55 s with nothing left to hold; the bounce rests on the bottom edge and starts below it, clipped.
    const resting = caption('bounce', 0.5, 1, 0.6, 'bounce', { x: 200, y: 160, anchorX: 232, anchorY: 176 })
    const timeline = await request(fixture('landscape.mp4'), [caption('pop', 0.1, 1.5, 1, 'pop'), resting, caption('shake', 1.2, 0.5, 1, 'shake'), image])
    await expectParity(timeline)
  })

  // overlay_vaapi drops an overlay at its last frame's timestamp, not at the end of its time span.
  it('shows each overlay on the output frames of its time span', async () => {
    // At 30 fps: 0.2-1.2 s on the frame grid is frames 6-35; 0.25-1.25 s between frames 8-37, composited after the first;
    // 0.49-1.19 s is frames 15-35, and its 25 fps still ends between two of its own frames.
    const timeline = legal(await request(fixture('black.mp4'), [white('grid', 0.2, 1, 0.02), white('between', 0.25, 1, 0.36), white('short', 0.49, 0.7, 0.69)]))
    expect(canUseHybridVaapiGraph(timeline)).toBe(true)
    const shown = brightWidths((await render(timeline, true)).frames, timeline.canvas, [[0, 107], [107, 214], [214, 320]])
    const frames = (column: number): number[] => shown.flatMap((counts, frame) => (counts[column] ?? 0) > 0 ? [frame] : [])
    const span = (first: number, last: number): number[] => Array.from({ length: last - first + 1 }, (_, index) => first + index)
    expect([frames(0), frames(1), frames(2)]).toEqual([span(6, 35), span(8, 37), span(15, 35)])
  })

  it('crops overlays that overhang the canvas like the CPU graph', async () => {
    // Overlays stay inside the frame, but a pop grows over the right edge, a bounce starts below the bottom edge, and a
    // caption's bitmap may lie partly outside: overlay_vaapi only takes surfaces inside the canvas, while the motion goes
    // through a canvas-sized CPU frame.
    const timeline = await request(fixture('landscape.mp4'), [
      caption('left', 0, 2, 1, 'none', { x: -24, anchorX: 8 }), caption('right', 0.4, 1, 1, 'bounce', { x: 288, anchorX: 320 }),
      { ...white('edge', 0.2, 1.2, 0.8), animation: 'pop' }, { ...white('bottom', 0.4, 1, 0.4), y: 0.7, animation: 'bounce' }
    ])
    await expectParity(timeline)
  })

  it('pops an overlay that starts between frames on the same frames as the CPU graph', async () => {
    // 0.21 s is 0.7 of a frame before frame 7, 0.19 s 0.3 of one before frame 6.
    const timeline = legal(await request(fixture('black.mp4'), [
      { ...white('late', 0.21, 1, 0.05), animation: 'pop' }, { ...white('early', 0.19, 1, 0.55), animation: 'pop' }
    ]))
    const widths = async (request: ExportRequest, hybrid: boolean): Promise<number[][]> =>
      brightWidths((await render(request, hybrid)).frames, request.canvas, [[0, 160], [160, 320]])
    expect(await widths(timeline, true)).toEqual(await widths(timeline, false))
    // A caption's still comes at 25 fps: 0.21 s is also between two of its frames.
    const popped = legal(await request(fixture('black.mp4'), [caption('text', 0.21, 1, 1, 'pop')]))
    expect(await widths(popped, true)).toEqual(await widths(popped, false))
  })

  it('bounces and shakes an overlay that starts between frames like the CPU graph', async () => {
    // 0.201 s is almost a whole frame before frame 7: motion a frame off moves the squares by several pixels.
    const timeline = legal(await request(fixture('black.mp4'), [
      { ...white('bounce', 0.201, 1, 0.05), height: 0.6, animation: 'bounce' }, { ...white('shake', 0.201, 1, 0.55), width: 0.4, animation: 'shake' }
    ]))
    expect(canUseHybridVaapiGraph(timeline)).toBe(true)
    const edges = async (hybrid: boolean): Promise<number[][]> => brightEdges((await render(timeline, hybrid)).frames, timeline.canvas, [[0, 160], [160, 320]])
    const [hybrid, cpu] = [await edges(true), await edges(false)]
    expect(hybrid.length).toBe(cpu.length)
    // The CPU graph puts yuv420 overlays on even pixels, the hybrid motion canvas on any pixel.
    const apart = hybrid.flatMap((frame, index) => frame.map((edge, column) => Math.abs(edge - (cpu[index]?.[column] ?? Infinity))))
    expect(Math.max(...apart)).toBeLessThanOrEqual(1)
  })

  it('moves video and avatar overlays with pop and bounce like the CPU graph', async () => {
    // An avatar render: VP9 with straight alpha, as the avatar worker writes it. The clip starts between frames, the
    // avatar starts and ends on frame times.
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=96x96:rate=30:duration=1.2,format=yuva420p,geq=lum=lum(X\\,Y):cb=cb(X\\,Y):cr=cr(X\\,Y):a=X*2',
      '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-auto-alt-ref', '0', fixture('avatar.webm')])
    const video: Overlay = {
      id: 'video', type: 'video', name: 'video', path: fixture('landscape.mp4'), start: 0.21, duration: 1, zIndex: 2,
      x: 0.05, y: 0.1, width: 0.4, height: 0.4, opacity: 0.9, animation: 'pop', loop: false, audioEnabled: false, hasAudio: true,
      volume: 1, sourceIn: 0.5, sourceDuration: 2, duckGameAudio: false, gameAudioLevel: 0.5
    }
    const avatar: Overlay = {
      id: 'avatar', type: 'avatar', name: 'avatar', path: fixture('image.png'), renderedVideoPath: fixture('avatar.webm'),
      start: 0.6, duration: 1.2, zIndex: 3, x: 0.55, y: 0.3, width: 0.3, height: 0.5, opacity: 1, animation: 'bounce',
      avatar: { ...defaultAvatarSettings, desk: 'none', speechMode: 'standard' }
    }
    const timeline = await request(fixture('landscape.mp4'), [video, avatar])
    await expectParity(timeline)
  })

  it('shows clips of another frame rate for their whole time like the CPU graph', async () => {
    const clips = [60, 15].map((rate, index): Overlay => {
      ffmpeg(['-f', 'lavfi', '-i', `testsrc2=size=96x64:rate=${rate}:duration=2`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', fixture(`clip${rate}.mp4`)])
      return {
        id: `clip${rate}`, type: 'video', name: 'clip', path: fixture(`clip${rate}.mp4`), start: 0.2, duration: 1.2, zIndex: 2,
        x: 0.05 + index * 0.5, y: 0.2, width: 0.3, height: 0.4, opacity: 1, loop: false, audioEnabled: false, hasAudio: false,
        volume: 1, sourceIn: 0.3, sourceDuration: 2, duckGameAudio: false, gameAudioLevel: 0.5
      }
    })
    const timeline = await request(fixture('black.mp4'), clips)
    await expectParity(timeline)
  })

  it('pops clips and avatars of 15 and 24 fps on the frames of the CPU graph', async () => {
    // Every frame of these clips has its own grey, so a frame skipped, held too long or not held after the pop stands out.
    const clips = [24, 15].map((rate): string => {
      const steps = `geq=lum='mod(N*40\\,200)+30':cb=128:cr=128`
      ffmpeg(['-f', 'lavfi', '-i', `color=c=black:size=96x64:rate=${rate}:duration=2,format=yuv420p,${steps}`, '-c:v', 'libx264', fixture(`steps${rate}.mp4`)])
      return fixture(`steps${rate}.mp4`)
    })
    ffmpeg(['-f', 'lavfi', '-i', `color=c=black:size=96x96:rate=15:duration=2,format=yuva420p,geq=lum='mod(N*40\\,200)+30':cb=128:cr=128:a=255`,
      '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-auto-alt-ref', '0', fixture('steps-avatar.webm')])
    // The 15 fps clip is translucent from 0 s: a frame both the pop and the rest drew would show as a brighter step.
    const overlays = clips.map((path, index): Overlay => ({
      id: `clip${index}`, type: 'video', name: 'clip', path, start: index ? 0 : 0.21, duration: 1.2, zIndex: 2, x: 0.05 + index * 0.35, y: 0.1,
      width: 0.3, height: 0.4, opacity: index ? 0.5 : 1, animation: 'pop', loop: false, audioEnabled: false, hasAudio: false, volume: 1,
      sourceIn: index ? 0 : 0.3, sourceDuration: 2, duckGameAudio: false, gameAudioLevel: 0.5
    }))
    // The 24 fps clip again, from 1.2 s of its 2 s: it holds its last frame for its last 0.4 s.
    overlays.push({ ...overlays[0] as Extract<Overlay, { type: 'video' }>, id: 'held', y: 0.55, sourceIn: 1.2 })
    overlays.push({
      id: 'avatar', type: 'avatar', name: 'avatar', path: fixture('image.png'), renderedVideoPath: fixture('steps-avatar.webm'),
      start: 0.3, duration: 1.4, zIndex: 3, x: 0.75, y: 0.5, width: 0.2, height: 0.4, opacity: 1, animation: 'pop',
      avatar: { ...defaultAvatarSettings, desk: 'none', speechMode: 'standard' }
    })
    await expectParity(await request(fixture('black.mp4'), overlays))
  })

  it('turns rotated phone clips upright like the CPU graph', async () => {
    const timeline = await request(fixture('portrait.mp4'), [])
    expect(timeline.canvas).toMatchObject({ width: 192, height: 320 })
    await expectParity(timeline)
  })

  it('pans a Short across landscape footage like the CPU graph', async () => {
    const timeline: ExportRequest = {
      ...await request(fixture('wide.mp4'), [], { width: 1080, height: 1920, fit: 'cover', fps: 10 }),
      shortFramePoints: [{ id: 'p0', time: 0, position: 0.1 }, { id: 'p1', time: 2, position: 0.9 }]
    }
    await expectParity(timeline)
  })

  it('joins cuts of two sources through several transitions like the CPU graph', async () => {
    const timeline = await request(fixture('landscape.mp4'), [caption('across', 0.3, 1.6, 0.8, 'fade')])
    timeline.sources.push({ id: 'r', metadata: await probeMedia(fixture('four-three.mp4')) })
    // Every cut decodes into a VAAPI frame pool of its own, and the later handles are cut from a join of several.
    timeline.segments = [
      { id: 'a', sourceId: 's', sourceStart: 0, sourceEnd: 0.6 },
      { id: 'b', sourceId: 'r', sourceStart: 0, sourceEnd: 0.6, transition: { effect: 'fade', duration: 0.3 } },
      { id: 'c', sourceId: 's', sourceStart: 0.6, sourceEnd: 1.4, transition: { effect: 'wipeleft', duration: 0.3 } },
      { id: 'd', sourceId: 'r', sourceStart: 0.3, sourceEnd: 1, transition: { effect: 'dissolve', duration: 0.2 } }
    ]
    await expectParity(timeline)
    // A plain cut, then a transition whose outgoing handle comes from the join of the first two cuts.
    timeline.segments = [
      { id: 'a', sourceId: 's', sourceStart: 0, sourceEnd: 0.6 },
      { id: 'b', sourceId: 'r', sourceStart: 0, sourceEnd: 0.6 },
      { id: 'c', sourceId: 's', sourceStart: 0.6, sourceEnd: 1.4, transition: { effect: 'wipeleft', duration: 0.3 } }
    ]
    await expectParity(timeline)
  })

  it('composites back-to-back captions over cuts like the CPU graph', async () => {
    // Each caption goes through overlay_vaapi only around its own time; they start exactly on frame times, after cuts.
    const captions = Array.from({ length: 12 }, (_, index) => caption(`c${index}`, index * 0.15, 0.15, 1, index % 3 ? 'none' : 'fade'))
    const timeline = await request(fixture('landscape.mp4'), captions)
    timeline.segments = [
      { id: 'a', sourceId: 's', sourceStart: 0, sourceEnd: 0.45 },
      { id: 'b', sourceId: 's', sourceStart: 1, sourceEnd: 1.45 },
      { id: 'c', sourceId: 's', sourceStart: 0.5, sourceEnd: 1.4 }
    ]
    await expectParity(timeline)
  })

  it('fades, blurs and wipes Intro and Outro edges like the CPU graph', async () => {
    const timeline = await request(fixture('landscape.mp4'), [caption('over', 0.2, 1.6, 1, 'none')])
    timeline.segments = [
      { id: 'a', sourceId: 's', sourceStart: 0, sourceEnd: 1.1 },
      { id: 'b', sourceId: 's', sourceStart: 1.2, sourceEnd: 2, transition: { effect: 'fade', duration: 0.3 } }
    ]
    // Ranges cannot overlap. Edges in separate windows: a fade from the first frame, a blur and a dissolve around a range
    // in the middle, and a wipe to black that ends on the last frame.
    timeline.videoTransitions = [
      { id: 'intro', start: 0, duration: 0.5, into: { effect: 'fade', duration: 0.4 } },
      { id: 'middle', start: 0.6, duration: 0.6, into: { effect: 'hblur', duration: 0.2 }, out: { effect: 'dissolve', duration: 0.2 } },
      { id: 'outro', start: 1.3, duration: timelineDuration(timeline.segments) - 1.3, out: { effect: 'wipeleft', duration: 0.3 } }
    ]
    await expectParity(timeline)
  })

  it('wipes Intro and Outro edges that start between frames on the frames of the CPU graph', async () => {
    // At 30 fps 0.35 s is frame 10.5 and its window starts at frame 9: 0.35 s - 0.3 s in float seconds is 1.4999 frames.
    const timeline = await request(fixture('landscape.mp4'), [])
    timeline.videoTransitions = [
      { id: 'between', start: 0.35, duration: 0.5, into: { effect: 'wipeleft', duration: 0.2 }, out: { effect: 'wiperight', duration: 0.15 } }
    ]
    await expectParity(timeline)
  })

  it('holds freeze frames like the CPU graph, also on a panning Short', async () => {
    const timeline = await request(fixture('landscape.mp4'), [])
    // The freeze carries the handle of the fade into the next cut.
    timeline.segments = [
      { id: 'a', sourceId: 's', sourceStart: 0, sourceEnd: 0.5 },
      { kind: 'freeze', id: 'f', sourceId: 's', sourceTime: 0.7, duration: 0.5 },
      { id: 'b', sourceId: 's', sourceStart: 1, sourceEnd: 1.6, transition: { effect: 'fade', duration: 0.2 } }
    ]
    await expectParity(timeline)
    // A Short is 1080x1920 cover; at any other size the pan points are ignored.
    const short = await request(fixture('wide.mp4'), [], { width: 1080, height: 1920, fit: 'cover', fps: 10 })
    short.segments = [{ kind: 'freeze', id: 'f', sourceId: 's', sourceTime: 0.4, duration: 1 }]
    short.shortFramePoints = [{ id: 'p0', time: 0, position: 0.1 }, { id: 'p1', time: 1, position: 0.9 }]
    await expectParity(short)
  })

  it('pads and crops a source of another aspect like the CPU graph', async () => {
    for (const fit of ['contain', 'cover'] as const) {
      const timeline = await request(fixture('four-three.mp4'), [], { width: 320, height: 180, fit })
      await expectParity(timeline)
    }
  })

  it('zooms and draws focus circles like the CPU graph', async () => {
    const timeline: ExportRequest = { ...await request(fixture('landscape.mp4'), []), focusZooms: [
      { id: 'zoom', start: 0.4, duration: 0.8, zoom: 2, focusX: 0.7, focusY: 0.3 },
      { id: 'circle', start: 1.2, duration: 0.6, zoom: 2, focusX: 0.3, focusY: 0.5, mode: 'circle' }
    ] }
    // The thin ring is lost in a 32x32 patch (16.6 without it, 2.3 with it); a 16x16 one shows it (42.9 against 3.6).
    await expectParity(timeline, 16)
    await expectParity({ ...timeline, focusZooms: [{ id: 'zoom', start: 0, duration: 2, zoom: 3 as const, focusX: 0.2, focusY: 0.8 }] })
  })

  // The CPU graph always hands the encoder 8-bit 4:2:0; render() also encodes the hybrid output with h264_vaapi, which
  // accepts only that, so a 10-bit surface reaching the encoder fails here as it fails the H.264 candidate in an export.
  const hasX265 = Boolean(systemFfmpeg && run(systemFfmpeg, ['-hide_banner', '-encoders']).includes('libx265'))
  it.skipIf(!hasX265)('hands 10-bit sources to the encoder as 8 bit', async () => {
    ffmpeg([
      '-i', fixture('landscape.mp4'), '-c:v', 'libx265', '-pix_fmt', 'yuv420p10le', '-x265-params', 'log-level=error', '-c:a', 'copy',
      fixture('ten-bit.mp4')
    ])
    const timeline = await request(fixture('ten-bit.mp4'), [])
    await expectParity(timeline)
  })
})
