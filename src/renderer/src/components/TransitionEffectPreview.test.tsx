import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSession } from '../model/timeline'
import { AssetPanel } from './AssetPanel'
import { isRunnerTransition, legacyTransitionEffects, transitionEffects } from '@shared/transitions/registry'
import { InsertVideoPanel, VideoTransitionOptions } from './TransitionControls'
import { TransitionEffectPreview } from './TransitionEffectPreview'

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

function selectValue(select: HTMLSelectElement, value: string): void {
  act(() => {
    select.value = value
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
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
    selectValue(rangeEffectSelect, 'fade')
    act(() => { rangeEffectSelect.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })) })
    expect(host.querySelector('.transition-effect-card')?.getAttribute('aria-label')).toBe('Preview of Fade (Intro)')
    const rainOption = Array.from(host.querySelectorAll('li[role="option"]'))
      .find((item) => item.textContent.trim() === 'Code rain')
    act(() => { rainOption?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    expect(host.querySelector('.transition-effect-card')?.getAttribute('aria-label')).toBe('Preview of Code rain (Intro)')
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
    selectValue(intoSelect, 'none')
    expect(intoSelect.value).toBe('none')
    expect(host.querySelector('.transition-effect-card')).toBeNull()

    act(() => { intoSelect.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })) })
    const rainbowOption = Array.from(host.querySelectorAll('li[role="option"]'))
      .find((item) => item.textContent.trim() === 'Rainbow trail')
    if (!rainbowOption) throw new Error('Rainbow trail option missing')
    act(() => { rainbowOption.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    expect(host.querySelector('.transition-effect-card')?.getAttribute('aria-label')).toBe('Preview of Rainbow trail · Into inserted')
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

  it('offers Intro and Outro only the effects that export draws against black', () => {
    const host = mount(<VideoTransitionOptions session={session} onBack={vi.fn()} />)
    const values = Array.from(selectByLabel(host, 'Effect').options, (option) => option.value)
    expect(values.filter((value) => isRunnerTransition(value))).toEqual([])
    expect(values.sort()).toEqual(['none', ...legacyTransitionEffects].sort())
  })

  it('pre-selects a random Intro effect once and keeps a saved Outro effect', () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.999)
    try {
      const saved = { ...session, videoTransitions: [{ id: 'outro', start: 8.5, duration: 1.5, out: { effect: 'coderain' as const, duration: 1.5 } }] }
      const host = mount(<VideoTransitionOptions session={saved} onBack={vi.fn()} />)
      const effect = selectByLabel(host, 'Effect')
      // The draw covers only what Intro and Outro accept: near 1 it is the last legacy effect, not a runner one.
      expect(effect.value).toBe(legacyTransitionEffects.at(-1))
      selectValue(selectByLabel(host, 'Where'), 'end')
      expect(effect.value).toBe('coderain')
      selectValue(selectByLabel(host, 'Where'), 'start')
      expect(effect.value).toBe(legacyTransitionEffects.at(-1))
      expect(random).toHaveBeenCalledOnce()
    } finally { random.mockRestore() }
  })

  it('pre-selects a random transition for each side of an inserted video, and none for a side the playhead rules out', () => {
    const random = vi.spyOn(Math, 'random').mockReturnValueOnce(0).mockReturnValueOnce(0.999)
    try {
      const onInsert = vi.fn()
      const panel = (playhead: number): React.JSX.Element =>
        <InsertVideoPanel playhead={playhead} totalDuration={10} onBack={vi.fn()} onInsert={onInsert} />
      const host = mount(panel(3))
      const [first, last] = [transitionEffects[0], transitionEffects.at(-1)]
      expect(selectByLabel(host, 'Into inserted video').value).toBe(first)
      expect(selectByLabel(host, 'Back to timeline').value).toBe(last)
      act(() => { buttonByText(host, 'Select video').click() })
      expect(onInsert).toHaveBeenLastCalledWith({ into: { effect: first, duration: 2 }, back: { effect: last, duration: 2 } })

      mount(panel(0))
      expect(selectByLabel(host, 'Into inserted video').value).toBe('none')
      act(() => { buttonByText(host, 'Select video').click() })
      expect(onInsert).toHaveBeenLastCalledWith({ back: { effect: last, duration: 2 } })
      mount(panel(10))
      expect(selectByLabel(host, 'Back to timeline').value).toBe('none')
      act(() => { buttonByText(host, 'Select video').click() })
      expect(onInsert).toHaveBeenLastCalledWith({ into: { effect: first, duration: 2 } })
      expect(random).toHaveBeenCalledTimes(2)
    } finally { random.mockRestore() }
  })

})
