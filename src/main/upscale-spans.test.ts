import { execFile } from 'node:child_process'
import { rmSync, writeFileSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExportRequest, Overlay } from '../types'
import { upscalePlan } from '../upscale'

const mocks = vi.hoisted(() => ({
  runFacePipeline: vi.fn(),
  jobsRun: vi.fn(),
  jobsRegisterCancelLatch: vi.fn(),
  jobsClearCancelLatch: vi.fn(),
  jobsIsCancelled: vi.fn(() => false),
  exportEncoders: vi.fn(),
  hardwareLabelForRenderNode: vi.fn(),
  probeVaapiSurfaceDecode: vi.fn(),
  vaapiFfmpegPath: vi.fn(),
  writeFile: vi.fn(),
  rm: vi.fn()
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, default: { ...actual, writeFile: mocks.writeFile, rm: mocks.rm }, writeFile: mocks.writeFile, rm: mocks.rm }
})
vi.mock('./binaries', () => ({ ffmpegPath: () => '/ffmpeg' }))
vi.mock('./export-encoder', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./export-encoder')>()
  return {
    ...actual,
    exportEncoders: mocks.exportEncoders,
    hardwareLabelForRenderNode: mocks.hardwareLabelForRenderNode,
    probeVaapiSurfaceDecode: mocks.probeVaapiSurfaceDecode
  }
})
vi.mock('./face-process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./face-process')>()
  return { ...actual, runFacePipeline: mocks.runFacePipeline }
})
vi.mock('./jobs', () => ({
  jobs: {
    run: mocks.jobsRun,
    registerCancelLatch: mocks.jobsRegisterCancelLatch,
    clearCancelLatch: mocks.jobsClearCancelLatch,
    isCancelled: mocks.jobsIsCancelled
  }
}))
vi.mock('./privileged-export', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./privileged-export')>()
  return { ...actual, vaapiFfmpegPath: mocks.vaapiFfmpegPath }
})
vi.mock('./ffmpeg-arguments', () => ({ prepareFfmpegArguments: (args: string[]) => Promise.resolve(args) }))

import { overlayInputArgs, overlayPrerollSeek } from './export-inputs'
import { FaceAuthorizationError } from './face-process'
import { privilegedSpanObuCommand, obuVideoRemuxCommand } from './privileged-export'
import { buildVideoOnlyFilterGraph } from './video-filter-graph'
import { clipRequestToSpan, planUpscaleSpans, tryEncodeWithUpscaleSpans } from './upscale-spans'

function makeRequest(overrides: Partial<ExportRequest> = {}): ExportRequest {
  return {
    outputPath: '/out.mp4',
    canvas: { width: 2560, height: 1440, fps: 60, fit: 'contain' },
    sources: [{
      id: 's1',
      metadata: {
        path: '/in.mp4', name: 'in.mp4', size: 1000, modifiedAt: 1, duration: 1200,
        width: 2560, height: 1440, fps: 60, videoCodec: 'av1', hasAudio: true
      }
    }],
    segments: [{ id: 'seg1', sourceId: 's1', sourceStart: 0, sourceEnd: 60 }],
    overlays: [],
    focusZooms: [{ id: 'z1', start: 20, duration: 2, zoom: 2, focusX: 0.5, focusY: 0.5 }],
    upscale: { mode: 'turbo', scope: 'effects' },
    ...overrides
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.runFacePipeline.mockResolvedValue(undefined)
  mocks.jobsRun.mockResolvedValue(undefined)
  mocks.jobsIsCancelled.mockReturnValue(false)
  mocks.hardwareLabelForRenderNode.mockResolvedValue('dGPU')
  mocks.probeVaapiSurfaceDecode.mockResolvedValue(true)
  mocks.vaapiFfmpegPath.mockResolvedValue('/vaapi-ffmpeg')
  mocks.exportEncoders.mockResolvedValue([])
  mocks.writeFile.mockResolvedValue(undefined)
  mocks.rm.mockResolvedValue(undefined)
})

describe('upscale span splitting', () => {
  it('plans integer spans, merges <1s gaps, snaps off-grid zooms, and enforces all rejection guards', () => {
    const req = makeRequest({
      focusZooms: [
        { id: 'z1', start: 20, duration: 2, zoom: 2, focusX: 0.5, focusY: 0.5 },
        { id: 'z2', start: 22.5, duration: 1.5, zoom: 2, focusX: 0.5, focusY: 0.5 },
        { id: 'z3', start: 30, duration: 2, zoom: 2, focusX: 0.5, focusY: 0.5 }
      ]
    })
    const plan = upscalePlan(req.canvas, 'turbo', req.focusZooms, req, 'effects')
    const spans = planUpscaleSpans(req, plan, 60)
    expect(spans?.map((s) => [s.kind, s.startFrame, s.endFrame])).toEqual([
      ['vaapi', 0, 1200], ['ai', 1200, 1440], ['vaapi', 1440, 1800], ['ai', 1800, 1920], ['vaapi', 1920, 3600]
    ])
    expect(spans?.[1]?.spatialFrameRanges).toEqual([[0, 120], [150, 240]])

    // I2: off-grid zoom at 600.001 s snaps envelope cleanly without leaving a VAAPI sliver.
    const offGrid = makeRequest({
      segments: [{ id: 'seg1', sourceId: 's1', sourceStart: 0, sourceEnd: 650 }],
      focusZooms: [{ id: 'z', start: 600.001, duration: 20, zoom: 2, focusX: 0.5, focusY: 0.5 }]
    })
    const offPlan = upscalePlan(offGrid.canvas, 'turbo', offGrid.focusZooms, offGrid, 'effects')
    const offSpans = planUpscaleSpans(offGrid, offPlan, 650)
    expect(offSpans?.map((s) => s.kind)).toEqual(['vaapi', 'ai', 'vaapi'])
    expect(offSpans?.[1]?.startFrame).toBe(Math.floor(600.001 * 60))

    // Rejections: full 4K, face blur, gif, looping video, freeze, <10s untouched (recomputed plan!), HDR, non-1x split, fade-ramp boundary, transition boundary, short hybrid tail.
    expect(planUpscaleSpans(makeRequest(), upscalePlan({ width: 1920, height: 1080, fps: 30, fit: 'contain' }, 'turbo'), 60)).toBeNull()
    expect(planUpscaleSpans(makeRequest({ faceBlurs: [{ id: 'f', start: 0, duration: 1, sensitivity: 0.5, detail: 'standard', holdSeconds: 0, strength: 0.5, style: 'blur' }] }), plan, 60)).toBeNull()
    const gif: Overlay = { id: 'g', type: 'gif', name: 'g', path: '/g.gif', start: 0, duration: 5, zIndex: 1, x: 0, y: 0, width: 0.2, height: 0.2, opacity: 1, sourceIn: 0, sourceDuration: 5 }
    expect(planUpscaleSpans(makeRequest({ overlays: [gif] }), plan, 60)).toBeNull()
    const loopVid: Overlay = { id: 'v', type: 'video', name: 'v', path: '/v.mp4', start: 0, duration: 5, zIndex: 1, x: 0, y: 0, width: 0.2, height: 0.2, opacity: 1, sourceIn: 0, sourceDuration: 5, volume: 1, loop: true, audioEnabled: false, hasAudio: false }
    expect(planUpscaleSpans(makeRequest({ overlays: [loopVid] }), plan, 60)).toBeNull()
    const frozen = makeRequest({ segments: [{ kind: 'freeze', id: 'fr', sourceId: 's1', sourceTime: 1, duration: 60 }] })
    expect(planUpscaleSpans(frozen, upscalePlan(frozen.canvas, 'turbo', frozen.focusZooms, frozen, 'effects'), 60)).toBeNull()
    const mostlyAi = makeRequest({ focusZooms: [{ id: 'z', start: 0, duration: 55, zoom: 2, focusX: 0.5, focusY: 0.5 }] })
    expect(planUpscaleSpans(mostlyAi, upscalePlan(mostlyAi.canvas, 'turbo', mostlyAi.focusZooms, mostlyAi, 'effects'), 60)).toBeNull()
    const straddle = makeRequest({
      segments: [{ id: 's1', sourceId: 's1', sourceStart: 0, sourceEnd: 20 }, { id: 's2', sourceId: 's1', sourceStart: 20, sourceEnd: 60, transition: { effect: 'fade', duration: 0.5 } }]
    })
    expect(planUpscaleSpans(straddle, upscalePlan(straddle.canvas, 'turbo', straddle.focusZooms, straddle, 'effects'), 60)).toBeNull()
    const nonUnitSplit = makeRequest({ segments: [{ id: 's1', sourceId: 's1', sourceStart: 0, sourceEnd: 30, playbackRate: 0.5 }] })
    expect(planUpscaleSpans(nonUnitSplit, upscalePlan(nonUnitSplit.canvas, 'turbo', nonUnitSplit.focusZooms, nonUnitSplit, 'effects'), 60)).toBeNull()
    const rampOverlay: Overlay = {
      id: 'txt', type: 'image', name: 'img', path: '/i.png', start: 19.9, duration: 5, zIndex: 1,
      x: 0, y: 0, width: 0.2, height: 0.2, opacity: 1, animation: 'fade', animationFadeIn: 0.5
    }
    expect(planUpscaleSpans(makeRequest({ overlays: [rampOverlay] }), plan, 60)).toBeNull()
    const baseMeta = makeRequest().sources[0]?.metadata
    if (!baseMeta) throw new Error('Expected base metadata')
    const fullLength = makeRequest({
      sources: [{ id: 's1', metadata: { ...baseMeta, duration: 1113 } }],
      segments: [
        { id: 'slow', sourceId: 's1', sourceStart: 0, sourceEnd: 30, playbackRate: 0.5 },
        { id: 'main', sourceId: 's1', sourceStart: 30, sourceEnd: 1113 }
      ],
      focusZooms: [{ id: 'z1', start: 500, duration: 20, zoom: 2, focusX: 0.5, focusY: 0.5 }]
    })
    const fullPlan = upscalePlan(fullLength.canvas, 'turbo', fullLength.focusZooms, fullLength, 'effects')
    const fullSpans = planUpscaleSpans(fullLength, fullPlan, 1143)
    expect(fullSpans?.map((s) => s.kind)).toEqual(['ai', 'vaapi', 'ai', 'vaapi'])
    const nonZeroSourceIn: Overlay = {
      id: 'v2', type: 'video', name: 'v', path: '/v.mp4', start: 0, duration: 5, zIndex: 1, x: 0, y: 0,
      width: 0.2, height: 0.2, opacity: 1, sourceIn: 1.2, sourceDuration: 10, volume: 1, loop: false, audioEnabled: false, hasAudio: false
    }
    expect(planUpscaleSpans(makeRequest({ overlays: [nonZeroSourceIn] }), plan, 60)).toBeNull()
    // N2: adjacent off-grid slow clips stay strictly disjoint and ordered inside the AI span.
    const adjReq = makeRequest({
      segments: [
        { id: 'seg1', sourceId: 's1', sourceStart: 0, sourceEnd: 10 },
        { id: 'seg2', sourceId: 's1', sourceStart: 10, sourceEnd: 10.501, playbackRate: 0.5 },
        { id: 'seg3', sourceId: 's1', sourceStart: 10.501, sourceEnd: 11.501, playbackRate: 0.5 },
        { id: 'seg4', sourceId: 's1', sourceStart: 11.501, sourceEnd: 30 }
      ],
      focusZooms: []
    })
    const adjSpans = planUpscaleSpans(adjReq, upscalePlan(adjReq.canvas, 'turbo', adjReq.focusZooms, adjReq, 'effects'), 31.501)
    const adjAi = adjSpans?.find((s) => s.kind === 'ai')
    if (adjAi?.interpolationFrameRanges && adjAi.interpolationFrameRanges.length > 1) {
      for (let i = 1; i < adjAi.interpolationFrameRanges.length; i += 1) {
        expect(adjAi.interpolationFrameRanges[i]?.[0]).toBeGreaterThanOrEqual(adjAi.interpolationFrameRanges[i - 1]?.[1] ?? 0)
      }
    }
    // V8: clipping a default-fade overlay preserves its original 0.22 s fade-in ramp.
    const fadedImg: Overlay = {
      id: 'fi', type: 'image', name: 'img', path: '/i.png', start: 0, duration: 2, zIndex: 1,
      x: 0, y: 0, width: 0.2, height: 0.2, opacity: 1, animation: 'fade'
    }
    const clippedOut = clipRequestToSpan(makeRequest({ overlays: [fadedImg] }), { start: 0, end: 0.25, duration: 0.25 }).request.overlays[0]
    expect(clippedOut && 'animationFadeIn' in clippedOut ? clippedOut.animationFadeIn : undefined).toBeCloseTo(0.22, 6)
    expect(clippedOut && 'animationFadeOut' in clippedOut ? clippedOut.animationFadeOut : undefined).toBe(0)
    const truncated = makeRequest({ sources: [{ id: 's1', metadata: { ...baseMeta, duration: 59.9 } }] })
    expect(planUpscaleSpans(truncated, upscalePlan(truncated.canvas, 'turbo', truncated.focusZooms, truncated, 'effects'), 60)).toBeNull()
    const interiorExactEnd = makeRequest({
      sources: [
        { id: 's1', metadata: { ...baseMeta, duration: 60 } },
        { id: 's2', metadata: { ...baseMeta, path: '/in2.mp4', name: 'in2.mp4', duration: 120 } }
      ],
      segments: [
        { id: 'seg1', sourceId: 's1', sourceStart: 0, sourceEnd: 60 },
        { id: 'seg2', sourceId: 's2', sourceStart: 0, sourceEnd: 60 }
      ],
      focusZooms: [{ id: 'z1', start: 80, duration: 5, zoom: 2, focusX: 0.5, focusY: 0.5 }]
    })
    expect(planUpscaleSpans(interiorExactEnd, upscalePlan(interiorExactEnd.canvas, 'turbo', interiorExactEnd.focusZooms, interiorExactEnd, 'effects'), 120)).toBeNull()
    const hdr = makeRequest({ sources: [{ id: 's1', metadata: { ...baseMeta, bitDepth: 10 } }] })
    expect(planUpscaleSpans(hdr, upscalePlan(hdr.canvas, 'turbo', hdr.focusZooms, hdr, 'effects'), 60)).toBeNull()
  })

  it('never cuts a pop, bounce, shake or focus circle while it moves, and settles it after the cut', () => {
    // The AI zoom from 20 s cuts the timeline at 20 s and 22 s.
    const image = (start: number, duration: number, animation: 'pop' | 'shake'): Overlay => ({
      id: `i${start}`, type: 'image', name: 'image', path: '/i.png', start, duration, zIndex: 1, x: 0.1, y: 0.1, width: 0.2, height: 0.2,
      opacity: 1, animation
    })
    const planned = (overrides: Partial<ExportRequest>): ReturnType<typeof planUpscaleSpans> => {
      const req = makeRequest(overrides)
      return planUpscaleSpans(req, upscalePlan(req.canvas, 'turbo', req.focusZooms, req, 'effects'), 60)
    }
    expect(planned({ overlays: [image(19.9, 1, 'pop')] })).toBeNull()
    expect(planned({ overlays: [image(19.6, 1, 'shake')] })).toBeNull()
    // Slow motion from 20 s cuts there too, without a zoom a circle could not overlap.
    const slow: Partial<ExportRequest> = { focusZooms: [], segments: [
      { id: 'a', sourceId: 's1', sourceStart: 0, sourceEnd: 20 }, { id: 'b', sourceId: 's1', sourceStart: 20, sourceEnd: 40, playbackRate: 0.5 }
    ] }
    expect(planned(slow)?.map((span) => span.start)).toEqual([0, 20])
    const circle = { id: 'c', start: 19.5, duration: 1, zoom: 2 as const, focusX: 0.5, focusY: 0.5, mode: 'circle' as const }
    expect(planned({ ...slow, focusZooms: [circle] })).toBeNull()

    // Settled 0.28 s after 19.6 s: the part before the cut keeps the entrance its whole 0.6 s gave it (0.2 s at 0.4 s),
    // the part after it has none.
    const settled = makeRequest({ overlays: [image(19.6, 0.6, 'pop')] })
    const spans = planned(settled)
    expect(spans?.map((span) => span.start)).toEqual([0, 20, 22])
    const [head, tail] = [spans?.[0], spans?.[1]].map((span) => span && clipRequestToSpan(settled, span).request.overlays[0])
    expect(head).toMatchObject({ animation: 'pop', animationDuration: 0.28, duration: expect.closeTo(0.4, 9) as unknown })
    expect(tail).toMatchObject({ animation: 'none', start: 0, duration: expect.closeTo(0.2, 9) as unknown })
  })

  it('uses 1 s overlay preroll seek, preserves internal transitions and Short crop offset in AI spans', async () => {
    expect(overlayPrerollSeek(0)).toEqual({ inputSeek: 0, trimOffset: 0 })
    expect(overlayPrerollSeek(0.4)).toEqual({ inputSeek: 0, trimOffset: 0.4 })
    expect(overlayPrerollSeek(20)).toEqual({ inputSeek: 19, trimOffset: 1 })
    // Whole seconds keep a clip's frames on their grid; the trim takes the fraction.
    expect(overlayPrerollSeek(1.85)).toEqual({ inputSeek: 0, trimOffset: 1.85 })
    expect(overlayPrerollSeek(20.5)).toEqual({ inputSeek: 19, trimOffset: 1.5 })
    const avatar: Overlay = {
      id: 'av', type: 'avatar', name: 'Cat', path: '/cat.jpg', renderedVideoPath: '/cat.webm',
      start: 0, duration: 60, zIndex: 2, x: 0.7, y: 0.6, width: 0.2, height: 0.3, opacity: 1, animation: 'fade',
      avatar: { hat: 'none', glasses: 'none', neckwear: 'none', pet: 'none', desk: 'none', lighting: 'studio', expressionStrength: 1, headMotion: 1, pawReactivity: 1, fluffiness: 1 }
    }
    const video: Overlay = {
      id: 'vid', type: 'video', name: 'clip', path: '/ov.mp4', start: 10, duration: 30, zIndex: 3, x: 0, y: 0,
      width: 0.3, height: 0.3, opacity: 1, sourceIn: 2, sourceDuration: 40, volume: 1, loop: false, audioEnabled: false, hasAudio: false, animation: 'fade'
    }
    const mid = clipRequestToSpan(makeRequest({ overlays: [avatar, video] }), { start: 20, end: 22, duration: 2 })
    expect(mid.overlaySeeks).toEqual([20, 12])
    expect(await overlayInputArgs(avatar, '/tmp', 20)).toEqual(['-ss', '19.000000', '-c:v', 'libvpx-vp9', '-threads', '2', '-i', '/cat.webm'])
    expect(await overlayInputArgs(video, '/tmp', 12)).toEqual(['-ss', '11.000000', '-threads', '2', '-i', '/ov.mp4'])

    // B4 + I8: canonical buildVideoOnlyFilterGraph preserves internal fade transition and Short shortFramePosition.
    const transReq = makeRequest({
      canvas: { width: 1080, height: 1920, fps: 60, fit: 'cover', shortFramePosition: 0.15 },
      segments: [
        { id: 'a', sourceId: 's1', sourceStart: 0, sourceEnd: 2 },
        { id: 'b', sourceId: 's1', sourceStart: 2, sourceEnd: 4, transition: { effect: 'fade', duration: 0.5 } }
      ],
      focusZooms: []
    })
    const { graph } = buildVideoOnlyFilterGraph(transReq, [], 20)
    expect(graph).toContain('0.15')
    expect(graph).toContain('vfade1')
  })

  it('returns explicit statuses (completed/authorization_failed/failed/ineligible), prefers unprivileged dGPU, and uses safe concat', async () => {
    const req = makeRequest()
    const plan = upscalePlan(req.canvas, 'turbo', req.focusZooms, req, 'effects')
    const context = {
      plan,
      pack: { executable: '/upscale-worker', models: '/models', rife: '/rife.xml', mode: 'turbo' as const, nativeResolution: true }
    }
    // P1 #1: older v0.4.2 packs without nativeResolution fall back cleanly to single pass.
    const oldPack = { plan, pack: { executable: '/upscale-worker', models: '/models', rife: '/rife.xml', mode: 'turbo' as const } }
    expect(await tryEncodeWithUpscaleSpans(req, '/tmp/work', '/out.mp4', 60, 'job-old', oldPack, '/dev/dri/renderD128'))
      .toEqual({ status: 'ineligible' })
    expect(mocks.runFacePipeline).not.toHaveBeenCalled()

    // B3 + B7 + B10 + I3: privileged OBU passes exact --source-frames/--output-frames, BT.709 color contract, cancelFile, and workerStatus.
    expect(await tryEncodeWithUpscaleSpans(req, '/tmp/work', '/out.mp4', 60, 'job-1', context, '/dev/dri/renderD128')).toEqual({ status: 'completed' })
    const cmds = mocks.runFacePipeline.mock.calls[0]?.[0] as { executable: string; workerStatus?: boolean; args: string[] }[]
    expect(cmds[0]?.workerStatus).toBe(true)
    expect(cmds[0]?.args).toContain('/tmp/work/upscale.cancel')
    expect(cmds[0]?.args).toEqual(expect.arrayContaining(['--source-frames', '120', '--output-frames', '120', '--spatial-range', '0:120']))
    expect(cmds[0]?.args.join(' ')).toContain('out_color_matrix=bt709:out_range=tv')
    expect(cmds[0]?.args.join(' ')).toContain('-color_range tv -colorspace bt709')
    expect(cmds[1]?.args).toEqual(obuVideoRemuxCommand(60, '/tmp/work/upscale-video.mp4', '/ffmpeg').args)

    // B9 + S3: FaceAuthorizationError returns authorization_failed; post-start failure returns failed (no retry!).
    vi.clearAllMocks()
    mocks.exportEncoders.mockResolvedValue([])
    mocks.hardwareLabelForRenderNode.mockResolvedValue('dGPU')
    mocks.vaapiFfmpegPath.mockResolvedValue('/vaapi-ffmpeg')
    mocks.runFacePipeline.mockRejectedValueOnce(new FaceAuthorizationError('denied'))
    expect((await tryEncodeWithUpscaleSpans(req, '/tmp/work', '/out.mp4', 60, 'job-2', context, '/dev/dri/renderD128')).status).toBe('authorization_failed')

    vi.clearAllMocks()
    mocks.exportEncoders.mockResolvedValue([])
    mocks.hardwareLabelForRenderNode.mockResolvedValue('dGPU')
    mocks.vaapiFfmpegPath.mockResolvedValue('/vaapi-ffmpeg')
    mocks.runFacePipeline.mockRejectedValueOnce(new Error('driver exit 251'))
    expect((await tryEncodeWithUpscaleSpans(req, '/tmp/work', '/out.mp4', 60, 'job-2b', context, '/dev/dri/renderD128')).status).toBe('failed')

    vi.clearAllMocks()
    mocks.exportEncoders.mockResolvedValue([])
    mocks.hardwareLabelForRenderNode.mockResolvedValue('dGPU')
    mocks.vaapiFfmpegPath.mockResolvedValue('/vaapi-ffmpeg')
    mocks.runFacePipeline.mockResolvedValueOnce(undefined)
    mocks.jobsRun.mockRejectedValueOnce(new Error('aac failed'))
    expect((await tryEncodeWithUpscaleSpans(req, '/tmp/work', '/out.mp4', 60, 'job-3', context, '/dev/dri/renderD128')).status).toBe('failed')

    // I5 + I7: accessible unprivileged dGPU av1_vaapi wins over restricted node and uses relative concat without -safe 0.
    vi.clearAllMocks()
    mocks.probeVaapiSurfaceDecode.mockResolvedValue(true)
    mocks.runFacePipeline.mockResolvedValue(undefined)
    mocks.jobsRun.mockResolvedValue(undefined)
    mocks.exportEncoders.mockResolvedValue([{
      executable: '/vaapi-ffmpeg', devicePath: '/dev/dri/renderD129', codec: 'av1_vaapi',
      hardwareLabel: 'dGPU', input: ['-init_hw_device', 'vaapi=enc:/dev/dri/renderD129', '-filter_hw_device', 'enc'],
      filterSuffix: '', rawVideoFilter: 'format=nv12,hwupload', videoLabel: (l: string) => l, output: ['-c:v', 'av1_vaapi', '-b:v', '12000k']
    }])
    expect(await tryEncodeWithUpscaleSpans(req, '/tmp/work', '/out.mp4', 60, 'job-4', context, '/dev/dri/renderD128')).toEqual({ status: 'completed' })
    expect(mocks.writeFile).toHaveBeenCalledWith('/tmp/work/spans.concat', "file 'span-0.mp4'\nfile 'span-1.mp4'\nfile 'span-2.mp4'\n", { mode: 0o600 })
    expect(mocks.jobsClearCancelLatch).not.toHaveBeenCalled()
    expect(mocks.jobsRegisterCancelLatch).toHaveBeenLastCalledWith('job-4')
    const concatCall = mocks.jobsRun.mock.calls.find((call) => (call[1] as string[]).includes('concat'))
    expect(concatCall?.[1]).not.toContain('-safe')
    expect((mocks.jobsRun.mock.calls[0]?.[6] as { suppressTerminal?: boolean }).suppressTerminal).toBe(true)

    // I4: huge payload rejected before pkexec.
    const huge = Array.from({ length: 1200 }, (_, i) => `arg-${i}`)
    expect(() => privilegedSpanObuCommand('/dev/dri/renderD128', '/vaapi-ffmpeg', [{ kind: 'vaapi', command: huge }, { kind: 'vaapi', command: huge }], '/tmp/cancel')).toThrow(/limits/)
  })

  it('stops spanObuScript immediately when cancelFile appears', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'otc-span-cancel-'))
    const cancel = join(dir, 'upscale.cancel')
    const cmd = privilegedSpanObuCommand('/dev/null', '/bin/true', [
      { kind: 'vaapi', command: ['/bin/bash', '-c', 'echo FIRST; sleep 0.4'] },
      { kind: 'vaapi', command: ['/bin/bash', '-c', 'echo LAST; sleep 0.4'] }
    ], cancel)
    try {
      const stdout = await new Promise<string>((resolve) => {
        const child = execFile('/bin/bash', cmd.args.slice(2), (_err, out) => resolve(out))
        setTimeout(() => {
          try { writeFileSync(cancel, '') } catch { /* ignored */ }
        }, 80)
        child.once('error', () => resolve(''))
      })
      expect(stdout).not.toContain('LAST')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects splits 5 ms into a fade ramp and interior splits across mismatched source fps', () => {
    const base = makeRequest()
    const plan = upscalePlan(base.canvas, 'turbo', base.focusZooms, base, 'effects')
    // Split boundary sits at 10 s; caption starting at 9.995 s passes 0.5/fps tolerance but fails 1e-6.
    const fadeReq: ExportRequest = {
      ...base,
      overlays: [{
        id: 't1', type: 'text', name: 'T', text: 'Hi', fontFamily: 'Roboto', fontSize: 32,
        color: '#fff', outlineColor: '#000', outlineWidth: 1, shadow: false, align: 'center',
        start: 9.995, duration: 2, zIndex: 1, x: 0.2, y: 0.2, width: 0.5, height: 0.1, opacity: 1, animation: 'fade'
      }]
    }
    expect(planUpscaleSpans(fadeReq, plan, 60)).toBeNull()

    // 59.94 fps source on a 60 fps canvas cannot split inside the segment without risking a skipped frame.
    const ntscReq: ExportRequest = {
      ...base,
      sources: base.sources.map((s) => ({ ...s, metadata: { ...s.metadata, fps: 59.94 } }))
    }
    expect(planUpscaleSpans(ntscReq, plan, 60)).toBeNull()
  })
})
