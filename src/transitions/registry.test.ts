import { describe, expect, it } from 'vitest'
import { runnerTransitions } from './catalog'
import { fragmentShader, packShader } from './glsl'
import { frameProgress, isRunnerTransition, legacyTransitionEffects, runnerTransition, transitionChoices, transitionEffects, transitionLabel } from './registry'

describe('transition registry', () => {
  it('Keeps every id unique and every saved legacy id loadable', () => {
    expect(new Set(transitionEffects).size).toBe(transitionEffects.length)
    expect(new Set(transitionChoices.map((choice) => choice.value))).toEqual(new Set(transitionEffects))
    // The picker shows labels only, so two effects must never share one.
    const labels = transitionChoices.map((choice) => choice.label.toLowerCase())
    expect(labels.filter((label, index) => labels.indexOf(label) !== index)).toEqual([])
    expect(transitionEffects).toEqual([...legacyTransitionEffects, ...runnerTransitions.map((entry) => entry.id)])
    for (const id of ['fade', 'cathead', 'scansweep', 'hblur', 'spin']) expect(legacyTransitionEffects).toContain(id)
    expect(legacyTransitionEffects.some(isRunnerTransition)).toBe(false)
  })

  it('Gives each runner entry a label, a family and a transition function', () => {
    for (const entry of runnerTransitions) {
      expect(isRunnerTransition(entry.id)).toBe(true)
      expect(runnerTransition(entry.id)).toBe(entry)
      expect(transitionLabel(entry.id)).toBe(entry.label)
      expect(entry.id).toMatch(/^[a-z][a-z0-9-]+$/)
      expect(entry.glsl).toContain('vec4 transition(vec2 uv)')
    }
    expect(transitionLabel('none')).toBe('None')
    expect(transitionLabel('fade')).toBe('Fade')
    expect(isRunnerTransition(undefined)).toBe(false)
    expect(() => runnerTransition('missing' as never)).toThrow('Unknown transition')
  })

  it('Keeps entries free of pixel units, clocks and sine hashes, so every size and GPU draws the same picture', () => {
    for (const entry of runnerTransitions) {
      expect(entry.glsl, entry.id).not.toMatch(/gl_FragCoord|iTime|\btime\b|uSize|fract\(sin/)
      expect(entry.glsl, entry.id).not.toMatch(/\b(half|sample|filter|input|output)\b/)
    }
  })

  it('Uses original names only', () => {
    const banned = /nyan|matrix|stray|hogwarts|marvel|pokemon|zelda|mario|sonic|tron|portal|halo|fortnite|minecraft|star ?wars/i
    for (const choice of transitionChoices) expect(`${choice.value} ${choice.label}`).not.toMatch(banned)
  })

  it('Builds one preview and one export shader around the same entry', () => {
    const glsl = runnerTransitions[0].glsl
    const preview = fragmentShader('preview', glsl), exported = fragmentShader('export', glsl)
    for (const source of [preview, exported]) {
      expect(source.startsWith('#version 300 es')).toBe(true)
      expect(source).toContain(glsl)
    }
    expect(preview).toContain('uniform sampler2D uFrom')
    expect(exported).toContain('sampler2D uY')
    expect(packShader).toContain('texelFetch(uRgb')
  })

  it('Quantises preview progress to the export frame grid', () => {
    expect(frameProgress(0.5, 1, 30)).toBeCloseTo(0.5)
    expect(frameProgress(0.51, 1, 30)).toBeCloseTo(15 / 30)
    expect(frameProgress(14.9999999 / 30, 1, 30)).toBeCloseTo(15 / 30)
    // 0.35 s at 30 fps: the export graph snaps the join to 11 frames.
    expect(frameProgress(0.99, 0.35, 30)).toBeCloseTo(10 / 11)
    expect(frameProgress(1.2, 1, 30)).toBe(1)
    expect(frameProgress(0.42, 1, undefined)).toBe(0.42)
    expect(frameProgress(0.42, 0, 30)).toBe(0.42)
  })
})
