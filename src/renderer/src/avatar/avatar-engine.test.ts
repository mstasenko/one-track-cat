// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { avatarDesks, avatarLightings, defaultAvatarSettings } from '@shared/avatar-types'
import { Mesh, profile } from './mesh'
import { comb } from './groom'
import { sculpt } from './character'
import { analyzeCatPhoto, projectCoat } from './photo'
import { atlas } from './shaders'
import { lightCue } from './illumination'
import { cameraEvents, controller, demoTrack } from './gaming'
import { selectTurns } from './direction'
import { analyzeSpeech, applyAvatarSettings, perform } from './speech'
import { mandible } from './articulation'
import { createAvatarRenderer } from './webgl'
import type { AvatarPose } from './types'
import { sculptSuite } from '../../../../tests/sculpt-suite'

function syntheticPortrait(width = 160, height = 160, brightEyes = true, oblique = false): {
  data: Uint8ClampedArray
  width: number
  height: number
} {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4
      const dx = (x - width * 0.5) / (width * 0.34)
      const dy = (y - height * 0.48) / (height * 0.36)
      const inside = dx * dx + dy * dy <= 1
      data[i] = inside ? (oblique ? 190 : 32) : 220
      data[i + 1] = inside ? (oblique ? 120 : 34) : 220
      data[i + 2] = inside ? (oblique ? 60 : 38) : 220
      data[i + 3] = 255
    }
  }
  if (brightEyes) {
    const eyes: readonly [number, number][] = oblique ? [[0.42, 0.42]] : [[0.38, 0.4], [0.62, 0.4]]
    for (const [ex, ey] of eyes) {
      for (let j = -8; j <= 8; j += 1) {
        for (let i = -8; i <= 8; i += 1) {
          if (i * i + j * j > 64) continue
          const px = Math.round(ex * width + i)
          const py = Math.round(ey * height + j)
          const k = (py * width + px) * 4
          const isPupil = oblique && Math.abs(i) <= 1 && Math.abs(j) <= 5
          data[k] = isPupil ? 15 : 155
          data[k + 1] = isPupil ? 15 : 175
          data[k + 2] = isPupil ? 15 : 145
        }
      }
    }
  }
  if (oblique) {
    // Warm pink nasal plane down-right of the single eye.
    for (let j = 0; j < 10; j += 1) {
      for (let i = 0; i < 10; i += 1) {
        const px = Math.round(0.55 * width + i)
        const py = Math.round(0.53 * height + j)
        const k = (py * width + px) * 4
        data[k] = 225
        data[k + 1] = 115
        data[k + 2] = 115
      }
    }
  }
  return { data, width, height }
}

function syntheticSpeech(seconds = 2.4, rate = 16000): Float32Array {
  const n = Math.round(seconds * rate)
  const samples = new Float32Array(n)
  for (let i = 0; i < n; i += 1) {
    const t = i / rate
    const speaking = (t > 0.25 && t < 0.85) || (t > 1.25 && t < 2.0)
    if (!speaking) continue
    const env = Math.sin(Math.PI * ((t % 0.3) / 0.3))
    const f0 = t > 1.4 && t < 1.7 ? 290 : 175
    samples[i] = env * (0.55 * Math.sin(2 * Math.PI * f0 * t) + 0.3 * Math.sin(2 * Math.PI * 720 * t) + 0.15 * Math.sin(2 * Math.PI * 1950 * t))
  }
  return samples
}

describe('3D Cat Avatar engine', sculptSuite, () => {
  it('analyzes frontal, fallback, and oblique cat portraits and projects coat atlas', () => {
    const frontal = analyzeCatPhoto(syntheticPortrait(160, 160, true, false))
    expect(frontal.found).toBe(true)
    expect(frontal.fur).toMatch(/^#[0-9a-f]{6}$/)
    expect(frontal.iris).toMatch(/^#[0-9a-fA-F]{6}$/)

    const flat = new Uint8ClampedArray(120 * 120 * 4).fill(90)
    const fallback = analyzeCatPhoto({ data: flat, width: 120, height: 120 })
    expect(fallback.found).toBe(false)

    const oblique = analyzeCatPhoto(syntheticPortrait(160, 160, true, true))
    expect(oblique.eyes).toHaveLength(2)

    expect(() => analyzeCatPhoto({ data: new Uint8Array(10), width: 0, height: 10 })).toThrow()

    const baseCoat = new Uint8Array(1024 * 1024 * 4)
    baseCoat.fill(40)
    baseCoat[2] = 140 // blue spill pixel to trigger neutralization
    const built = atlas({ data: baseCoat }, frontal)
    expect(built.length).toBe(1024 * 1024 * 4)
    expect(projectCoat(baseCoat, oblique).length).toBe(1024 * 1024 * 4)
  })

  it('interpolates every section channel and keeps previous samples independent', () => {
    const sections = [[0, 1, 0], [1, 3, 4], [3, 7, 0], [4, 9, 0]]
    const middle = profile(sections, 2)
    expect(profile(sections, 1)).toEqual([3, 4])
    expect(profile(sections, 4)).toEqual([9, 0])
    expect(middle[0]).toBe(5)
    expect(middle[1]).toBeCloseTo(2 + 1 / 3)
    expect(profile([], 0)).toEqual([])
  })

  it('interpolates root attributes once per guard and preserves all three corners', () => {
    const mesh = new Mesh()
    mesh.grid(1, 1, (u, v) => {
      mesh.point([u, v, 0], [u, v], [u, v, 0.25, 28], [3, 4, 0, 0.75])
    })
    mesh.fur = mesh.count
    comb(mesh, 2)
    expect(mesh.n).toBe(7)
    expect(Array.from(mesh.indices.slice(6, mesh.count))).toEqual([4, 5, 6])
    const [u, v] = mesh.vertices.slice(4 * 16 + 6, 4 * 16 + 8)
    expect(u).toBeGreaterThan(0)
    expect(v).toBeGreaterThan(0)
    for (let i = 4; i < 7; i += 1) {
      const vertex = mesh.vertices.subarray(i * 16, (i + 1) * 16)
      expect(Array.from(vertex.slice(6, 8))).toEqual([u, v])
      expect(Array.from(vertex.slice(9))).toEqual([i === 6 ? 1 : 0, 0.75, 8, u, v, 0.25, 28])
    }
  })

  // Every wardrobe item is sculpted, at full detail and checked exactly, by item-golden.test.ts.
  it('sculpts all desks, expressions, and jaw articulation cleanly', () => {
    const cat = analyzeCatPhoto(syntheticPortrait(96, 96, true, false))
    const mesh = new Mesh()
    mesh.detail = 0.15

    for (const desk of avatarDesks) {
      sculpt(mesh, cat, { desk, mouseX: 15, mouseY: -10, key: 2, nextKey: 3, press: 0.8, click: 0.6, fluffScale: 1.3 })
      expect(mesh.fur).toBeGreaterThan(0)
    }

    const jawFn = mandible(0.8, 45)
    const [lowerY] = jawFn(0, 500, 210, 10, true)
    expect(lowerY).toBeGreaterThan(500)

    const toothVerts = (pose: Partial<AvatarPose>): number => {
      sculpt(mesh, cat, { hat: 'none', glasses: 'none', neckwear: 'none', desk: 'none', ...pose })
      let hits = 0
      for (let i = 0; i < mesh.n; i += 1) {
        if (mesh.vertices[i * 16 + 11] === 38) hits += 1
      }
      return hits
    }
    expect(toothVerts({ open: 0 })).toBe(0)
    const canineTeeth = toothVerts({ open: 0.24 })
    const yawnTeeth = toothVerts({ open: 0.96, yawn: 1 })
    expect(canineTeeth).toBeGreaterThan(0)
    expect(yawnTeeth).toBeGreaterThan(canineTeeth)
  })

  it('generates speech performance, gaming paw controls, settings scaling, and lighting cues', () => {
    const samples = syntheticSpeech(2.4, 16000)
    const speech = analyzeSpeech(samples, 16000)
    expect(speech.frames.length).toBeGreaterThan(200)

    const track = demoTrack(0.75)
    const controls = controller(track, 1.2)
    const perf = perform(samples, 16000, controls)
    const rawPose = perf.pose(0.5)
    const tuned = applyAvatarSettings(rawPose, { ...defaultAvatarSettings, expressionStrength: 1.2, headMotion: 0.8, fluffiness: 1.3 }, 0.5)
    expect(tuned.fluffScale).toBe(1.3)
    expect(tuned.open).toBeGreaterThanOrEqual(0)

    // Silent audio stays neutral (no random timer turns, no paw pressing).
    const silentPerf = perform(new Float32Array(32000), 16000, controller({ fps: 25, width: 96, frames: [] }))
    expect(silentPerf.pose(0.5).yaw).toBe(0)
    expect(silentPerf.pose(1.6).yaw).toBe(0)

    // Continuous harmonic tone must keep speech gate open (no floor/ceiling inversion).
    const continuous = new Float32Array(16000 * 2)
    for (let i = 0; i < continuous.length; i += 1) {
      const t = i / 16000
      continuous[i] = 0.5 * Math.sin(2 * Math.PI * 200 * t) + 0.3 * Math.sin(2 * Math.PI * 600 * t)
    }
    const continuousSpeech = analyzeSpeech(continuous, 16000)
    expect(continuousSpeech.frames[100]?.open ?? 0).toBeGreaterThan(0.15)

    // Activity-driven deep turns enforce 30s general / 90s profile cooldowns and ignore cuts for clicks.
    const panFrames = Array.from({ length: 10 }, (_, i) => ({
      dx: i >= 2 && i <= 4 ? 9 : 0,
      dy: 0,
      localX: 0,
      localY: 0,
      diff: i >= 2 && i <= 4 ? 14 : 1,
      action: i >= 2 && i <= 4 ? 0.9 : 0,
      confidence: 0.98,
      cut: false
    }))
    const detected = cameraEvents({ fps: 25, width: 96, frames: panFrames })
    expect(detected.some((e) => Math.abs(e.yaw) === 90)).toBe(true)
    const filtered = selectTurns([
      { time: 0, kind: 'pan', yaw: 90 },
      { time: 15, kind: 'cut', yaw: 60 },
      { time: 35, kind: 'pan', yaw: 90 },
      { time: 95, kind: 'pan', yaw: -90 }
    ])
    expect(filtered.map((e) => e.time)).toEqual([0, 95])

    // Zero paw reactivity suppresses all paw motion and clicks.
    const zeroCtrl = controller(track, 0)
    expect(zeroCtrl(1.0).press).toBe(0)
    expect(zeroCtrl(1.0).mouseX).toBe(0)

    // Static menus, UI shimmer, and brightness fades without real camera/spatial flow keep paws calm.
    const calmCtrl = controller({
      fps: 10,
      width: 96,
      frames: Array.from({ length: 40 }, (_, i) => ({
        dx: i % 2 === 0 ? 0.25 : -0.2,
        dy: 0.1,
        localX: i < 20 ? 0.9 : 0.05,
        localY: 0,
        diff: i >= 20 ? 18 : 0.9,
        action: i >= 20 ? 0.5 : 0.05,
        confidence: 0.9,
        cut: false
      }))
    }, 1)
    for (let t = 0; t < 4; t += 0.2) {
      expect(Math.abs(calmCtrl(t).mouseX)).toBeLessThan(0.5)
      expect(calmCtrl(t).press).toBe(0)
    }
    const activeCtrl = controller({
      fps: 10,
      width: 96,
      frames: Array.from({ length: 20 }, () => ({
        dx: 5, dy: 1, localX: 0, localY: 0, diff: 16, action: 0.85, confidence: 0.95, cut: false
      }))
    }, 1)
    expect(Math.abs(activeCtrl(1.0).mouseX)).toBeGreaterThan(20)
    expect(activeCtrl(1.0).action).toBeGreaterThan(0.5)

    for (const lighting of avatarLightings) {
      const cue = lightCue({ lighting, time: 1.5 })
      expect(cue.length).toBe(24)
      if (lighting === 'studio') expect(cue[0]).toBe(0)
      else expect(cue[0]).toBeGreaterThan(0)
    }
  })

  it('initializes, draws, reads back, and disposes the WebGL2 renderer cleanly', async () => {
    const mockGl = {
      VERTEX_SHADER: 1,
      FRAGMENT_SHADER: 2,
      COMPILE_STATUS: 3,
      LINK_STATUS: 4,
      ARRAY_BUFFER: 5,
      ELEMENT_ARRAY_BUFFER: 6,
      TEXTURE_2D: 7,
      RGBA: 8,
      UNSIGNED_BYTE: 9,
      FLOAT: 10,
      DEPTH_TEST: 11,
      SRC_ALPHA: 12,
      ONE_MINUS_SRC_ALPHA: 13,
      ONE: 14,
      COLOR_BUFFER_BIT: 15,
      DEPTH_BUFFER_BIT: 16,
      BLEND: 17,
      TRIANGLE_STRIP: 18,
      TRIANGLES: 19,
      UNSIGNED_INT: 20,
      STREAM_DRAW: 21,
      createProgram: vi.fn(() => ({})),
      createShader: vi.fn(() => ({})),
      shaderSource: vi.fn(),
      compileShader: vi.fn(),
      getShaderParameter: vi.fn(() => true),
      attachShader: vi.fn(),
      deleteShader: vi.fn(),
      linkProgram: vi.fn(),
      getProgramParameter: vi.fn(() => true),
      getUniformLocation: vi.fn(() => ({})),
      createVertexArray: vi.fn(() => ({})),
      bindVertexArray: vi.fn(),
      createBuffer: vi.fn(() => ({})),
      bindBuffer: vi.fn(),
      createTexture: vi.fn(() => ({})),
      bindTexture: vi.fn(),
      activeTexture: vi.fn(),
      TEXTURE0: 22,
      enableVertexAttribArray: vi.fn(),
      vertexAttribPointer: vi.fn(),
      texImage2D: vi.fn(),
      generateMipmap: vi.fn(),
      enable: vi.fn(),
      disable: vi.fn(),
      blendFuncSeparate: vi.fn(),
      viewport: vi.fn(),
      clear: vi.fn(),
      useProgram: vi.fn(),
      uniform4fv: vi.fn(),
      uniform1i: vi.fn(),
      depthMask: vi.fn(),
      drawArraysInstanced: vi.fn(),
      drawElements: vi.fn(),
      drawElementsInstanced: vi.fn(),
      bufferData: vi.fn(),
      isContextLost: vi.fn(() => false),
      deleteTexture: vi.fn(),
      deleteBuffer: vi.fn(),
      deleteVertexArray: vi.fn(),
      deleteProgram: vi.fn()
    }

    const coatPixels = new Uint8ClampedArray(1024 * 1024 * 4)
    const portrait = syntheticPortrait(128, 128, true, false)
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((kind: string) => {
      if (kind === 'webgl2') return mockGl as unknown as WebGL2RenderingContext
      return {
        clearRect: vi.fn(),
        drawImage: vi.fn(),
        getImageData: (_x: number, _y: number, w: number, h: number) => ({
          width: w,
          height: h,
          data: w === 1024 ? coatPixels : w === 64 ? new Uint8ClampedArray(64 * 64 * 4) : portrait.data
        })
      } as unknown as CanvasRenderingContext2D
    }) as typeof HTMLCanvasElement.prototype.getContext)
    const origImage = globalThis.Image
    class FakeImage {
      crossOrigin = ''
      naturalWidth = 128
      naturalHeight = 128
      private _src = ''
      get src(): string { return this._src }
      set src(v: string) {
        this._src = v
        if (v.includes('coat')) { this.naturalWidth = 1024; this.naturalHeight = 1024 }
      }
      decode(): Promise<void> { return Promise.resolve() }
    }
    vi.stubGlobal('Image', FakeImage)

    try {
      const canvas = document.createElement('canvas')
      canvas.width = 128
      canvas.height = 128
      const renderer = await createAvatarRenderer(canvas, { photoUrl: 'media:///tilly.jpg', coatUrl: 'media:///coat.jpg' })
      expect(renderer.cat?.found).toBe(true)
      // A roaming pet's canvas draws no backdrop (glow, halo, bokeh) under any lighting; the cat's does.
      renderer.draw({ soloDrone: true, pet: 'alley-balloon', lighting: 'cyberpunk', time: 1 }, true)
      expect(mockGl.drawArraysInstanced).not.toHaveBeenCalled()
      mockGl.uniform1i.mockClear()
      renderer.draw({ lighting: 'cyberpunk', time: 1, desk: 'none' }, true)
      expect(mockGl.drawArraysInstanced).toHaveBeenCalled()
      expect(mockGl.uniform1i.mock.calls).toEqual([[{}, 1], [{}, 0]])
      expect(mockGl.drawElementsInstanced).toHaveBeenCalledWith(
        mockGl.TRIANGLES, expect.any(Number), mockGl.UNSIGNED_INT, 0, 5
      )
      const out = new Uint8Array(64 * 64 * 4)
      renderer.readPixelsRgba(out, 64, 64)
      // WebGL rows come bottom-up and premultiplied: opaque, clear, half and over-bright half alpha.
      const rows = [10, 20, 30, 255, 9, 9, 9, 0, 64, 32, 16, 128, 200, 0, 0, 128]
      Object.assign(mockGl, { readPixels: vi.fn((...args: unknown[]) => { (args[6] as Uint8Array).set(rows) }) })
      expect([...renderer.readPixelsRgbaView(1, 4)]).toEqual([255, 0, 0, 128, 128, 64, 32, 128, 0, 0, 0, 0, 10, 20, 30, 255])
      mockGl.isContextLost.mockReturnValueOnce(true)
      expect(() => renderer.readPixelsRgbaView(1, 4)).toThrow('context was lost')
      renderer.dispose()
      expect(mockGl.deleteProgram).toHaveBeenCalledTimes(2)
      expect(mockGl.deleteTexture).toHaveBeenCalledTimes(1)
    } finally {
      vi.stubGlobal('Image', origImage)
      vi.restoreAllMocks()
    }
  })

  it('fuses optional AI speech tracks, bilabial seals, and swear coverMouth envelopes', () => {
    const rate = 16000
    const samples = new Float32Array(rate * 2)
    for (let i = 0; i < samples.length; i += 1) {
      samples[i] = 0.25 * Math.sin(2 * Math.PI * 190 * (i / rate))
    }
    const frames = 200
    const vad = new Array<number>(frames).fill(0.95)
    const seal = new Array<number>(frames).fill(0)
    const open = new Array<number>(frames).fill(0.8)
    const spread = new Array<number>(frames).fill(0.4)
    const round = new Array<number>(frames).fill(0.2)
    const hap = new Array<number>(frames).fill(0.8)
    const ang = new Array<number>(frames).fill(0.1)
    const sad = new Array<number>(frames).fill(0)
    // Silence SFX region [0.0..0.3s] via low VAD and insert bilabial seal at 0.50s
    for (let i = 0; i < 30; i += 1) vad[i] = 0.05
    seal[50] = 0.92
    const perf = perform(samples, rate, () => ({}), undefined, {
      swearSpans: [{ start: 1.0, end: 1.25, word: 'shit' }],
      aiTrack: {
        frameRate: 100,
        hardware: 'CPU',
        separated: false,
        vad,
        seal,
        open,
        spread,
        round,
        hap,
        ang,
        sad,
        swearSpans: [{ start: 1.0, end: 1.25, word: 'shit' }]
      }
    })
    // Low VAD suppresses mouth opening even with loud non-speech audio
    expect(perf.pose(0.1).open).toBe(0)
    // Hard bilabial seal overrides opening at 0.50s
    expect(perf.pose(0.5).open).toBe(0)
    // Active voiced vowel at 0.70s opens cleanly
    expect(perf.pose(0.7).open ?? 0).toBeGreaterThan(0.5)
    // Swear span raises coverMouth to 1.0 and sculpts both gaming and no-desk paw-over-mouth poses cleanly
    const swearPose = perf.pose(1.15)
    expect(swearPose.coverMouth).toBeCloseTo(1, 3)
    const cat = analyzeCatPhoto(syntheticPortrait(128, 128, true, false))
    const mesh = new Mesh()
    mesh.detail = 0.25
    sculpt(mesh, cat, {
      ...swearPose, desk: 'gaming', coverMouth: 1, open: 0.8, hat: 'wizard-crooked-hat', glasses: 'cyber-hud', neckwear: 'alley-harness-pack', fluffScale: 1.5
    })
    expect(mesh.n).toBeGreaterThan(1000)
    expect(mesh.n).toBeLessThan(285000)
    sculpt(mesh, cat, { ...swearPose, desk: 'none', coverMouth: 0.5 })
    expect(mesh.n).toBeGreaterThan(1000)
    sculpt(mesh, cat, { ...swearPose, desk: 'none', coverMouth: 1 })
    expect(mesh.n).toBeGreaterThan(1000)
    // Cover-mouth-on-swear stays enabled in applyAvatarSettings
    const applied = applyAvatarSettings(swearPose, defaultAvatarSettings, 1.15)
    expect(applied.coverMouth).toBeCloseTo(1, 3)
  })

  it('matches exact peak-bell and event masks across dense multi-second speech', async () => {
    const { maxBell, detectEvents } = await import('./speech-events')
    const centers = [10, 42, 95, 180, 310]
    for (const target of [-5, 10, 26, 42, 68, 95, 140, 309, 360]) {
      const expected = Math.max(...centers.map((c) => Math.exp(-(((target - c) / (target < c ? 5 : 12)) ** 2))))
      expect(maxBell(centers, target, 5, 12)).toBeCloseTo(expected, 12)
    }
    expect(maxBell([], 10, 5)).toBe(0)
    const rate = 16000
    const samples = new Float32Array(rate * 8)
    for (let i = 0; i < samples.length; i += 1) {
      const t = i / rate
      const burst = (t % 0.8) < 0.35 ? 1 : 0
      samples[i] = burst * 0.35 * Math.sin(2 * Math.PI * (160 + 140 * Math.sin(t * 2.1)) * t)
    }
    const analysis = analyzeSpeech(samples, rate)
    const events = detectEvents(analysis.frames, analysis.median, analysis.high)
    expect(events.beats.length).toBeGreaterThan(2)
    expect(events.rests.length).toBeGreaterThan(2)
    expect(events.blinks.length).toBeGreaterThan(0)
    for (let a = 0; a < events.cheers.length; a += 1) {
      for (let b = a + 1; b < events.cheers.length; b += 1) {
        expect(Math.abs((events.cheers[a] ?? 0) - (events.cheers[b] ?? 0))).toBeGreaterThan(86)
      }
    }
  })
})
