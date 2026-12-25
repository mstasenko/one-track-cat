import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useEditorStore } from './store'
import { createSession, timelineDuration } from './timeline'
import { insertSourceAtOutputTime } from './segment-ranges'
import { restoredEditorState, savedSession } from './store-session'
import { applySpeedToOutputRange } from './speed'

const sourceMeta = {
  path: '/source.mp4', name: 'source.mp4', size: 1, modifiedAt: 1, duration: 10,
  width: 1920, height: 1080, fps: 60, videoCodec: 'h264', hasAudio: true
}

beforeEach(() => {
  const session = createSession(sourceMeta)
  session.marks = [2, 5]
  useEditorStore.setState({ session, history: [], future: [] })
})

describe('video end transitions in the editor store', () => {
  it('applies, replaces without duplicates, and removes start/end transitions without requiring marks', () => {
    const plain = createSession(sourceMeta)
    useEditorStore.setState({ session: plain, history: [], future: [] })

    useEditorStore.getState().applyVideoTransition('start', { effect: 'fade', duration: 1 })
    useEditorStore.getState().applyVideoTransition('start', { effect: 'coderain', duration: 2 })
    useEditorStore.getState().applyVideoTransition('end', { effect: 'hblur', duration: 1.5 })
    useEditorStore.getState().applyVideoTransition('end', { effect: 'rainbowtrail', duration: 2 })

    const effects = useEditorStore.getState().session?.videoTransitions
    expect(effects).toHaveLength(2)
    expect(effects?.[0]).toMatchObject({ start: 0, duration: 2, into: { effect: 'coderain', duration: 2 } })
    expect(effects?.[1]).toMatchObject({ start: 8, duration: 2, out: { effect: 'rainbowtrail', duration: 2 } })

    useEditorStore.getState().applyVideoTransition('end', undefined)
    expect(useEditorStore.getState().session?.videoTransitions).toEqual([
      expect.objectContaining({ start: 0, duration: 2, into: { effect: 'coderain', duration: 2 } })
    ])
  })

  it('keeps intro pinned at 00:00 and outro pinned at the end when inserting clips or removing ranges', () => {
    const plain = createSession(sourceMeta)
    useEditorStore.setState({ session: plain, history: [], future: [] })
    useEditorStore.getState().applyVideoTransition('start', { effect: 'fade', duration: 2 })
    useEditorStore.getState().applyVideoTransition('end', { effect: 'cyberglitch', duration: 1.5 })

    const extraSource = {
      id: 'extra',
      metadata: { ...sourceMeta, path: '/extra.mp4', name: 'extra.mp4', duration: 4 },
      playbackPath: '/extra.mp4',
      waveform: []
    }
    // Prepend 4s clip at 00:00 -> total becomes 14s; intro stays [0, 2], outro moves to [12.5, 14].
    const initial = useEditorStore.getState().session
    if (!initial) throw new Error('session missing')
    const withPrepend = insertSourceAtOutputTime(initial, extraSource, 0, {})
    expect(withPrepend.videoTransitions).toEqual([
      expect.objectContaining({ start: 0, duration: 2, into: { effect: 'fade', duration: 2 } }),
      expect.objectContaining({ start: 12.5, duration: 1.5, out: { effect: 'cyberglitch', duration: 1.5 } })
    ])

    // Append 4s clip at 14s -> total becomes 18s; intro stays [0, 2], outro moves to [16.5, 18].
    const withAppend = insertSourceAtOutputTime(withPrepend, { ...extraSource, id: 'extra2' }, 14, {})
    expect(withAppend.videoTransitions).toEqual([
      expect.objectContaining({ start: 0, duration: 2, into: { effect: 'fade', duration: 2 } }),
      expect.objectContaining({ start: 16.5, duration: 1.5, out: { effect: 'cyberglitch', duration: 1.5 } })
    ])

    // Remove [0, 3] at the start and [12, 15] at the end via store -> intro & outro remain pinned to the whole video.
    useEditorStore.setState({ session: { ...withAppend, marks: [3], playhead: 1 }, history: [], future: [] })
    useEditorStore.getState().removeMarked(null)
    expect(useEditorStore.getState().session?.videoTransitions).toEqual([
      expect.objectContaining({ start: 0, duration: 2, into: { effect: 'fade', duration: 2 } }),
      expect.objectContaining({ start: 13.5, duration: 1.5, out: { effect: 'cyberglitch', duration: 1.5 } })
    ])

    // Remove at the end -> outro re-anchors to the new end of the 12s video.
    const current = useEditorStore.getState().session
    if (!current) throw new Error('session missing')
    useEditorStore.setState({ session: { ...current, marks: [12], playhead: 14 }, history: [], future: [] })
    useEditorStore.getState().removeMarked(null)
    expect(useEditorStore.getState().session?.videoTransitions).toEqual([
      expect.objectContaining({ start: 0, duration: 2, into: { effect: 'fade', duration: 2 } }),
      expect.objectContaining({ start: 10.5, duration: 1.5, out: { effect: 'cyberglitch', duration: 1.5 } })
    ])
  })

  it('supports custom cut transitions on removeMarked', () => {
    const plain = createSession({
      path: '/source.mp4', name: 'source.mp4', size: 1, modifiedAt: 1, duration: 10,
      width: 1920, height: 1080, fps: 60, videoCodec: 'h264', hasAudio: true
    })
    const marked = { ...plain, marks: [3, 6], playhead: 4 }
    useEditorStore.setState({ session: marked, history: [], future: [] })
    useEditorStore.getState().removeMarked({ effect: 'coderain', duration: 1.5 })
    const joined = useEditorStore.getState().session?.segments[1]
    expect(joined?.kind !== 'freeze' ? joined?.transition : undefined).toEqual({ effect: 'coderain', duration: 1.5 })

    useEditorStore.setState({ session: marked, history: [], future: [] })
    useEditorStore.getState().removeMarked(null)
    const hardCut = useEditorStore.getState().session?.segments[1]
    expect(hardCut?.kind !== 'freeze' ? hardCut?.transition : undefined).toBeUndefined()

    // Cutting at the start of a multi-segment timeline must not overwrite downstream transitions.
    const sourceId = plain.sources[0]?.id ?? 'source'
    const multi = {
      ...plain,
      segments: [
        { id: 'a', sourceId, sourceStart: 0, sourceEnd: 5 },
        { id: 'b', sourceId, sourceStart: 5, sourceEnd: 10, transition: { effect: 'rainbowtrail' as const, duration: 1 } }
      ],
      marks: [2],
      playhead: 1
    }
    useEditorStore.setState({ session: multi, history: [], future: [] })
    useEditorStore.getState().removeMarked({ effect: 'fade', duration: 0.5 })
    const preserved = useEditorStore.getState().session?.segments[1]
    expect(preserved?.kind !== 'freeze' ? preserved?.transition : undefined).toEqual({ effect: 'rainbowtrail', duration: 1 })

    useEditorStore.setState({ session: multi, history: [], future: [] })
    useEditorStore.getState().removeMarked(null)
    const preservedHard = useEditorStore.getState().session?.segments[1]
    expect(preservedHard?.kind !== 'freeze' ? preservedHard?.transition : undefined).toEqual({ effect: 'rainbowtrail', duration: 1 })
  })

  it('keeps explicit None hard cuts across save/restore and scales transitions on speed-up without reload drift', async () => {
    const plain = createSession({ ...sourceMeta, duration: 3 })
    const marked = { ...plain, marks: [1, 2], playhead: 1.5 }
    useEditorStore.setState({ session: marked, history: [], future: [] })
    useEditorStore.getState().removeMarked(null)
    const afterHardCut = useEditorStore.getState().session
    if (!afterHardCut) throw new Error('missing session')
    expect(afterHardCut.segments[1]?.kind !== 'freeze' ? afterHardCut.segments[1]?.transition : undefined).toBeUndefined()

    const previousOtc = (window as unknown as { otc?: unknown }).otc
    ;(window as unknown as { otc: unknown }).otc = {
      getPathUrl: vi.fn((path: string) => Promise.resolve(`media://${path}`))
    }
    try {
      const saved = savedSession(afterHardCut)
      const restored = await restoredEditorState(saved)
      expect(restored.session.segments[1]?.kind !== 'freeze' ? restored.session.segments[1]?.transition : undefined).toBeUndefined()
      expect(timelineDuration(restored.session.segments)).toBeCloseTo(2)

      // Speeding up a clip with a trailing transition scales its transition handle instead of shortening on reload.
      const base = createSession(sourceMeta)
      const extra = { id: 'extra', metadata: { ...sourceMeta, path: '/extra.mp4', name: 'extra.mp4', duration: 4 }, playbackPath: '/extra.mp4', waveform: [] }
      const appended = insertSourceAtOutputTime(base, extra, 10, { into: { effect: 'vortex', duration: 1 } })
      const sped = applySpeedToOutputRange(appended, 0, 9, 2)
      const seg1 = sped.segments[1]
      expect(seg1?.kind !== 'freeze' ? seg1?.transition : undefined).toEqual({ effect: 'vortex', duration: 0.5 })
      const restoredSped = await restoredEditorState(savedSession(sped))
      expect(timelineDuration(restoredSped.session.segments)).toBeCloseTo(timelineDuration(sped.segments))
    } finally {
      ;(window as unknown as { otc?: unknown }).otc = previousOtc
    }
  })
})
