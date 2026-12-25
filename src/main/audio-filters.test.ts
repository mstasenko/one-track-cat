import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Overlay } from '../types'
import { addAudioOverlayFilters, overlayVolumeExpression } from './audio-filters'

const ffmpeg = join(process.cwd(), 'node_modules', 'ffmpeg-static', 'ffmpeg')

const audio = (patch: Partial<Extract<Overlay, { type: 'audio' }>> = {}): Extract<Overlay, { type: 'audio' }> => ({
  id: 'audio', type: 'audio', name: 'Boom', path: '/boom.wav', start: 1, duration: 0.4,
  zIndex: 1, volume: 2, sourceIn: 0.25, ...patch
})

function narration(id: string, start: number, duration: number): Extract<Overlay, { type: 'audio' }> {
  return {
    id, type: 'audio', name: id, path: `/${id}.wav`, start, duration,
    zIndex: 1, volume: 1, sourceIn: 0, narration: { draftId: '00000000-0000-4000-8000-000000000001', enabled: true }
  }
}

function renderPcm(graph: string, overlaySpecs: { freq: number; dur: number }[], totalDuration: number): Float32Array {
  const args = ['-hide_banner', '-loglevel', 'error', '-threads', '1', '-filter_complex_threads', '1',
    '-f', 'lavfi', '-i', `sine=frequency=330:sample_rate=48000:duration=${totalDuration},aformat=sample_fmts=fltp:channel_layouts=stereo`
  ]
  for (const spec of overlaySpecs) {
    args.push('-f', 'lavfi', '-i', `sine=frequency=${spec.freq}:sample_rate=48000:duration=${spec.dur},aformat=sample_fmts=fltp:channel_layouts=stereo`)
  }
  args.push('-filter_complex', `[0:a:0]anull[basea];${graph}`, '-map', '[aout]', '-t', String(totalDuration), '-f', 'f32le', '-ar', '48000', '-ac', '2', 'pipe:1')
  const result = spawnSync(ffmpeg, args, { encoding: 'buffer', maxBuffer: 8 * 1024 * 1024 })
  if (result.status !== 0) throw new Error(result.stderr.toString('utf8') || 'ffmpeg failed')
  return new Float32Array(result.stdout.buffer, result.stdout.byteOffset, result.stdout.byteLength / 4)
}

describe('audio export filters', () => {
  it('keeps the simple volume path without fades', () => {
    expect(overlayVolumeExpression(audio())).toBe('2.000000')
  })

  it('builds smooth frame-evaluated fades clamped for a short overlay', () => {
    const expression = overlayVolumeExpression(audio({ fadeIn: 1, fadeOut: 0.25 }))
    expect(expression).toContain('min(')
    expect(expression).toContain('/0.2')
    expect(expression).toContain('(0.400000-t)/0.200000')
  })

  it('passes audio under the limit unchanged and on time', () => {
    const filters: string[] = []
    addAudioOverlayFilters(filters, [], 1)
    const result = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i',
      "aevalsrc='0.5*eq(n,24000)':s=48000:d=1", '-filter_complex', `[0:a:0]anull[basea];${filters.join(';')}`,
      '-map', '[aout]', '-f', 'f32le', '-ac', '1', 'pipe:1'], { encoding: 'buffer', maxBuffer: 8 * 1024 * 1024 })
    const pcm = new Float32Array(result.stdout.buffer, result.stdout.byteOffset, result.stdout.byteLength / 4)
    const peak = pcm.reduce((best, value, index) => Math.abs(value) > Math.abs(pcm[best] ?? 0) ? index : best, 0)
    expect(pcm).toHaveLength(48000)
    expect(peak).toBe(24000)
    expect(pcm[peak]).toBeCloseTo(0.5, 4)
  })

  it('ducks the base on output time and mixes only audible overlay streams', () => {
    const filters: string[] = []
    const mutedVideo: Extract<Overlay, { type: 'video' }> = {
      id: 'video', type: 'video', name: 'Muted', path: '/muted.mp4', start: 0,
      duration: 1, zIndex: 2, x: 0, y: 0, width: 1, height: 1, opacity: 1,
      loop: false, audioEnabled: false, hasAudio: true, volume: 1, sourceIn: 0,
      sourceDuration: 1, duckGameAudio: true, gameAudioLevel: 0.15
    }
    addAudioOverlayFilters(filters, [
      { overlay: audio({ duckGameAudio: true, gameAudioLevel: 0.3 }), index: 1 },
      { overlay: mutedVideo, index: 2 }
    ], 4)
    const graph = filters.join(';')
    expect(graph).toContain('[basea]volume=')
    expect(graph).toContain('0.92')
    expect(graph).toContain('0.3')
    expect(graph).toContain('atrim=start=0.250000:end=0.650000')
    expect(graph).toContain('amix=inputs=2')
    expect(graph).not.toContain('[2:a:0]')
    expect(graph).toContain('alimiter=limit=0.95')
  })

  it('edge-gates narration replacements with exact PCM parity on single, touching, and multi-range timelines', () => {
    const cases = [
      { name: 'single', items: [narration('n1', 0.2, 0.3)], dur: 0.8 },
      { name: 'touching', items: [narration('n1', 0.15, 0.25), narration('n2', 0.4, 0.25)], dur: 0.8 },
      { name: 'multi', items: [narration('n1', 0.1, 0.2), narration('n2', 0.5, 0.22)], dur: 0.9 }
    ]
    for (const c of cases) {
      const filters: string[] = []
      addAudioOverlayFilters(filters, c.items.map((overlay, i) => ({ overlay, index: i + 1 })), c.dur)
      const gated = filters.join(';')
      expect(gated).toContain("asetnsamples=n=1024:p=0,aformat=sample_fmts=dblp,aeval=exprs=")
      expect(gated).toContain("volume=0:precision=double:enable='gt(")
      expect(gated).toContain(":enable='lte(t,0.010000)+gte(t,")

      // Compare sample-for-sample against the ungated full-timeline aeval graph.
      const ungated = gated
        .replace(/asetnsamples=n=1024:p=0,aformat=sample_fmts=dblp,/g, '')
        .replace(/aresample=48000,aformat=sample_fmts=dblp:channel_layouts=stereo,asetnsamples=n=1024:p=0,/g, 'aformat=channel_layouts=stereo,')
        .replace(/:enable='[^']+'/g, '')
        .replace(/,volume=0:precision=double/g, '')
      const specs = c.items.map((item, i) => ({ freq: 660 + i * 220, dur: item.duration }))
      const actual = renderPcm(gated, specs, c.dur)
      const expected = renderPcm(ungated, specs, c.dur)
      expect(actual.length).toBe(expected.length)
      let maxDiff = 0
      for (let i = 0; i < actual.length; i += 1) {
        maxDiff = Math.max(maxDiff, Math.abs((actual[i] ?? 0) - (expected[i] ?? 0)))
      }
      expect(maxDiff).toBeLessThan(1e-6)
    }

    // Falls back to ungated base aeval when combined with a non-narration ducker.
    const mixedFilters: string[] = []
    addAudioOverlayFilters(mixedFilters, [
      { overlay: narration('n1', 0.1, 0.3), index: 1 },
      { overlay: audio({ start: 0.2, duration: 0.5, duckGameAudio: true, gameAudioLevel: 0.3 }), index: 2 }
    ], 1.0)
    const mixed = mixedFilters.join(';')
    expect(mixed).not.toContain('volume=0:precision=double')
    expect(mixed).toContain("[basea]aeval=exprs='val(0)*(")
  })
})
