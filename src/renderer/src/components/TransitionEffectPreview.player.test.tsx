import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { insertSourceAtOutputTime } from '../model/segment-ranges'
import { createSession, removeOutputRange, timelineDuration } from '../model/timeline'
import { transitionPreviewAtOutputTime } from '../model/transitions'
import { activeComplexRangeTransitionAtTime, replaceVideoEndTransition } from '../model/video-range-transition'
import { TransitionEffectPreview } from './TransitionEffectPreview'
import { TransitionOverlayCanvas } from './TransitionPreview'
import * as transitionWebgl from './transition-webgl'

let root: Root | undefined
let container: HTMLDivElement | undefined

function mount(element: React.JSX.Element): HTMLDivElement {
  if (!container) {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  }
  act(() => { root?.render(element) })
  return container
}

describe('TransitionEffectPreview in the main player', () => {
  let frameCallback: FrameRequestCallback | null = null
  let rafSpy: { mockRestore: () => void }
  let cancelSpy: { mockRestore: () => void }
  const originalOtc = window.otc

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    window.otc = {} as typeof window.otc
    frameCallback = null
    rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frameCallback = callback
      return 1
    })
    cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined)
  })

  afterEach(() => {
    if (root) act(() => { root?.unmount() })
    root = undefined
    container?.remove()
    container = undefined
    window.otc = originalOtc
    rafSpy.mockRestore()
    cancelSpy.mockRestore()
  })

  it('draws rich cat RGBA overlays directly over the big main video player', () => {
    const putImageData = vi.fn()
    const contextSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
      putImageData
    } as unknown as CanvasRenderingContext2D)
    try {
      const host = mount(
        <TransitionOverlayCanvas
          preview={{
            active: { effect: 'rainbowtrail', duration: 1, previousSegmentIndex: 0, progress: 0.5 },
            currentSourceTime: 0.5, currentPath: '/b.mp4', currentPlaybackRate: 1,
            previousSourceTime: 2.5, previousPath: '/a.mp4', previousPlaybackRate: 1,
            styles: { current: {}, previous: {} }, range: {}
          }}
          canvas={{ width: 1920, height: 1080 }}
        />
      )
      const overlay = host.querySelector<HTMLCanvasElement>('canvas.preview-transition-overlay')
      expect(overlay?.className).toContain('pixelated')
      expect(overlay?.dataset.transitionOverlay).toBe('rainbowtrail')
      expect(putImageData).toHaveBeenCalled()

      // Non-cat/non-shader transitions render no overlay canvas.
      mount(
        <TransitionOverlayCanvas
          preview={{
            active: { effect: 'fade', duration: 1, previousSegmentIndex: 0, progress: 0.5 },
            currentSourceTime: 0.5, currentPath: '/b.mp4', currentPlaybackRate: 1,
            previousSourceTime: 2.5, previousPath: '/a.mp4', previousPlaybackRate: 1,
            styles: { current: {}, previous: {} }, range: {}
          }}
          canvas={{ width: 1080, height: 1920 }}
        />
      )
      expect(host.querySelector('canvas.preview-transition-overlay')).toBeNull()
    } finally {
      ;(contextSpy as unknown as { mockRestore: () => void }).mockRestore()
    }
  })

  it('dims and blurs a shader join under a simultaneous Intro or Outro as export does', () => {
    const webglSpy = vi.spyOn(transitionWebgl, 'createWebGlTransitionRenderer').mockReturnValue({ render: vi.fn(() => true), dispose: vi.fn() })
    try {
      const host = mount(
        <TransitionOverlayCanvas
          preview={{
            active: { effect: 'blinds', duration: 1, previousSegmentIndex: 0, progress: 0.5 },
            currentSourceTime: 0.5, currentPath: '/b.mp4', currentPlaybackRate: 1,
            previousSourceTime: 2.5, previousPath: '/a.mp4', previousPlaybackRate: 1,
            styles: { current: {}, previous: {} }, range: { opacity: 0.25, filter: 'blur(3px)' }
          }}
          canvas={{ width: 1920, height: 1080 }}
        />
      )
      expect(host.querySelector<HTMLCanvasElement>('canvas.preview-transition-overlay')?.style.filter).toBe('blur(3px)')
      expect(host.querySelector<HTMLElement>('canvas + .preview-range-black-veil')?.style.opacity).toBe('0.75')
    } finally {
      webglSpy.mockRestore()
    }
  })

  // Export applies an Intro or Outro to the joined frame. Over white footage on black, a preview frame's brightness is
  // the join's coverage times every black layer stacked above it.
  it.each([
    { name: 'a Cat Pounce Outro over a trimmed join', effect: 'catpounce' as const, duration: 2, trim: true, frame: 59, white: 0 },
    { name: 'a Fade Outro over a join', effect: 'fade' as const, duration: 1.5, trim: false, frame: 54, white: 0.5 }
  ])('previews $name as export draws it', ({ effect, duration, trim, frame, white }) => {
    const clip = (path: string, length: number): Parameters<typeof createSession>[0] => ({
      path, name: path, size: 1, modifiedAt: 1, duration: length, width: 64, height: 64, fps: 24, videoCodec: 'h264', hasAudio: false
    })
    const [appended] = createSession(clip('/b.mp4', 1)).sources
    if (!appended) throw new Error('missing appended source')
    const joined = insertSourceAtOutputTime(createSession(clip('/a.mp4', 2.5)), appended, 2.5, { into: { effect: 'fade', duration: 0.5 } })
    if (trim) joined.segments = removeOutputRange(joined.segments, [], 2.5, 3).segments
    const edited = { ...joined, videoTransitions: replaceVideoEndTransition([], timelineDuration(joined.segments), 'end', { effect, duration }) }
    const time = frame / 24
    const preview = transitionPreviewAtOutputTime(edited, time)
    const rangeTransition = activeComplexRangeTransitionAtTime(edited.videoTransitions, time, edited.canvas)
    const host = mount(<TransitionOverlayCanvas preview={preview} rangeTransition={rangeTransition} canvas={edited.canvas} />)
    const opacity = (style?: { opacity?: unknown }): number => style?.opacity === undefined || style.opacity === '' ? 1 : Number(style.opacity)
    const incoming = opacity(preview?.styles.current)
    const veils = Array.from(host.querySelectorAll<HTMLElement>('.preview-range-black-veil'), (veil) => opacity(veil.style))
    expect(preview?.active.effect).toBe('fade')
    expect(veils.reduce((light, veil) => light * (1 - veil), incoming + (1 - incoming) * opacity(preview?.styles.previous))).toBeCloseTo(white, 2)
  })

  it('routes GPU shader transitions in the main player through the full-res WebGL renderer', () => {
    const render = vi.fn(() => true)
    const dispose = vi.fn()
    const webglSpy = vi.spyOn(transitionWebgl, 'createWebGlTransitionRenderer').mockReturnValue({ render, dispose })
    const makeVideo = (readyState: number): HTMLVideoElement => {
      const video = document.createElement('video')
      Object.defineProperty(video, 'readyState', { value: readyState, configurable: true })
      Object.defineProperty(video, 'videoWidth', { value: 1920, configurable: true })
      Object.defineProperty(video, 'videoHeight', { value: 1080, configurable: true })
      return video
    }
    try {
      const outRef = { current: makeVideo(4) }
      const inRef = { current: makeVideo(4) }
      const host = mount(
        <TransitionOverlayCanvas
          preview={{
            active: { effect: 'ripple', duration: 1, previousSegmentIndex: 0, progress: 0.5 },
            currentSourceTime: 0.5, currentPath: '/b.mp4', currentPlaybackRate: 1,
            previousSourceTime: 2.5, previousPath: '/a.mp4', previousPlaybackRate: 1,
            styles: { current: {}, previous: {} }, range: {}
          }}
          canvas={{ width: 1920, height: 1080 }}
          outgoingVideoRef={outRef}
          incomingVideoRef={inRef}
        />
      )
      expect(host.querySelector<HTMLCanvasElement>('canvas.preview-transition-overlay')?.dataset.transitionOverlay).toBe('ripple')
      expect(render).toHaveBeenLastCalledWith(expect.objectContaining({
        effect: 'ripple',
        outgoing: outRef.current,
        incoming: inRef.current
      }))

      // Portrait Short crop and Cyberpunk GPU effects reuse the same WebGL renderer.
      mount(
        <TransitionOverlayCanvas
          preview={{
            active: { effect: 'cyberglitch', duration: 1, previousSegmentIndex: 0, progress: 0.4 },
            currentSourceTime: 0.4, currentPath: '/b.mp4', currentPlaybackRate: 1,
            previousSourceTime: 2.4, previousPath: '/a.mp4', previousPlaybackRate: 1,
            styles: { current: {}, previous: {} }, range: {}
          }}
          canvas={{ width: 1080, height: 1920 }}
          outgoingVideoRef={outRef}
          incomingVideoRef={inRef}
          fit="cover"
          shortPosition={0.5}
        />
      )
      expect(render).toHaveBeenLastCalledWith(expect.objectContaining({
        effect: 'cyberglitch',
        fit: 'cover',
        shortPosition: 0.5
      }))

      // Range transitions against black pass `'black'` for the inactive side.
      mount(
        <TransitionOverlayCanvas
          preview={null}
          rangeTransition={{ effect: 'ripple', progress: 0.4, direction: 'in', videoStyle: {} }}
          canvas={{ width: 1920, height: 1080 }}
          incomingVideoRef={inRef}
        />
      )
      expect(render).toHaveBeenLastCalledWith(expect.objectContaining({
        outgoing: 'black',
        incoming: inRef.current
      }))
      mount(
        <TransitionOverlayCanvas
          preview={null}
          rangeTransition={{ effect: 'vortex', progress: 0.6, direction: 'out', videoStyle: {} }}
          canvas={{ width: 1920, height: 1080 }}
          incomingVideoRef={inRef}
        />
      )
      expect(render).toHaveBeenLastCalledWith(expect.objectContaining({
        outgoing: inRef.current,
        incoming: 'black'
      }))

      // WebGL context loss disposes cleanly and restoration recreates and redraws.
      const glCanvas = host.querySelector<HTMLCanvasElement>('canvas.preview-transition-overlay')
      const lostEvent = new Event('webglcontextlost', { cancelable: true })
      act(() => { glCanvas?.dispatchEvent(lostEvent) })
      expect(lostEvent.defaultPrevented).toBe(true)
      expect(dispose).toHaveBeenCalledTimes(1)
      const callsBeforeRestore = render.mock.calls.length
      act(() => { glCanvas?.dispatchEvent(new Event('webglcontextrestored')) })
      expect(render.mock.calls.length).toBeGreaterThan(callsBeforeRestore)

      // Graceful no-op when WebGL is unavailable (CSS layer underneath remains visible).
      webglSpy.mockReturnValue(null)
      mount(
        <TransitionOverlayCanvas
          preview={null}
          rangeTransition={{ effect: 'fade', progress: 0.5, direction: 'in', videoStyle: {} }}
          canvas={{ width: 1920, height: 1080 }}
          incomingVideoRef={inRef}
        />
      )
      expect(dispose).toHaveBeenCalled()
    } finally {
      webglSpy.mockRestore()
    }
  })

  it('renders the live per-pixel Canvas 2D shader preview for landscape and portrait Shorts', () => {
    const putImageData = vi.fn()
    const contextSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
      putImageData
    } as unknown as CanvasRenderingContext2D)
    try {
      for (const effect of [
        'pixelize', 'vortex', 'ripple', 'shockwave', 'hexshatter', 'cyberglitch', 'cyberscan', 'holowipe', 'datamosh', 'coderain', 'rainbowtrail',
        'catlaser', 'catclaw', 'cateye', 'catpaw', 'cathead'
      ] as const) {
        const host = mount(
          <TransitionEffectPreview
            effect={effect}
            label={`Shader: ${effect}`}
            mode="clip"
            swapScenes={effect === 'rainbowtrail'}
            canvas={effect === 'catpaw' ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 }}
          />
        )
        const canvas = host.querySelector<HTMLCanvasElement>('canvas.transition-preview-canvas')
        expect(canvas).not.toBeNull()
        if (effect === 'catpaw') expect(canvas?.width).toBe(81)
        act(() => { frameCallback?.(0) })
        act(() => { frameCallback?.(850) })
      }
      expect(putImageData).toHaveBeenCalled()
    } finally {
      ;(contextSpy as unknown as { mockRestore: () => void }).mockRestore()
    }
  })
})
