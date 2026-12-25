import { describe, expect, it } from 'vitest'
import { parseExportRequest, parseSavedSession } from './validation'

// The renderer builds timeline times by floating-point sums, so two routes to the same time differ in the last bit.
const frame = (index: number): number => index / 30

function source(id: string, duration: number): Record<string, unknown> {
  return { id, metadata: { path: `/${id}.mp4`, name: `${id}.mp4`, size: 10, modifiedAt: 100, duration,
    width: 320, height: 180, fps: 30, videoCodec: 'h264', hasAudio: true } }
}

function request(fields: Record<string, unknown>): Record<string, unknown> {
  return {
    canvas: { width: 320, height: 180, fps: 30, fit: 'contain' }, sources: [source('main', 63.4)],
    outputPath: '/edited.mp4', overlays: [],
    segments: [{ id: 'all', sourceId: 'main', sourceStart: 0, sourceEnd: 63.4 }],
    ...fields
  }
}

const blur = { id: 'face', sensitivity: 0.75, detail: 'small', holdSeconds: 0.4, strength: 0.8, style: 'pixelate' }
const zoom = { zoom: 2, focusX: 0.5, focusY: 0.5 }

describe('timeline rounding tails', () => {
  it('accepts a face blur over the whole video after a freeze and clamps it to the total', () => {
    const frozen = request({
      segments: [
        { id: 'head', sourceId: 'main', sourceStart: 0, sourceEnd: frame(2) },
        { kind: 'freeze', id: 'freeze', sourceId: 'main', sourceTime: frame(2), duration: 1 },
        { id: 'tail', sourceId: 'main', sourceStart: frame(2), sourceEnd: 63.4 }
      ],
      faceBlurs: [{ ...blur, start: 0, duration: 63.4 + 1 }]
    })
    const total = frame(2) + 1 + (63.4 - frame(2))
    expect(total).toBeLessThan(63.4 + 1)
    expect(parseExportRequest(frozen).faceBlurs?.[0]?.duration).toBe(total)
  })

  it('accepts focus zooms that touch within a rounding tail', () => {
    const touching = request({ focusZooms: [
      { ...zoom, id: 'first', start: frame(13), duration: frame(108) - frame(13) },
      { ...zoom, id: 'second', start: frame(108), duration: frame(203) - frame(108) }
    ] })
    expect(frame(13) + (frame(108) - frame(13))).toBeGreaterThan(frame(108))
    expect(parseExportRequest(touching).focusZooms).toHaveLength(2)
  })

  it('accepts and clamps a segment end that passes its source by a rounding tail', () => {
    const cut = frame(26)
    const inserted = request({
      sources: [source('main', 63.4), source('clip', 7.3)],
      segments: [
        { id: 'all', sourceId: 'main', sourceStart: 0, sourceEnd: 63.4 },
        { id: 'clip', sourceId: 'clip', sourceStart: cut, sourceEnd: cut + (7.3 - cut) }
      ]
    })
    expect(cut + (7.3 - cut)).toBeGreaterThan(7.3)
    expect(parseExportRequest(inserted).segments[1]).toMatchObject({ sourceEnd: 7.3 })
  })

  it('accepts and clamps the playhead and marks at the end of a summed timeline in saved sessions', () => {
    const end = 63.4 + 0.00000000001
    const saved = parseSavedSession({ ...request({}), selectedOverlayId: null, playhead: end, marks: [end],
      history: [{ ...request({}), selectedOverlayId: null, playhead: end, marks: [] }] })
    expect(saved.playhead).toBe(63.4)
    expect(saved.marks).toEqual([63.4])
  })

  it('still rejects values beyond the tolerance', () => {
    expect(() => parseExportRequest(request({ faceBlurs: [{ ...blur, start: 0, duration: 63.5 }] }))).toThrow('Face blur duration')
    expect(() => parseExportRequest(request({ focusZooms: [
      { ...zoom, id: 'first', start: 0, duration: 2 }, { ...zoom, id: 'second', start: 1.99, duration: 1 }
    ] }))).toThrow('overlap')
    expect(() => parseExportRequest(request({ segments: [{ id: 'all', sourceId: 'main', sourceStart: 0, sourceEnd: 63.41 }] })))
      .toThrow('Segment end')
  })
})
