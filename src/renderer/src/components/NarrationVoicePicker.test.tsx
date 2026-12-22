import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NarrationVoicePicker } from './NarrationVoicePicker'
import type { NarrationVoicePreset, NarrationVoiceSelection } from '@shared/narration-api'

const presets: NarrationVoicePreset[] = [
  { id: 'atlas', name: 'Atlas', category: 'Documentary', tagline: 'Deep warm narrator', prompt: 'Deep warm narrator', sampleText: 'Hello.', seed: 1000, pregenerated: true },
  { id: 'nova', name: 'Nova', category: 'Sci-Fi', tagline: 'Bright studio host', prompt: 'Bright studio host', sampleText: 'Hello.', seed: 1001, pregenerated: true },
  { id: 'arthur', name: 'Arthur', category: 'Documentary', tagline: 'Refined British storyteller', prompt: 'Refined British male storyteller', sampleText: 'Once.', seed: 1194, pregenerated: false }
]

let root: Root
let container: HTMLDivElement
const playMock = vi.fn().mockResolvedValue(undefined)
const pauseMock = vi.fn()
const createObjectUrlMock = vi.fn(() => 'blob:voice-preview')
const revokeObjectUrlMock = vi.fn()

class FakeAudio {
  src: string
  listeners = new Map<string, (() => void)[]>()
  constructor(src: string) { this.src = src }
  addEventListener(name: string, fn: () => void): void {
    const list = this.listeners.get(name) ?? []
    list.push(fn)
    this.listeners.set(name, list)
  }
  play = playMock
  pause = pauseMock
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, Audio: FakeAudio })
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectUrlMock })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectUrlMock })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  vi.useRealTimers()
})

describe('NarrationVoicePicker', () => {
  it('renders a 5-row custom textarea, grouped custom combobox, live hover/arrow previews, and inline recipe preview', async () => {
    const onChange = vi.fn()
    const onError = vi.fn()
    const previewVoice = vi.fn(() => Promise.resolve({
      bytes: new Uint8Array([1, 2, 3]),
      mimeType: 'audio/ogg; codecs=opus'
    }))

    function StatefulPicker(): React.JSX.Element {
      const [selection, setSelection] = useState<NarrationVoiceSelection>({ voiceId: 'original', customVoicePrompt: '' })
      return (
        <NarrationVoicePicker
          presets={presets}
          voiceId={selection.voiceId ?? 'original'}
          customVoicePrompt={selection.customVoicePrompt ?? ''}
          customVoiceSeed={selection.customVoiceSeed}
          disabled={false}
          canPreview
          previewVoice={previewVoice}
          onChange={(changes) => {
            onChange(changes)
            setSelection((prev) => ({ ...prev, ...changes }))
          }}
          onError={onError}
        />
      )
    }

    act(() => { root.render(<StatefulPicker />) })

    const textarea = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Custom voice"]')
    expect(textarea?.rows).toBe(5)

    const trigger = container.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Voice"]')
    expect(trigger?.getAttribute('aria-expanded')).toBe('false')
    act(() => { trigger?.click() })
    expect(trigger?.getAttribute('aria-expanded')).toBe('true')

    const groups = [...container.querySelectorAll('[role="group"]')].map((el) => el.getAttribute('aria-label'))
    expect(groups).toEqual(['Documentary', 'Sci-Fi'])

    // Hovering a pregenerated voice debounces 150ms before live previewing while dropdown stays open.
    const atlasOption = container.querySelector<HTMLElement>('[data-voice-id="atlas"]')
    await act(async () => {
      atlasOption?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      await Promise.resolve()
    })
    expect(previewVoice).not.toHaveBeenCalled()
    await act(async () => { vi.advanceTimersByTime(150); await Promise.resolve() })
    expect(previewVoice).toHaveBeenCalledTimes(1)
    expect(previewVoice).toHaveBeenLastCalledWith({ voiceId: 'atlas', customVoicePrompt: 'Deep warm narrator', customVoiceSeed: 1000 })
    expect(trigger?.getAttribute('aria-expanded')).toBe('true')

    // ArrowDown moves onto non-pregenerated Arthur (no auto-preview), then onto pregenerated Nova (live preview).
    await act(async () => {
      trigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
      await Promise.resolve()
    })
    expect(previewVoice).toHaveBeenCalledTimes(1)
    await act(async () => {
      trigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
      await Promise.resolve()
    })
    expect(previewVoice).toHaveBeenCalledTimes(2)
    expect(previewVoice).toHaveBeenLastCalledWith({ voiceId: 'nova', customVoicePrompt: 'Bright studio host', customVoiceSeed: 1001 })
    expect(trigger?.getAttribute('aria-expanded')).toBe('true')

    // Inline preview button on a recipe row previews Arthur without selecting or closing.
    const arthurPreview = container.querySelector<HTMLButtonElement>('button[aria-label="Preview Arthur"]')
    await act(async () => { arthurPreview?.click(); await Promise.resolve() })
    expect(previewVoice).toHaveBeenCalledTimes(3)
    expect(previewVoice).toHaveBeenLastCalledWith({ voiceId: 'arthur', customVoicePrompt: 'Refined British male storyteller', customVoiceSeed: 1194 })
    expect(onChange).not.toHaveBeenCalled()
    expect(trigger?.getAttribute('aria-expanded')).toBe('true')

    // Clicking Arthur selects it, populates the 5-row textarea, and closes the popover.
    const arthurOption = container.querySelector<HTMLElement>('[data-voice-id="arthur"]')
    await act(async () => { arthurOption?.click(); await Promise.resolve() })
    expect(onChange).toHaveBeenCalledWith({
      voiceId: 'arthur',
      customVoicePrompt: 'Refined British male storyteller',
      customVoiceSeed: 1194
    })
    expect(textarea?.value).toBe('Refined British male storyteller')
    expect(trigger?.getAttribute('aria-expanded')).toBe('false')

    // Escape closes on outside/escape, and selecting via Enter works too.
    act(() => { trigger?.click() })
    act(() => { trigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(trigger?.getAttribute('aria-expanded')).toBe('false')
    act(() => { trigger?.click() })
    await act(async () => { document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); await Promise.resolve() })
    expect(trigger?.getAttribute('aria-expanded')).toBe('false')

    act(() => { trigger?.click() })
    await act(async () => {
      trigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
      await Promise.resolve()
    })
    await act(async () => {
      trigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await Promise.resolve()
    })
    expect(onChange).toHaveBeenLastCalledWith({ voiceId: 'atlas', customVoicePrompt: 'Deep warm narrator', customVoiceSeed: 1000 })
    expect(trigger?.getAttribute('aria-expanded')).toBe('false')

    act(() => { root.unmount() })
    expect(revokeObjectUrlMock).toHaveBeenCalled()
    root = createRoot(container)
  })

  it('dims trigger when custom text overrides preset, suppresses abort errors, and supports re-roll', async () => {
    const onChange = vi.fn()
    const onError = vi.fn()
    const previewVoice = vi.fn()
      .mockRejectedValueOnce(new DOMException('Narration preview cancelled', 'AbortError'))
      .mockRejectedValueOnce(new Error('synth failed'))
      .mockResolvedValue({ bytes: new Uint8Array([4, 5]), mimeType: 'audio/wav' })

    act(() => {
      root.render(
        <NarrationVoicePicker
          presets={presets}
          voiceId="atlas"
          customVoicePrompt="Bright playful host"
          customVoiceSeed={42}
          disabled={false}
          canPreview
          previewVoice={previewVoice}
          onChange={onChange}
          onError={onError}
        />
      )
    })

    const trigger = container.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Voice"]')
    expect(trigger?.style.opacity).toBe('0.55')
    const customPreview = container.querySelector<HTMLButtonElement>('button[aria-label="Preview custom voice"]')
    await act(async () => { customPreview?.click(); await Promise.resolve() })
    expect(onError).not.toHaveBeenCalled()
    await act(async () => { customPreview?.click(); await Promise.resolve() })
    expect(onError).toHaveBeenCalledOnce()

    const reroll = container.querySelector<HTMLButtonElement>('button[aria-label="Re-roll voice"]')
    await act(async () => { reroll?.click(); await Promise.resolve() })
    expect(onChange).toHaveBeenCalledWith({ customVoiceSeed: 43 })
    expect(previewVoice).toHaveBeenLastCalledWith({ voiceId: 'atlas', customVoicePrompt: 'Bright playful host', customVoiceSeed: 43 })
  })
})
