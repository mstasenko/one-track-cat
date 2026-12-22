import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NarrationReview, NarrationVoicePreset } from '@shared/narration-api'
import { NarrationPanel } from './NarrationPanel'
import { useEditorStore } from '../model/store'
import { createSession } from '../model/timeline'

vi.mock('../model/export-request', () => ({ prepareExportRequest: (session: unknown) => Promise.resolve(session) }))

const id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
const draft: NarrationReview = {
  id, stage: 'cleaned', approved: false, contentKey: 'audio', range: [0, 10], language: 'en', strength: 'balanced',
  recognition: { speechDetection: 'balanced' },
  originalPath: '/original.wav', speechPath: '/speech.wav', backgroundPath: '/background.wav',
  phrases: [{ id: 'phrase-0', start: 1, end: 5, text: 'Wait here.', revisedText: 'Wait here.', needsTimingReview: true }]
}
const presets: NarrationVoicePreset[] = [
  { id: 'arthur', name: 'Arthur', category: 'Documentary', tagline: 'British storyteller', prompt: 'Refined British male storyteller', sampleText: 'Hello.', seed: 1194, pregenerated: false }
]

let root: Root
let container: HTMLDivElement
const api = {
  status: vi.fn(),
  voices: vi.fn(),
  previewVoice: vi.fn(),
  analyze: vi.fn(),
  load: vi.fn(),
  generate: vi.fn(),
  cancel: vi.fn(),
  progress: vi.fn()
}

function Wrapper() {
  const session = useEditorStore((state) => state.session)
  if (!session) return null
  const overlay = session.overlays.find((item) => item.id === session.selectedOverlayId)
  return <NarrationPanel key={overlay ? 'inspector' : 'add'} session={session} overlay={overlay?.type === 'audio' ? overlay : undefined} onBack={vi.fn()} />
}

async function mount(): Promise<void> {
  await act(async () => { root.render(<Wrapper />); await Promise.resolve() })
}

beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  api.status.mockResolvedValue({ available: true, message: 'Ready' })
  api.voices.mockResolvedValue(presets)
  api.analyze.mockResolvedValue(draft)
  api.load.mockResolvedValue(draft)
  api.progress.mockReturnValue(() => undefined)
  Object.defineProperty(window, 'otc', { configurable: true, value: { narration: api, waveform: vi.fn().mockResolvedValue([]) } })
  useEditorStore.setState({
    session: createSession({ path: '/video.mp4', name: 'video', size: 1, modifiedAt: 1,
      duration: 10, width: 1280, height: 720, fps: 30, videoCodec: 'h264', hasAudio: true }),
    history: [], future: [], gesture: null, error: null
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
})

describe('NarrationPanel voice picker availability', () => {
  it('enables voice selection before Recognize, preserves it through installReview, and stays unlocked on timing review', async () => {
    await mount()
    const trigger = container.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Voice"]')
    const custom = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Custom voice"]')
    const generate = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Generate')
    expect(trigger?.disabled).toBe(false)
    expect(custom?.disabled).toBe(false)
    expect(custom?.rows).toBe(5)
    expect(generate?.disabled).toBe(true)

    await act(async () => {
      if (!trigger) throw new Error('Missing Voice combobox')
      trigger.click()
      await Promise.resolve()
    })
    await act(async () => {
      const option = container.querySelector<HTMLElement>('[data-voice-id="arthur"]')
      if (!option) throw new Error('Missing Arthur option')
      option.click()
      await Promise.resolve()
    })
    expect(container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Custom voice"]')?.value).toBe('Refined British male storyteller')

    const improve = container.querySelector<HTMLInputElement>('input[aria-label="Improve transcript"]')
    const recognize = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Recognize')
    expect(improve?.checked).toBe(false)
    expect(improve?.disabled).toBe(false)
    if (!improve || !recognize) throw new Error('Missing Improve transcript or Recognize')
    expect(improve.compareDocumentPosition(recognize) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await act(async () => { improve.click(); await Promise.resolve() })
    await act(async () => { recognize.click(); await Promise.resolve() })
    expect(api.analyze).toHaveBeenCalledWith(expect.anything(), [0, 10], 'auto', false,
      { speechDetection: 'balanced', audio: 'original' }, true)
    expect(useEditorStore.getState().session?.overlays[0]).toMatchObject({
      narration: { voiceId: 'arthur', customVoicePrompt: 'Refined British male storyteller', customVoiceSeed: 1194 }
    })
    expect(container.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Voice"]')?.disabled).toBe(false)
    expect(container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Custom voice"]')?.disabled).toBe(false)
    expect([...container.querySelectorAll('button')].find((button) => button.textContent === 'Generate')?.disabled).toBe(true)
  })
})
