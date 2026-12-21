import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSession } from '../model/timeline'
import { AssetPanel } from './AssetPanel'
import { InsertVideoPanel } from './TransitionControls'
import { TransitionEffectPreview } from './TransitionEffectPreview'
import { TransitionOverlayCanvas } from './TransitionPreview'
import * as transitionWebgl from './transition-webgl'

const session = createSession({
  path: '/clip.mp4', name: 'clip.mp4', size: 10_000_000, modifiedAt: 1,
  duration: 10, width: 1920, height: 1080, fps: 60, videoCodec: 'av1', hasAudio: true
})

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

function selectByLabel(host: HTMLElement, label: string): HTMLSelectElement {
  const row = Array.from(host.querySelectorAll('label')).find((item) => item.textContent.includes(label))
  const select = row?.querySelector('select')
  if (!select) throw new Error(`Missing select for ${label}`)
  return select
}

function buttonByText(host: HTMLElement, text: string): HTMLButtonElement {
  const button = Array.from(host.querySelectorAll('button')).find((item) => item.textContent.trim() === text)
  if (!button) throw new Error(`Missing button ${text}`)
  return button
}

describe('TransitionEffectPreview', () => {
  let frameCallback: FrameRequestCallback | null = null
  let rafSpy: { mockRestore: () => void }
  let cancelSpy: { mockRestore: () => void }
  let cancelCount = 0
  const originalOtc = window.otc

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    window.otc = {} as typeof window.otc
    frameCallback = null
    cancelCount = 0
    rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frameCallback = callback
      return 1
    })
    cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {
      cancelCount += 1
    })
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

  it('loops progress with start/end holds and animates clip and range transitions using real CSS styles', () => {
    const host = mount(<TransitionEffectPreview effect="none" label="None" mode="clip" />)
    expect(host.querySelector('.transition-effect-card')).toBeNull()

    mount(
      <TransitionEffectPreview
        effect="wipeleft"
        label="Into inserted: Wipe left"
        mode="clip"
        fromLabel="Timeline"
        toLabel="Inserted"
        duration={1}
      />
    )
    expect(host.querySelector('.transition-effect-card')?.getAttribute('aria-label')).toBe('Preview of Into inserted: Wipe left')
    expect(host.querySelectorAll('.transition-preview-layer')).toHaveLength(2)
    act(() => { frameCallback?.(0) })
    const bar = (): string => host.querySelector<HTMLElement>('.transition-preview-bar > div')?.style.width ?? ''
    expect(bar()).toBe('0%')
    act(() => { frameCallback?.(350) })
    expect(bar()).toBe('0%')
    act(() => { frameCallback?.(850) })
    expect(bar()).toBe('50%')
    const layers = host.querySelectorAll<HTMLElement>('.transition-preview-layer')
    expect(layers[1]?.style.clipPath).toContain('inset(')
    act(() => { frameCallback?.(1500) })
    expect(bar()).toBe('100%')
    act(() => { frameCallback?.(1800) })
    expect(bar()).toBe('0%')

    mount(
      <TransitionEffectPreview effect="hblur" label="Blur (Out)" mode="range" direction="out" duration={Number.NaN} />
    )
    expect(host.querySelectorAll('.transition-preview-layer')).toHaveLength(1)
    expect(host.textContent).toContain('Sharp → Blurred')
    act(() => { frameCallback?.(0) })
    act(() => { frameCallback?.(850) })
    expect(host.querySelector<HTMLElement>('.transition-preview-layer')?.style.filter).toContain('blur(')

    if (root) act(() => { root?.unmount() })
    root = undefined
    expect(cancelCount).toBeGreaterThan(0)
  })

  it('shows nearby transition preview only while a transition dropdown is open and closes it on selection', () => {
    const markedSession = { ...session, marks: [2, 6], playhead: 3 }
    const host = mount(
      <AssetPanel
        assets={[]}
        session={markedSession}
        category={null}
        onCategory={vi.fn()}
        onText={vi.fn()}
        onNew={vi.fn()}
        onInsert={vi.fn()}
        onAsset={vi.fn()}
        onError={vi.fn()}
        onSpeed={vi.fn()}
        onFocusPick={vi.fn()}
        onRemoveFocusZoom={vi.fn()}
        onVideoTransition={vi.fn()}
        onFreeze={vi.fn()}
        onRemoveFreeze={vi.fn()}
        onReplay={vi.fn()}
        onRemoveReplay={vi.fn()}
        faceBlurs={[]}
        selectedFaceBlur={null}
        onSelectFaceBlur={vi.fn()}
        onApplyFaceBlur={vi.fn()}
        onRemoveFaceBlur={vi.fn()}
      />
    )

    // 1. Effects -> Intro / Outro keeps preview hidden until the Effect dropdown opens and supports all effects.
    act(() => { buttonByText(host, 'Intro / Outro').click() })
    expect(host.querySelector('.transition-effect-card')).toBeNull()
    const rangeEffectSelect = selectByLabel(host, 'Effect')
    act(() => { rangeEffectSelect.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })) })
    expect(host.querySelector('.transition-effect-card')?.getAttribute('aria-label')).toBe('Preview of Fade (Intro)')
    const matrixOption = Array.from(host.querySelectorAll('li[role="option"]'))
      .find((item) => item.textContent.trim() === 'Matrix rain')
    act(() => { matrixOption?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    expect(host.querySelector('.transition-effect-card')?.getAttribute('aria-label')).toBe('Preview of Matrix rain (Intro)')
    const dissolveOption = Array.from(host.querySelectorAll('li[role="option"]'))
      .find((item) => item.textContent.trim() === 'Soft dissolve')
    act(() => { dissolveOption?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })) })
    expect(rangeEffectSelect.value).toBe('dissolve')
    expect(host.querySelector('.transition-effect-card')).toBeNull()

    // 2. Insert -> Video previews live on hover/arrows while open and closes on commit/Escape/blur.
    act(() => { buttonByText(host, '← Back').click() })
    act(() => { buttonByText(host, 'Video').click() })
    const intoSelect = selectByLabel(host, 'Into inserted video')
    const backSelect = selectByLabel(host, 'Back to timeline')
    expect(intoSelect.value).toBe('none')
    expect(host.querySelector('.transition-effect-card')).toBeNull()

    act(() => { intoSelect.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })) })
    const nyanOption = Array.from(host.querySelectorAll('li[role="option"]'))
      .find((item) => item.textContent.trim() === 'Nyan Cat rainbow')
    if (!nyanOption) throw new Error('Nyan Cat option missing')
    act(() => { nyanOption.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    expect(host.querySelector('.transition-effect-card')?.getAttribute('aria-label')).toBe('Preview of Nyan Cat rainbow · Into inserted')
    expect(intoSelect.value).toBe('none')

    act(() => { intoSelect.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })) })
    expect(host.querySelector('.transition-effect-card')?.getAttribute('aria-label')).toBe('Preview of Cat laser eyes · Into inserted')
    act(() => { intoSelect.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(host.querySelector('ul[role="listbox"]')).toBeNull()
    expect(intoSelect.value).toBe('none')
    expect(host.querySelector('.transition-effect-card')).toBeNull()

    // Hovering an option under Back to timeline swaps Timeline/Inserted scenes and closes preview on select.
    act(() => { backSelect.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })) })
    const circleOption = Array.from(host.querySelectorAll('li[role="option"]'))
      .find((item) => item.textContent.trim() === 'Circle reveal')
    act(() => { circleOption?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    expect(host.querySelector('.transition-effect-card')?.getAttribute('aria-label')).toBe('Preview of Circle reveal · Back to timeline')
    expect(host.querySelector('.transition-preview-card-b .transition-preview-badge')?.textContent).toBe('Inserted')
    act(() => { circleOption?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })) })
    expect(backSelect.value).toBe('circleopen')
    expect(host.querySelector('ul[role="listbox"]')).toBeNull()
    expect(host.querySelector('.transition-effect-card')).toBeNull()

    // Clicking the listbox scrollbar must not blur/close the open menu.
    act(() => { intoSelect.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })) })
    const listbox = host.querySelector('ul[role="listbox"]')
    const scrollbarEvent = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    act(() => { listbox?.dispatchEvent(scrollbarEvent) })
    expect(scrollbarEvent.defaultPrevented).toBe(true)
    expect(host.querySelector('ul[role="listbox"]')).not.toBeNull()

    // Blur also closes an open dropdown cleanly.
    act(() => { intoSelect.blur() })
    expect(host.querySelector('ul[role="listbox"]')).toBeNull()
    expect(host.querySelector('.transition-effect-card')).toBeNull()

    // Boundary notices warn when playhead is at 00:00 or the end of the timeline.
    const startHost = mount(<InsertVideoPanel playhead={0} totalDuration={10} onBack={vi.fn()} onInsert={vi.fn()} />)
    expect(startHost.textContent).toContain('Playhead is at 00:00')
    const endHost = mount(<InsertVideoPanel playhead={10} totalDuration={10} onBack={vi.fn()} onInsert={vi.fn()} />)
    expect(endHost.textContent).toContain('Playhead is at the end')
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
            active: { effect: 'nyancat', duration: 1, previousSegmentIndex: 0, progress: 0.5 },
            currentSourceTime: 0.5, currentPath: '/b.mp4', currentPlaybackRate: 1,
            previousSourceTime: 2.5, previousPath: '/a.mp4', previousPlaybackRate: 1,
            styles: { current: {}, previous: {} }
          }}
          canvas={{ width: 1920, height: 1080 }}
        />
      )
      const overlay = host.querySelector<HTMLCanvasElement>('canvas.preview-transition-overlay')
      expect(overlay?.className).toContain('pixelated')
      expect(overlay?.dataset.transitionOverlay).toBe('nyancat')
      expect(putImageData).toHaveBeenCalled()

      // Non-cat/non-shader transitions render no overlay canvas.
      mount(
        <TransitionOverlayCanvas
          preview={{
            active: { effect: 'fade', duration: 1, previousSegmentIndex: 0, progress: 0.5 },
            currentSourceTime: 0.5, currentPath: '/b.mp4', currentPlaybackRate: 1,
            previousSourceTime: 2.5, previousPath: '/a.mp4', previousPlaybackRate: 1,
            styles: { current: {}, previous: {} }
          }}
          canvas={{ width: 1080, height: 1920 }}
        />
      )
      expect(host.querySelector('canvas.preview-transition-overlay')).toBeNull()
    } finally {
      ;(contextSpy as unknown as { mockRestore: () => void }).mockRestore()
    }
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
            styles: { current: {}, previous: {} }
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
            styles: { current: {}, previous: {} }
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
      for (const effect of ['pixelize', 'vortex', 'ripple', 'shockwave', 'hexshatter', 'cyberglitch', 'cyberscan', 'holowipe', 'datamosh', 'matrix', 'nyancat', 'catlaser', 'catclaw', 'cateye', 'catpaw', 'cathead'] as const) {
        const host = mount(
          <TransitionEffectPreview
            effect={effect}
            label={`Shader: ${effect}`}
            mode="clip"
            swapScenes={effect === 'nyancat'}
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
