import { describe, expect, it } from 'vitest'
import { mediaAnimationPresets } from '../types'
import { parseDefaultName, parseExportRequest, parseMediaMetadata, parseSavedSession } from './validation'

const metadata = {
  path: '/video.mp4', name: 'video.mp4', size: 10, modifiedAt: 100, duration: 3,
  width: 320, height: 180, fps: 24, videoCodec: 'h264', hasAudio: true
}
const segment = { id: 'segment', sourceId: 'source', sourceStart: 0, sourceEnd: 3 }
const request = {
  canvas: { width: 320, height: 180, fps: 24, fit: 'contain' },
  sources: [{ id: 'source', metadata }], outputPath: '/edited.mp4', segments: [segment], overlays: [] as unknown[]
}
const short = {
  ...request, canvas: { width: 1080, height: 1920, fps: 24, fit: 'cover' }, outputPath: '/short.mp4',
  shortFramePoints: [{ id: 'left', time: 0, position: 0 }, { id: 'right', time: 2, position: 1 }]
}
const legacyShort = { ...short, shortFramePoints: undefined }
const cut = [
  { id: 'first', sourceId: 'source', sourceStart: 0, sourceEnd: 1 },
  { id: 'segment', sourceId: 'source', sourceStart: 1, sourceEnd: 3, transition: { effect: 'dissolve', duration: 0.65 } }
]
const audio = { id: 'audio', type: 'audio', name: 'Effect', path: '/effect.wav', start: 1, duration: 1, zIndex: 1, volume: 1, sourceIn: 0.5 }
const boom = {
  id: 'audio', type: 'audio', name: 'Boom', path: '/boom.wav', start: 0, duration: 1, zIndex: 1, volume: 2, sourceIn: 0,
  fadeIn: 0.25, fadeOut: 1, duckGameAudio: true, gameAudioLevel: 0.3
}
const freeze = { kind: 'freeze', id: 'freeze', sourceId: 'source', sourceTime: 1, duration: 1, replayGroupId: 'replay-safe_1' }
const zoom = { id: 'zoom', start: 0, duration: 1, zoom: 1.5, focusX: 0.75, focusY: 0.25 }
const frozen = { ...request, segments: [freeze], focusZooms: [zoom] }
const face = { id: 'face', start: 0.5, duration: 1, sensitivity: 0.75, detail: 'small', holdSeconds: 0.4, strength: 0.8, style: 'pixelate' }
const range = { id: 'range-transition', start: 0.5, duration: 2, into: { effect: 'dissolve', duration: 0.5 }, out: { effect: 'hblur', duration: 1 } }
const earlier = { ...range, id: 'earlier', start: 0.5, duration: 0.5 }
const adjacent = { ...range, id: 'adjacent', start: 1, duration: 0.5 }
const text = {
  id: 'text', type: 'text', name: 'Title', start: 0, duration: 2, zIndex: 1,
  x: 0.1, y: 0.1, width: 0.8, height: 0.2, opacity: 1, text: 'Hello',
  fontFamily: 'Anton', fontSize: 7, color: '#fff', outlineColor: '#000',
  outlineWidth: 2, shadow: false, align: 'center', animation: 'pop',
  renderedTextBitmap: { dataUrl: 'data:image/png;base64,AA==', x: 20, y: 10, anchorX: 160, anchorY: 36 }
}
const image = { id: 'image', type: 'image', name: 'Badge', path: '/badge.png', start: 0, duration: 1, zIndex: 1, x: 0, y: 0, width: 1, height: 1, opacity: 1 }
const video = {
  id: 'video', type: 'video', name: 'Clip', path: '/clip.mp4', start: 1, duration: 1, zIndex: 2, x: 0, y: 0, width: 1, height: 1,
  opacity: 1, loop: false, audioEnabled: false, hasAudio: false, volume: 1, sourceIn: 0, sourceDuration: 1
}
const outOfRange = (tooHigh: number) => [-0.1, tooHigh, Number.NaN, Number.POSITIVE_INFINITY, null, '1']
const animationTimings = [
  ['animationDuration', 'Animation duration'], ['animationFadeIn', 'Animation fade in'], ['animationFadeOut', 'Animation fade out']
] as const
/** Name, request, expected subset of the parsed request. */
type Subset = [string, Record<string, unknown>, Record<string, unknown>]
/** Name, request, part of the error message. */
type Rejected = [string, Record<string, unknown>, string]

function savedSnapshot(marks: number[] = [1, 2]): Record<string, unknown> {
  return {
    canvas: { width: 320, height: 180, fps: 24, fit: 'contain' },
    sources: [{ id: 'source', metadata }],
    segments: [{ ...cut[0] }, { ...cut[1], transition: { effect: 'spin', duration: 0.5 } }],
    overlays: [], selectedOverlayId: null, playhead: 1, marks,
    videoTransitions: [{ id: 'range-transition', start: 0, duration: 1, into: { effect: 'fade', duration: 0.5 } }]
  }
}

describe('IPC input validation', () => {
  it('accepts bounded media metadata and rejects invalid values', () => {
    expect(parseMediaMetadata(metadata)).toEqual(metadata)
    expect(parseMediaMetadata({ ...metadata, size: 8 * 1024 * 1024 * 1024 }).size).toBe(8 * 1024 * 1024 * 1024)
    expect(() => parseMediaMetadata({ ...metadata, duration: Number.NaN })).toThrow('duration')
    expect(() => parseMediaMetadata({ ...metadata, width: -1 })).toThrow('width')
    expect(parseMediaMetadata({ ...metadata, rotation: 90 })).toEqual({ ...metadata, rotation: 90 })
    expect(() => parseMediaMetadata({ ...metadata, rotation: 360 })).toThrow('rotation')
  })

  it.each<[string, Record<string, unknown>]>([
    ['a cut with a transition and an audio overlay', { ...request, segments: cut, overlays: [audio] }],
    ['Short frame points', short],
    ['a freeze with a focus zoom', frozen],
    ['each upscale setting', { ...request, upscale: {} }],
    ...[{ mode: 'turbo' }, { mode: 'base' }, { scope: 'interpolate' }, { mode: 'base', scope: 'effects' }]
      .map((upscale): [string, Record<string, unknown>] => [`upscale ${JSON.stringify(upscale)}`, { ...request, upscale }]),
    ['text and media animation timings at their bounds', { ...request, overlays: [
      { ...text, animationDuration: 0, animationFadeIn: 5, animationFadeOut: 5 },
      { ...image, animationDuration: 0, animationFadeIn: 5, animationFadeOut: 5 },
      { ...video, animationDuration: 0, animationFadeIn: 5, animationFadeOut: 5 }] }],
    ['image and video overlays without animation', { ...request, overlays: [image, video] }],
    ['boosted audio with fades and game sound', { ...request, overlays: [boom] }],
    ['a range transition', { ...request, videoTransitions: [range] }],
    ['an into-only range transition', { ...request, videoTransitions: [{ id: range.id, start: range.start, duration: range.duration, into: range.into }] }]
  ])('accepts %s unchanged', (_name, value) => {
    expect(parseExportRequest(value)).toEqual(value)
  })

  it.each<Subset>([
    ...[0.5, 1, 2, 3, 4, 5].map((duration): Subset =>
      [`a ${duration} s freeze`, { ...frozen, segments: [{ ...freeze, duration }], focusZooms: [] }, { segments: [{ duration }] }]),
    ...[1.5, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((amount): Subset =>
      [`a ${amount}x zoom`, { ...frozen, focusZooms: [{ ...zoom, zoom: amount }] }, { focusZooms: [{ zoom: amount }] }]),
    ['a zoom transition', { ...frozen, focusZooms: [{ ...zoom, transitionDuration: 0.35 }] }, { focusZooms: [{ transitionDuration: 0.35 }] }],
    ['a half-millisecond face blur', { ...request, faceBlurs: [{ ...face, duration: 0.0005 }] }, { faceBlurs: [{ duration: 0.0005 }] }],
    ['a two-second face blur hold', { ...request, faceBlurs: [{ ...face, holdSeconds: 2 }] }, { faceBlurs: [{ holdSeconds: 2 }] }],
    ...([['style', 'blur'], ['style', 'mask'], ['detail', 'standard']] as const).map(([field, value]): Subset =>
      [`face blur ${field} ${value}`, { ...request, faceBlurs: [{ ...face, [field]: value }] }, { faceBlurs: [{ [field]: value }] }]),
    ['a 12 s fade over a whole 12 s video', {
      ...request, sources: [{ id: 'source', metadata: { ...metadata, duration: 12 } }], segments: [{ ...segment, sourceEnd: 12 }],
      videoTransitions: [{ id: 'long', start: 0, duration: 12, into: { effect: 'fade', duration: 12 } }]
    }, { videoTransitions: [{ into: { duration: 12 } }] }],
    ['a wipe', { ...request, videoTransitions: [{ ...range, into: { effect: 'wipeleft', duration: 0.5 } }] },
      { videoTransitions: [{ into: { effect: 'wipeleft' } }] }],
    ['range transitions out of order, sorted', { ...request, videoTransitions: [adjacent, earlier] },
      { videoTransitions: [{ id: 'earlier' }, { id: 'adjacent' }] }],
    ['range transitions touching within rounding', { ...request, videoTransitions: [earlier, { ...adjacent, id: 'roundoff', start: 0.99995 }] },
      { videoTransitions: [{ id: 'earlier' }, { id: 'roundoff' }] }],
    ['empty text', { ...request, overlays: [{ ...text, text: '' }] }, { overlays: [{ text: '' }] }],
    ...['none', 'pop', 'fade', 'bounce', 'shake'].map((animation): Subset =>
      [`text animation ${animation}`, { ...request, overlays: [{ ...text, animation }] }, { overlays: [{ animation }] }]),
    ...mediaAnimationPresets.flatMap((animation) => [image, video].map((overlay): Subset =>
      [`${overlay.type} animation ${animation}`, { ...request, overlays: [{ ...overlay, animation }] }, { overlays: [{ animation }] }])),
    ...[0, 0.1, 0.25, 0.5, 1].map((fadeIn): Subset =>
      [`a ${fadeIn} s fade in`, { ...request, overlays: [{ ...boom, fadeIn }] }, { overlays: [{ fadeIn }] }]),
    ...[0.5, 0.3, 0.15].map((gameAudioLevel): Subset =>
      [`game sound at ${gameAudioLevel}`, { ...request, overlays: [{ ...boom, gameAudioLevel }] }, { overlays: [{ gameAudioLevel }] }])
  ])('accepts %s', (_name, value, expected) => {
    expect(parseExportRequest(value)).toMatchObject(expected)
  })

  it.each<Rejected>([
    ...[-0.05, 1.05, Number.NaN].map((shortFramePosition): Rejected =>
      [`Short frame position ${shortFramePosition}`, { ...request, canvas: { ...request.canvas, shortFramePosition } }, 'Short frame position']),
    ...[true, false, 'yes', null, [], 1, { mode: 'rife' }, { mode: 'temporal' }, { mode: 'per-frame' }, { mode: null }, { mode: undefined },
      { mode: 60 }, { mode: 'turbo', extra: true }, { spatial: true }, { interpolateOnly: true },
      { scope: 'invalid' }, { scope: undefined }, { scope: null }, { scope: 'interpolate', mode: 'turbo' }]
      .map((upscale): Rejected => [`upscale ${JSON.stringify(upscale)}`, { ...request, upscale }, 'Upscaling']),
    ['an audio segment kind', { ...request, segments: [{ ...cut[0], kind: 'audio' }, cut[1]] }, 'Segment kind'],
    ['a reversed segment', { ...request, segments: [{ ...segment, sourceStart: 2, sourceEnd: 1 }] }, 'positive'],
    ['an unknown transition', { ...request, segments: [cut[0], { ...cut[1], transition: { effect: 'invalid-transition', duration: 1 } }] },
      'Transition effect'],
    ['a transition longer than its segments', { ...request, segments: [cut[0], { ...cut[1], transition: { effect: 'fade', duration: 4 } }] },
      'Transition duration'],
    ['a transition into the first segment', { ...request, segments: [{ ...cut[0], transition: { effect: 'fade', duration: 0.5 } }] }, 'first timeline segment'],
    ['volume 5', { ...request, overlays: [{ ...audio, volume: 5 }] }, 'volume'],
    ['an unknown source', { ...short, segments: [{ ...segment, sourceId: 'missing' }] }, 'unknown video source'],
    ['a stretched canvas', { ...short, canvas: { ...short.canvas, fit: 'stretch' } }, 'Canvas fit'],
    ['duplicate sources', { ...request, sources: [{ id: 'source', metadata }, { id: 'source', metadata }] }, 'unique'],
    ['Short frame points on a landscape canvas', { ...short, canvas: request.canvas }, 'YouTube Short'],
    ['a Short frame point past the edge', { ...short, shortFramePoints: [{ id: 'bad', time: 0, position: 1.1 }] }, 'position'],
    ['Short frame points closer than rounding',
      { ...short, shortFramePoints: [{ id: 'one', time: 1, position: 0 }, { id: 'two', time: 1.00001, position: 1 }] }, 'unique times'],
    ['202 Short frame points',
      { ...short, shortFramePoints: Array.from({ length: 202 }, (_, index) => ({ id: `point-${index}`, time: index / 100, position: 0.5 })) },
      'at most 201'],
    ['a legacy move upwards', { ...legacyShort, shortFrameMoves: [{ id: 'bad', start: 0, duration: 1, direction: 'up' }] }, 'direction'],
    ['overlapping legacy moves', { ...legacyShort, shortFrameMoves: [
      { id: 'one', start: 0, duration: 2, direction: 'left' }, { id: 'two', start: 1, duration: 1, direction: 'right' }] }, 'overlap'],
    ['a legacy move past the end', { ...legacyShort, shortFrameMoves: [{ id: 'past-end', start: 2.5, duration: 1, direction: 'right' }] }, 'past the timeline'],
    ['frame points with a legacy position',
      { ...short, shortFramePoints: [{ id: 'point', time: 1, position: 0.5 }], canvas: { ...short.canvas, shortFramePosition: 0.5 } }, 'combined'],
    ['duplicate overlay IDs', { ...request, overlays: [{ ...audio, start: 0 }, { ...audio, start: 1 }] }, 'Overlay IDs must be unique'],
    ['duplicate segment IDs', { ...request, segments: [{ ...segment, sourceEnd: 1 }, { ...segment, sourceStart: 1, sourceEnd: 2 }] },
      'Timeline segment IDs must be unique'],
    ['duplicate focus zoom IDs', { ...request, focusZooms: [zoom, { ...zoom, start: 1 }] }, 'Focus zoom IDs must be unique'],
    ['a 6 s freeze', { ...frozen, segments: [{ ...freeze, duration: 6 }] }, 'Freeze duration'],
    ['a freeze past its source', { ...frozen, segments: [{ ...freeze, sourceTime: 4 }] }, 'Freeze source time'],
    ['a 1.25x zoom', { ...frozen, focusZooms: [{ ...zoom, zoom: 1.25 }] }, 'amount'],
    ['a focus left of the frame', { ...frozen, focusZooms: [{ ...zoom, focusX: -1 }] }, 'Focus x'],
    ...[0.049, 5.001, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, null, '0.5'].map((transitionDuration): Rejected =>
      [`zoom transition ${transitionDuration}`, { ...frozen, focusZooms: [{ ...zoom, transitionDuration }] }, 'transition duration']),
    ['overlapping zooms', { ...frozen, focusZooms: [zoom, { ...zoom, id: 'overlap' }] }, 'overlap'],
    ['a bad replay group', { ...frozen, segments: [{ ...freeze, replayGroupId: 'bad replay!' }] }, 'Replay group ID'],
    ['a zero-length face blur', { ...request, faceBlurs: [{ ...face, duration: 0 }] }, 'Face blur duration'],
    ...([['sensitivity', 'Face blur sensitivity', 1.1], ['holdSeconds', 'Face blur hold seconds', 2.01], ['strength', 'Face blur strength', 1.1]] as const)
      .flatMap(([field, label, tooHigh]) => outOfRange(tooHigh).map((value): Rejected =>
        [`face blur ${field} ${String(value)}`, { ...request, faceBlurs: [{ ...face, [field]: value }] }, label])),
    ['a tiny face blur detail', { ...request, faceBlurs: [{ ...face, detail: 'tiny' }] }, 'Face blur detail'],
    ['a circle face blur', { ...request, faceBlurs: [{ ...face, style: 'circle' }] }, 'Face blur style'],
    ['a face blur past the end', { ...request, faceBlurs: [{ ...face, start: 2.5 }] }, 'extends past'],
    ['overlapping face blurs', { ...request, faceBlurs: [face, { ...face, id: 'second', start: 1 }] }, 'overlap'],
    ['duplicate face blur IDs', { ...request, faceBlurs: [face, { ...face, start: 2 }] }, 'unique'],
    ['101 face blurs', { ...request, faceBlurs: Array(101).fill(face) }, 'at most 100'],
    ['overlapping range transitions', { ...request, videoTransitions: [earlier, { ...adjacent, id: 'overlap', start: 0.9 }] }, 'overlap'],
    ['range transitions overlapping beyond rounding',
      { ...request, videoTransitions: [earlier, { ...adjacent, id: 'just-overlap', start: 0.99989 }] }, 'overlap'],
    ['range transitions that are not an array', { ...request, videoTransitions: 'bad' }, 'array'],
    ['a range transition past the end', { ...request, videoTransitions: [{ ...range, start: 2 }] }, 'past'],
    ['an unknown range effect', { ...request, videoTransitions: [{ ...range, into: { effect: 'bogus', duration: 0.5 } }] }, 'not supported'],
    ['a range transition with neither end', { ...request, videoTransitions: [{ ...range, into: undefined, out: undefined }] }, 'start or end'],
    ['duplicate range transition IDs', { ...request, videoTransitions: [range, { ...range }] }, 'unique'],
    ['a spinning text', { ...request, overlays: [{ ...text, animation: 'spin' }] }, 'Text animation'],
    ['a text bitmap anchored off the canvas',
      { ...request, overlays: [{ ...text, renderedTextBitmap: { ...text.renderedTextBitmap, anchorX: 999 } }] }, 'anchor x'],
    ['a text bitmap that is not a PNG', { ...request, overlays: [{ ...text, renderedTextBitmap: { ...text.renderedTextBitmap, dataUrl: 'bad' } }] }, 'PNG'],
    ...animationTimings.flatMap(([field, label]) => [text, image, video].flatMap((overlay) => outOfRange(5.1).map((value): Rejected =>
      [`${overlay.type} ${field} ${String(value)}`, { ...request, overlays: [{ ...overlay, [field]: value }] }, label]))),
    ['a spinning image', { ...request, overlays: [{ ...image, animation: 'spin' }] }, 'Media animation'],
    ['a null video animation', { ...request, overlays: [{ ...video, animation: null }] }, 'Media animation'],
    ['a fade out longer than its fade in allows', { ...request, overlays: [{ ...boom, fadeOut: 0.2 }] }, 'Fade out'],
    ['game sound at 0.2', { ...request, overlays: [{ ...boom, gameAudioLevel: 0.2 }] }, 'Game audio level'],
    ['a text game-sound switch', { ...request, overlays: [{ ...boom, duckGameAudio: 'yes' }] }, 'Lower game sound'],
    ['enabled audio of a silent video', { ...request, overlays: [{ ...video, id: 'silent', start: 0, audioEnabled: true }] }, 'no audio stream']
  ])('rejects %s', (_name, value, message) => {
    expect(() => parseExportRequest(value)).toThrow(message)
  })

  it('migrates a global Short frame position and legacy moves into frame points', () => {
    const migratedGlobal = parseExportRequest({
      ...request, segments: [segment], canvas: { width: 1080, height: 1920, fps: 24, fit: 'cover', shortFramePosition: 0.45 }
    })
    expect(migratedGlobal.canvas.shortFramePosition).toBeUndefined()
    expect(migratedGlobal.shortFramePoints).toEqual([{ id: 'short-frame-initial', time: 0, position: 0.45 }])
    const legacy = parseExportRequest({
      ...legacyShort,
      shortFrameMoves: [{ id: 'left', start: 0, duration: 1, direction: 'left' }, { id: 'right', start: 2, duration: 1, direction: 'right' }]
    })
    expect(legacy.shortFramePoints).toEqual([
      { id: 'short-frame-legacy-0-start', time: 0, position: 0.5 },
      { id: 'short-frame-legacy-0-end', time: 1, position: 0 },
      { id: 'short-frame-legacy-1-start', time: 2, position: 0 },
      { id: 'short-frame-legacy-1-end', time: 3, position: 1 }
    ])
    expect(legacy).not.toHaveProperty('shortFrameMoves')
    const clampedLegacy = parseExportRequest({ ...legacyShort, shortFrameMoves: [{ id: 'near-end', start: 2.99995, duration: 0.0001, direction: 'right' }] })
    expect(clampedLegacy.shortFramePoints?.at(-1)?.time).toBe(3)
  })

  it('validates restorable editor state', () => {
    const saved = savedSnapshot()
    expect(parseSavedSession(saved)).toEqual(saved)
    expect(parseSavedSession({ ...saved, upscale: {} })).not.toHaveProperty('upscale')
    expect(parseSavedSession({ ...saved, dirty: true })).toEqual(saved)
    const legacyOverlay = { ...audio, start: 2.5, sourceIn: 0, sourceDuration: 1 }
    expect(parseSavedSession({ ...saved, overlays: [legacyOverlay] }).overlays).toEqual([legacyOverlay])
    const savedWithHistory = { ...saved, history: [{ ...saved, playhead: 0, marks: [] }], future: [{ ...saved, playhead: 2 }] }
    expect(parseSavedSession(savedWithHistory)).toEqual(savedWithHistory)
    const faceEffect = { ...face, sensitivity: 0, holdSeconds: 2 }
    expect(parseSavedSession({ ...saved, faceBlurs: [faceEffect] })).toEqual({ ...saved, faceBlurs: [faceEffect] })
    for (const [value, message] of [
      [{ history: Array(51).fill(saved) }, 'Undo history'], [{ playhead: 4 }, 'Playhead'], [{ marks: 'bad' }, 'Marks'],
      [{ faceBlurs: [{ ...faceEffect, holdSeconds: 2.01 }] }, 'Face blur hold seconds'],
      [{ videoTransitions: [{ id: 'first-range', start: 0, duration: 1, into: { effect: 'fade', duration: 0.5 } },
        { id: 'overlap-range', start: 0.5, duration: 1, out: { effect: 'hblur', duration: 0.5 } }] }, 'overlap']
    ] as const) expect(() => parseSavedSession({ ...saved, ...value })).toThrow(message)
  })

  it('migrates legacy mark fields through the current snapshot and undo/redo history', () => {
    const current = savedSnapshot()
    const legacyBase: Record<string, unknown> = { ...current }
    delete legacyBase.marks
    const legacy = {
      ...legacyBase,
      cutPoints: [1, 2],
      history: [{ ...legacyBase, playhead: 0, cutPoints: [] }],
      future: [{ ...legacyBase, playhead: 2, cutPoints: [1] }]
    }
    expect(parseSavedSession(legacy)).toEqual({
      ...current,
      history: [{ ...current, playhead: 0, marks: [] }],
      future: [{ ...current, playhead: 2, marks: [1] }]
    })
    expect(parseSavedSession({ ...legacy, marks: [2] })).toMatchObject({ marks: [2] })
    for (const marks of ['bad', null, undefined]) expect(() => parseSavedSession({ ...legacy, marks })).toThrow('Marks')
  })

  it('migrates legacy Short framing into explicit points, including the full legacy bound', () => {
    const legacyMoves = Array.from({ length: 100 }, (_, index) => ({
      id: `move-${index}`, start: index * 3 + 1, duration: 1, direction: index % 2 === 0 ? 'left' : 'right'
    }))
    const legacy = {
      canvas: { width: 1080, height: 1920, fps: 24, fit: 'cover', shortFramePosition: 0.3 },
      sources: [{ id: 'source', metadata: { ...metadata, duration: 301 } }],
      segments: [{ ...segment, sourceEnd: 301 }],
      overlays: [], selectedOverlayId: null, playhead: 0, marks: [], shortFrameMoves: legacyMoves
    }
    const migrated = parseSavedSession(legacy)
    expect(migrated.canvas.shortFramePosition).toBeUndefined()
    expect(migrated.shortFramePoints).toHaveLength(201)
    expect(migrated.shortFramePoints?.[0]).toEqual({ id: 'short-frame-initial', time: 0, position: 0.3 })
    expect(migrated).not.toHaveProperty('shortFrameMoves')
    expect(parseExportRequest({ ...migrated, outputPath: '/short.mp4' }).shortFramePoints).toHaveLength(201)
  })

  it('allows only plain MP4 export names', () => {
    expect(parseDefaultName('holiday-edited.mp4')).toBe('holiday-edited.mp4')
    expect(() => parseDefaultName('../escape.mp4')).toThrow('MP4 filename')
    expect(() => parseDefaultName('video.mkv')).toThrow('MP4 filename')
  })
})
