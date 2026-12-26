import { access, mkdtemp, rm, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const send = vi.fn()
const destroyedSend = vi.fn(() => { throw new Error('Object has been destroyed') })

vi.mock('electron', () => ({
  BrowserWindow: {
    getAllWindows: () => [
      { isDestroyed: () => true, webContents: { send: destroyedSend } },
      { isDestroyed: () => false, webContents: { isDestroyed: () => true, send: destroyedSend } },
      { webContents: { send } }
    ]
  }
}))

import { JobManager } from './jobs'
import { muxStallLimitMs, stallLimitForBytes } from './export-bitrate'

beforeEach(() => { send.mockClear(); destroyedSend.mockClear() })

describe('media job progress', () => {
  it('isolates frame allocator settings to FFmpeg children', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'otc-worker-environment-'))
    const executable = join(directory, 'ffmpeg')
    vi.stubEnv('MALLOC_ARENA_MAX', '7')
    try {
      // A real child verifies launch-time environment isolation without media or a GPU.
      await symlink(process.execPath, executable)
      const expected = process.platform === 'linux' ? '2' : '7'
      const check = (value: string): string => `if(process.env.MALLOC_ARENA_MAX!==${JSON.stringify(value)})process.exit(2)`
      await new JobManager().run(executable, ['-e', check(expected)], 'export', 1)
      await new JobManager().run(process.execPath, ['-e', check('7')], 'export', 1)
      expect(process.env.MALLOC_ARENA_MAX).toBe('7')
    } finally {
      vi.unstubAllEnvs()
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('ignores FFmpeg N/A timestamps before reporting numeric progress', async () => {
    const script = "process.stdout.write('out_time_us=N/A\\nout_time_us=5000000\\n')"
    await new JobManager().run(process.execPath, ['-e', script], 'export', 10)

    const updates = send.mock.calls.map((call) => call[1] as { progress: number; message: string })
    expect(updates.map(({ message }) => message)).toEqual(['Queued', 'Starting', '50%', 'Complete'])
    expect(updates.every(({ progress }) => Number.isFinite(progress))).toBe(true)
    expect(destroyedSend).not.toHaveBeenCalled()
  })

  it('keeps a fallback note on lifecycle and progress updates, but not errors', async () => {
    const script = "process.stdout.write('out_time_us=5000000\\n')"
    await new JobManager().run(process.execPath, ['-e', script], 'export', 10, undefined, 'GPU fallback')

    const updates = send.mock.calls.map((call) => call[1] as { message: string })
    expect(updates.map(({ message }) => message)).toEqual([
      'GPU fallback: Queued', 'GPU fallback: Starting', 'GPU fallback: 50%', 'GPU fallback: Complete'
    ])

    send.mockClear()
    await expect(new JobManager().run('/missing-otc-processor', [], 'export', 10, undefined, 'GPU fallback')).rejects.toThrow()
    expect(send.mock.calls.at(-1)?.[1]).toMatchObject({ message: 'Could not start media processor' })
  })

  it('reports a process startup failure once', async () => {
    await expect(new JobManager().run('/missing-otc-processor', [], 'export', 10)).rejects.toThrow()
    await new Promise((resolve) => setTimeout(resolve, 0))

    const states = send.mock.calls.map((call) => (call[1] as { state: string }).state)
    expect(states.filter((state) => state === 'failed')).toHaveLength(1)
    expect(states).not.toContain('completed')
  })

  it('does not report an unexpected process kill as cancellation', async () => {
    const script = "process.kill(process.pid, 'SIGKILL')"
    await expect(new JobManager().run(process.execPath, ['-e', script], 'export', 10)).rejects.toThrow()

    const states = send.mock.calls.map((call) => (call[1] as { state: string }).state)
    expect(states).toContain('failed')
    expect(states).not.toContain('cancelled')
  })

  it('cancels and drains owned children during shutdown', async () => {
    const script = "process.on('SIGINT', () => setTimeout(() => process.exit(0), 20)); setInterval(() => {}, 1000)"
    const manager = new JobManager()
    const run = manager.run(process.execPath, ['-e', script], 'export', 10)
    await new Promise((resolve) => setTimeout(resolve, 25))

    const shutdown = manager.shutdown()
    expect(manager.shutdown()).toBe(shutdown)
    await expect(run).rejects.toThrow('Job cancelled')
    await shutdown
    await expect(manager.run(process.execPath, ['-e', 'process.exit(0)'], 'export', 1)).rejects.toThrow('shutting down')

    const states = send.mock.calls.map((call) => (call[1] as { state: string }).state)
    expect(states).toContain('cancelled')
  })

  it('kills a child whose output time stops moving, and only that one', async () => {
    // A hung FFmpeg 7.0.2 goes on printing progress blocks with a frozen time; this one also ignores SIGINT.
    const fake = (steps: number, seconds: number): string => [
      "process.on('SIGINT', () => {})",
      `let step = 0; setInterval(() => { step = Math.min(step + 1, ${steps});`,
      "process.stdout.write('out_time_us=' + step * 100000 + '\\nprogress=continue\\n') }, 100)",
      `setTimeout(() => process.exit(0), ${seconds * 1000})`
    ].join(';')
    const limit = 1_500
    const manager = new JobManager(limit)
    const started = Date.now()
    const settled = (run: Promise<void>): Promise<number> => run.then(() => Date.now() - started, () => Date.now() - started)
    // Moves every 100 ms for three limits: slow but progressing. The other moves twice, then would hang for a minute.
    const slow = manager.run(process.execPath, ['-e', fake(1_000, 3 * limit / 1000)], 'export', 10)
    const hung = manager.run(process.execPath, ['-e', fake(2, 60)], 'export', 10)
    const [slowAt, hungAt] = [settled(slow), settled(hung)]

    await expect(hung).rejects.toThrow('Media processing made no progress for too long and was stopped')
    await expect(slow).resolves.toBeUndefined()
    expect(await hungAt).toBeGreaterThanOrEqual(limit)
    expect(await hungAt).toBeLessThan(await slowAt)
    expect(manager.hasActiveJobs()).toBe(false)
    const states = send.mock.calls.map((call) => (call[1] as { state: string }).state)
    expect(states.filter((state) => state === 'failed')).toHaveLength(1)
    expect(states.filter((state) => state === 'completed')).toHaveLength(1)
  }, 20_000)

  it('escalates an owned child that ignores SIGINT during shutdown', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'otc-job-shutdown-'))
    const marker = join(directory, 'ready')
    const script = [
      "process.on('SIGINT', () => {})",
      `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ready')`,
      'setInterval(() => {}, 1000)'
    ].join(';')
    const manager = new JobManager()
    const run = manager.run(process.execPath, ['-e', script], 'export', 10)
    try {
      await vi.waitFor(async () => access(marker), { timeout: 3_000, interval: 10 })
      const shutdown = manager.shutdown()
      await expect(run).rejects.toThrow('Job cancelled')
      await shutdown
    } finally {
      await manager.shutdown()
      await run.catch(() => undefined)
      await rm(directory, { recursive: true, force: true })
    }
  }, 10_000)

  it('scales muxStallLimitMs with intermediate file size between 10 and 60 minutes', async () => {
    const { writeFile } = await import('node:fs/promises')
    const dir = await mkdtemp(join(tmpdir(), 'otc-mux-stall-'))
    try {
      const small = join(dir, 'small.mp4')
      await writeFile(small, '0123')
      expect(await muxStallLimitMs([small])).toBe(10 * 60_000)
      expect(await muxStallLimitMs([join(dir, 'missing.mp4')])).toBe(10 * 60_000)
      expect(stallLimitForBytes(35 * 1024 ** 3)).toBe((35 * 20 + 60) * 1000)
      expect(stallLimitForBytes(500 * 1024 ** 3)).toBe(60 * 60_000)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
