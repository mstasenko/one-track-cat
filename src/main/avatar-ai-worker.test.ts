import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { runAvatarAiWorker } from './avatar-ai-worker'

const mocks = vi.hoisted(() => ({ spawn: vi.fn(), restricted: vi.fn() }))
vi.mock('node:child_process', () => ({ default: { spawn: mocks.spawn }, spawn: mocks.spawn }))
vi.mock('./avatar-models', () => ({ avatarWorkerScriptPath: () => '/pack/avatar_ai_worker.py' }))
vi.mock('./export-encoder', () => ({ accessibleIntelDecodeDevices: () => Promise.resolve([]), hardwareLabelForRenderNode: vi.fn() }))
vi.mock('./intel-device', () => ({ restrictedIntelRenderNode: mocks.restricted }))

function child() {
  return Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    exitCode: null as number | null, kill: vi.fn() })
}
const options = { packDir: '/pack', modelsDir: '/models', audioPath: '/audio.f32' }
const result = { result: { frameRate: 100, hardware: 'CPU', vad: [1000], seal: [0], open: [0], spread: [0], round: [0], hap: [0], ang: [0], sad: [0] } }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.restricted.mockResolvedValue('/dev/dri/renderD130')
})

describe('Avatar AI worker launcher', () => {
  it.each([126, 127])('runs on the CPU once pkexec exits %i before the worker is ready', async (code) => {
    const denied = child()
    const cpu = child()
    mocks.spawn.mockImplementationOnce(() => {
      queueMicrotask(() => { denied.exitCode = code; denied.emit('close', code) })
      return denied
    }).mockImplementationOnce(() => {
      queueMicrotask(() => cpu.stdout.write('{"ready":true}\n'))
      cpu.stdin.once('data', () => cpu.stdout.write(`${JSON.stringify(result)}\n`))
      return cpu
    })
    const progress = vi.fn()
    const track = await runAvatarAiWorker({ ...options, onProgress: progress })
    expect(track.vad).toEqual([1])
    expect(mocks.spawn.mock.calls[0]?.[0]).toBe('/usr/bin/pkexec')
    expect(mocks.spawn.mock.calls[1]?.[0]).toBe('/pack/runtime/bin/python')
    expect(mocks.spawn.mock.calls[1]?.[1]).toContain('--cpu')
    expect(progress).toHaveBeenCalledWith('GPU authorization unavailable; continuing using CPU', 0)
  })

  it('stops an elevated worker on cancel by closing its input, never by a signal', async () => {
    const elevated = child()
    mocks.spawn.mockImplementationOnce(() => {
      elevated.stdin.once('finish', () => { elevated.exitCode = 0; elevated.emit('close', 0) })
      return elevated
    })
    const controller = new AbortController()
    const run = runAvatarAiWorker({ ...options, signal: controller.signal })
    await vi.waitFor(() => { expect(mocks.spawn).toHaveBeenCalled() })
    controller.abort()
    await expect(run).rejects.toThrow('cancelled')
    expect(elevated.kill).not.toHaveBeenCalled()
    expect(mocks.spawn).toHaveBeenCalledTimes(1)
  })
})
