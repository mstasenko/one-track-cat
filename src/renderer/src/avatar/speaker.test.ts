import { describe, expect, it } from 'vitest'
import type { AvatarAiSpeechTrack, AvatarSpeechRawFrame } from '@shared/types'
import { performFromRawFrames } from './speech'
import { aiVoiceSpans } from './reactions'

const zeros = new Array<number>(900).fill(0)
const track: AvatarAiSpeechTrack = {
  frameRate: 100, hardware: 'CPU', separated: false,
  vad: zeros, seal: zeros, open: zeros, spread: zeros, round: zeros,
  hap: zeros, ang: zeros, sad: zeros, swearSpans: []
}

function burst(loud: boolean): AvatarSpeechRawFrame[] {
  return zeros.map((_, i) => ({
    time: i / 100, energy: loud && i >= 100 && i < 150 ? 42 : 0,
    f0: loud && i >= 100 && i < 150 ? 320 : 0,
    bands: [0.08, 0.13, 0.08, 0.11, 0.42, 0.18]
  }))
}

describe('AI speaker ownership', () => {
  it('blocks DSP reactions upstream while preserving ambient motion and hard VAD seals', () => {
    const raw = burst(true)
    const ungated = performFromRawFrames(raw, undefined, undefined, { aiTrack: track })
    expect(ungated.pose(1.1)).toMatchObject({ open: 0, spread: 0, round: 0 })
    expect(ungated.reactions.some((cue) => cue.kind === 'startle')).toBe(true)
    const options = { aiTrack: { ...track, mainVoice: zeros } }
    const suppressed = performFromRawFrames(raw, undefined, undefined, options)
    const quiet = performFromRawFrames(burst(false), undefined, undefined, options)
    expect(suppressed.reactions).toEqual([])
    expect(suppressed.turns).toEqual(quiet.turns)
    for (const t of [0.95, 1, 1.1, 1.25, 1.5, 1.8, 3, 4]) {
      expect(suppressed.pose(t)).toEqual(quiet.pose(t))
      expect(suppressed.pose(t)).toMatchObject({ open: 0, spread: 0, round: 0, coverMouth: 0 })
    }
    expect(raw[100]?.energy).toBe(42)
    expect(aiVoiceSpans(options.aiTrack)).toEqual([{ start: 0, end: 9 }])
  })

  it('retains the main vowel and the old DSP path without an ownership curve', () => {
    const ones = zeros.map(() => 1)
    const aiTrack = { ...track, vad: ones, mainVoice: ones, open: ones }
    const raw = burst(true)
    const main = performFromRawFrames(raw, undefined, undefined, { aiTrack })
    expect(main.pose(1.2).open).toBeGreaterThan(0.5)
    expect(main.frames).toEqual(performFromRawFrames(raw).frames)
  })
})
