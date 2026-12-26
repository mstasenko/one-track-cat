import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import type { NarrationReview } from '../narration-api'
import type { ExportRequest } from '../types'
import { SessionPathRegistry } from './path-registry'
import { registerNarrationIpc } from './narration-ipc'

const mock = vi.hoisted(() => ({
  directory: '',
  handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
  start: vi.fn(),
  request: vi.fn<(value: Record<string, unknown>) => Promise<unknown>>(),
  close: vi.fn(),
  stopped: vi.fn(),
  pack: vi.fn(),
  render: vi.fn(),
  models: vi.fn()
}))

vi.mock('electron', () => ({
  app: { getPath: () => mock.directory },
  ipcMain: {
    handle: (name: string, callback: (...args: unknown[]) => Promise<unknown>) => mock.handlers.set(name, callback)
  }
}))
vi.mock('./narration-worker', () => ({
  requireVoicePack: mock.pack,
  NarrationWorker: class {
    start = mock.start
    request = mock.request
    close = mock.close
    stopped = mock.stopped
  }
}))
vi.mock('./narration-audio', () => ({ narrationFfmpeg: mock.render }))
vi.mock('./narration-models', () => ({ ensureNarrationModels: mock.models }))

const event = { sender: { send: vi.fn() } }
const project: ExportRequest = {
  canvas: { width: 64, height: 36, fps: 30, fit: 'contain' },
  outputPath: '/renderer-choice.mp4',
  overlays: [],
  sources: [{
    id: 's',
    metadata: {
      path: '/source.mp4', name: 'source', size: 1, modifiedAt: 1, width: 64, height: 36,
      duration: 10, fps: 30, videoCodec: 'h264', hasAudio: true
    }
  }],
  segments: [{ id: 'v', sourceId: 's', sourceStart: 0, sourceEnd: 10 }]
}

async function invoke(name: string, ...args: unknown[]): Promise<unknown> {
  const handler = mock.handlers.get(`narration:${name}`)
  if (!handler) throw new Error('Missing handler')
  return handler(event, ...args)
}

beforeEach(async () => {
  vi.clearAllMocks()
  mock.directory = await mkdtemp(join(tmpdir(), 'otc-narration-preview-'))
  mock.pack.mockResolvedValue('/pack')
  mock.models.mockResolvedValue('/model-cache')
  mock.start.mockResolvedValue(undefined)
  mock.stopped.mockResolvedValue(undefined)
  mock.render.mockImplementation((args: string[]) => writeFile(args.at(-1) ?? '', 'audio'))
  registerNarrationIpc(new SessionPathRegistry(), vi.fn((value: unknown) => Promise.resolve(value as ExportRequest)))
})

afterEach(async () => {
  await rm(mock.directory, { recursive: true, force: true })
})

describe('Narration IPC preview superseding', () => {
  it('supersedes an in-flight custom preview with a newer preview or analyze while keeping bundled previews instant', async () => {
    const rejectors: ((error: Error) => void)[] = []
    mock.request.mockImplementation(async (value: Record<string, unknown>) => {
      if (value.action === 'design_voice') {
        return await new Promise((_resolve, reject) => { rejectors.push(reject) })
      }
      if (value.action === 'separate') return { speechPath: value.speech, backgroundPath: value.background }
      if (value.action === 'transcribe') return [{ start: 1, end: 3, text: 'Hello.' }]
      return [JSON.stringify({ segments: [{ id: 'phrase-0', text: 'Hello.' }] })]
    })

    const first = invoke('preview-voice', { customVoicePrompt: 'First custom', customVoiceSeed: 1 })
    await vi.waitFor(() => { expect(rejectors).toHaveLength(1) })
    const second = invoke('preview-voice', { customVoicePrompt: 'Second custom', customVoiceSeed: 2 })
    await vi.waitFor(() => { expect(mock.close).toHaveBeenCalledWith(true) })
    rejectors[0]?.(new Error('Narration cancelled'))
    await expect(first).rejects.toThrow('cancelled')
    await vi.waitFor(() => { expect(rejectors).toHaveLength(2) })

    // Starting analyze supersedes the second preview cleanly instead of throwing "still releasing".
    const analyzePromise = invoke('analyze', project, [0, 10], 'en')
    await vi.waitFor(() => { expect(mock.close).toHaveBeenCalledTimes(2) })
    rejectors[1]?.(new Error('Narration cancelled'))
    await expect(second).rejects.toThrow('cancelled')
    const draft = await analyzePromise as NarrationReview
    expect(draft.stage).toBe('cleaned')

    // Bundled instant voice preview succeeds even while a job is active; custom preview waits politely.
    let releaseJob: ((error: Error) => void) | undefined
    mock.request.mockImplementation(() => new Promise((_resolve, reject) => { releaseJob = reject }))
    const activeJob = invoke('analyze', project, [0, 10], 'en')
    await vi.waitFor(() => { expect(releaseJob).toBeDefined() })
    await expect(invoke('preview-voice', {
      voiceId: 'atlas',
      customVoicePrompt: 'Deep warm resonant baritone male documentary narrator, calm, steady, cinematic and clear',
      customVoiceSeed: 1000
    })).resolves.toMatchObject({ mimeType: 'audio/ogg; codecs=opus' })
    await expect(invoke('preview-voice', { customVoicePrompt: 'Brand new custom voice', customVoiceSeed: 9 }))
      .rejects.toThrow('Wait for the current Re-voice task')
    releaseJob?.(new Error('Narration cancelled'))
    await expect(activeJob).rejects.toThrow('cancelled')
  })

  it('skips progress IPC sends after the requesting sender is destroyed', async () => {
    mock.request.mockImplementation((value: Record<string, unknown>) => {
      if (value.action === 'separate') return Promise.resolve({ speechPath: value.speech, backgroundPath: value.background })
      if (value.action === 'transcribe') return Promise.resolve([{ start: 1, end: 3, text: 'Hello.' }])
      return Promise.resolve([JSON.stringify({ segments: [{ id: 'phrase-0', text: 'Hello.' }] })])
    })
    const destroyedSend = vi.fn(() => { throw new Error('Object has been destroyed') })
    const handler = mock.handlers.get('narration:analyze')
    if (!handler) throw new Error('Missing handler')
    const draft = await handler({ sender: { send: destroyedSend, isDestroyed: () => true } }, project, [0, 10], 'en') as NarrationReview
    expect(draft.stage).toBe('cleaned')
    expect(destroyedSend).not.toHaveBeenCalled()
  })
})
