import { describe, expect, it } from 'vitest'
import { collectExclamationTurns, emptyFrame, type SpeechFrame } from './speech-events'

const voiced = { level: 1.4, energy: 20, onset: 0.9, tone: 0.7, power: 0.5 }

/** 200 frames at 100 fps with a voiced burst of 25 frames around the cheer at frame 100. */
function frames(burst: Partial<SpeechFrame> = voiced, burstFrames = 25, lift = 0.9): SpeechFrame[] {
  return Array.from({ length: 200 }, (_, i) => ({
    ...emptyFrame,
    time: i / 100,
    ...(Math.abs(i - 100) * 2 < burstFrames ? burst : {}),
    lift: i === 100 ? lift : 0
  }))
}

describe('exclamation turns', () => {
  const afterRest = [{ start: 60, end: 90 }]

  it('turns toward the mouse on a loud cheer right after a long rest', () => {
    expect(collectExclamationTurns(frames(), [100], afterRest, () => ({ mouseX: -0.3 })))
      .toEqual([{ time: 1, kind: 'exclamation', yaw: -58 }])
    expect(collectExclamationTurns(frames(), [100], afterRest, () => ({}))[0]?.yaw).toBe(58)
  })

  it.each([
    ['a weak lift', frames(voiced, 25, 0.8), afterRest],
    ['a short rest', frames(), [{ start: 75, end: 90 }]],
    ['a rest too long ago', frames(), [{ start: 20, end: 60 }]],
    ['a rest after the cheer', frames(), [{ start: 110, end: 150 }]],
    ['no strong frame in the burst', frames({ ...voiced, level: 1.2 }), afterRest],
    ['fewer than 15 toned frames', frames(voiced, 13), afterRest]
  ])('ignores a cheer with %s', (_name, speech, rests) => {
    expect(collectExclamationTurns(speech, [100], rests, () => ({ mouseX: 1 }))).toEqual([])
  })
})
