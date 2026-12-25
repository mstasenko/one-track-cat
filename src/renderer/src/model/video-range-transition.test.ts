import { describe, expect, it, vi } from 'vitest'
import { effectiveEndTransitionDuration, findVideoEndTransition, reanchorVideoEndTransitions, replaceVideoEndTransition, videoRangeStyleAtTime } from './video-range-transition'

vi.stubGlobal('crypto', { randomUUID: () => 'test' })

describe('video range transitions', () => {
  it('applies, replaces, and removes start (intro) and end (outro) transitions independently', () => {
    const withIntro = replaceVideoEndTransition([], 10, 'start', { effect: 'fade', duration: 2 })
    expect(withIntro).toEqual([
      { id: 'video-transition-test', start: 0, duration: 2, into: { effect: 'fade', duration: 2 } }
    ])
    expect(findVideoEndTransition(withIntro, 10, 'start')).toEqual({ effect: 'fade', duration: 2 })
    expect(findVideoEndTransition(withIntro, 10, 'end')).toBeUndefined()
    // Reapplying the identical intro is a no-op (avoids spurious Undo entries).
    expect(replaceVideoEndTransition(withIntro, 10, 'start', { effect: 'fade', duration: 2 })).toBe(withIntro)

    const withBoth = replaceVideoEndTransition(withIntro, 10, 'end', { effect: 'coderain', duration: 1.5 })
    expect(withBoth).toHaveLength(2)
    expect(withBoth[1]).toMatchObject({ start: 8.5, duration: 1.5, out: { effect: 'coderain', duration: 1.5 } })
    expect(findVideoEndTransition(withBoth, 10, 'end')).toEqual({ effect: 'coderain', duration: 1.5 })

    // Replacing intro preserves outro cleanly.
    const updatedIntro = replaceVideoEndTransition(withBoth, 10, 'start', { effect: 'cyberglitch', duration: 1 })
    expect(updatedIntro).toHaveLength(2)
    expect(updatedIntro[0]).toMatchObject({ start: 0, duration: 1, into: { effect: 'cyberglitch', duration: 1 } })
    expect(updatedIntro[1]).toMatchObject({ start: 8.5, duration: 1.5, out: { effect: 'coderain', duration: 1.5 } })

    // Removing intro leaves outro untouched; removing outro leaves empty list.
    const onlyOutro = replaceVideoEndTransition(updatedIntro, 10, 'start', undefined)
    expect(onlyOutro).toHaveLength(1)
    expect(onlyOutro[0]).toMatchObject({ start: 8.5, duration: 1.5 })
    expect(replaceVideoEndTransition(onlyOutro, 10, 'end', undefined)).toEqual([])
  })

  it('clamps durations to video length, rejects sub-0.05s second edges, and trims overlapping opposite ends cleanly', () => {
    const clamped = replaceVideoEndTransition([], 1.5, 'start', { effect: 'fade', duration: 5 })
    expect(clamped[0]).toMatchObject({ start: 0, duration: 1.5, into: { duration: 1.5 } })

    // Adding a 1s outro onto a 3s clip that has a 2.5s intro trims the intro to 2s so both fit.
    const intro = replaceVideoEndTransition([], 3, 'start', { effect: 'fade', duration: 2.5 })
    const both = replaceVideoEndTransition(intro, 3, 'end', { effect: 'dissolve', duration: 1 })
    expect(both).toHaveLength(2)
    expect(both[0]).toMatchObject({ start: 0, duration: 2, into: { duration: 2 } })
    expect(both[1]).toMatchObject({ start: 2, duration: 1, out: { duration: 1 } })

    // On a 0.08s clip with an intro, a second edge cannot reach 0.05s and reports 0 effective duration.
    const tinyIntro = replaceVideoEndTransition([], 0.08, 'start', { effect: 'fade', duration: 0.08 })
    expect(effectiveEndTransitionDuration(tinyIntro, 0.08, 'end', 1)).toBe(0)
    expect(replaceVideoEndTransition(tinyIntro, 0.08, 'end', { effect: 'fade', duration: 1 })).toBe(tinyIntro)
    expect(replaceVideoEndTransition([], 0, 'start', { effect: 'fade', duration: 1 })).toEqual([])
  })

  it('re-anchors intro and outro transitions to the whole video start/end and clamps on very short timelines', () => {
    const prev = [
      { id: 'intro', start: 0, duration: 2, into: { effect: 'fade' as const, duration: 2 } },
      { id: 'outro', start: 8, duration: 2, out: { effect: 'coderain' as const, duration: 2 } }
    ]
    const shifted = [
      { id: 'intro', start: 4, duration: 2, into: { effect: 'fade' as const, duration: 2 } },
      { id: 'outro', start: 12, duration: 2, out: { effect: 'coderain' as const, duration: 2 } }
    ]
    const anchored = reanchorVideoEndTransitions(prev, 10, shifted, 14)
    expect(anchored).toEqual([
      { id: 'intro', start: 0, duration: 2, into: { effect: 'fade', duration: 2 } },
      { id: 'outro', start: 12, duration: 2, out: { effect: 'coderain', duration: 2 } }
    ])

    // Shortening a 10s video with 2s intro + 2s outro down to 3s fits both cleanly without overlap.
    const tightened = reanchorVideoEndTransitions(prev, 10, [], 3)
    expect(tightened).toEqual([
      { id: 'intro', start: 0, duration: 1.5, into: { effect: 'fade', duration: 1.5 } },
      { id: 'outro', start: 1.5, duration: 1.5, out: { effect: 'coderain', duration: 1.5 } }
    ])
  })

  it('previews fades and blur only near the selected edges', () => {
    const effects = [{
      id: 'effect', start: 2, duration: 4,
      into: { effect: 'fade' as const, duration: 1 },
      out: { effect: 'hblur' as const, duration: 1 }
    }]
    expect(videoRangeStyleAtTime(effects, 2).opacity).toBe(0)
    expect(videoRangeStyleAtTime(effects, 2.25).opacity).toBeCloseTo(0.15625)
    expect(videoRangeStyleAtTime(effects, 4)).toEqual({})
    expect(videoRangeStyleAtTime(effects, 6).filter).toBe('blur(18px)')
  })
})
