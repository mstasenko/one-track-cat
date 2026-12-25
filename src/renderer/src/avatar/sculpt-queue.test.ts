import { afterEach, describe, expect, it, vi } from 'vitest'
import { sculpt } from './character'
import { Mesh } from './mesh'
import { createSculptQueue } from './sculpt-queue'
import type { PreparedMesh, SculptRequest } from './sculpt-worker'
import { analyzeCatPhoto } from './photo'
import type { AvatarPose } from './types'
import { sculptSuite } from '../../../../tests/sculpt-suite'

function sampleCat() {
  const data = new Uint8ClampedArray(32 * 32 * 4).fill(180)
  return analyzeCatPhoto({ width: 32, height: 32, data })
}

function fakeMesh(tag: number): PreparedMesh {
  const vertices = new Float32Array(32)
  vertices[0] = tag
  const indices = new Uint32Array(6)
  return { vertices, indices, n: 2, count: 6, frame: new Float32Array(20), occluders: new Float32Array(48), lights: new Float32Array(32), fur: 0, opaque: 6 }
}

describe('sculpt-queue and sculpt-worker', sculptSuite, () => {
  const originalWorker = globalThis.Worker

  afterEach(() => {
    globalThis.Worker = originalWorker
    vi.restoreAllMocks()
  })

  it('delivers parallel worker meshes in strict frame order and recycles buffers', async () => {
    const recycled: boolean[] = []
    let workerSeq = 0
    class FakeWorker {
      onmessage: ((event: MessageEvent<PreparedMesh>) => void) | null = null
      onmessageerror: (() => void) | null = null
      onerror: ((event: ErrorEvent) => void) | null = null
      terminated = false
      private readonly id = workerSeq++
      postMessage(job: SculptRequest): void {
        recycled.push(!('cat' in job))
        const yaw = job.pose.yaw ?? 0
        // Reverse arrival timing across workers to prove strict ordering.
        const delay = this.id === 0 ? 12 : 2
        setTimeout(() => {
          if (this.terminated) return
          this.onmessage?.({ data: fakeMesh(yaw) } as MessageEvent<PreparedMesh>)
        }, delay)
      }
      terminate(): void { this.terminated = true }
    }
    globalThis.Worker = FakeWorker as unknown as typeof Worker
    const drawn: number[] = []
    const queue = createSculptQueue(
      {
        cat: sampleCat(),
        drawPrepared: (mesh, pose) => {
          drawn.push(mesh.vertices[0] ?? -1)
          expect(mesh.vertices[0]).toBe(pose.yaw)
        }
      },
      10,
      0.35,
      (i): Partial<AvatarPose> => ({ yaw: i + 1 })
    )
    for (let i = 0; i < 10; i += 1) await queue.drawNext()
    expect(drawn).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    expect(recycled.some(Boolean)).toBe(true)
    await expect(queue.drawNext()).rejects.toThrow('No queued avatar frame')
    queue.dispose()
  })

  it('propagates worker errors, message errors, aborts, and missing profile cleanly', async () => {
    expect(() => createSculptQueue(
      { cat: null, drawPrepared: vi.fn() },
      2,
      0.35,
      () => ({})
    )).toThrow('Missing avatar profile')

    const abortController = new AbortController()
    abortController.abort()
    expect(() => createSculptQueue(
      { cat: sampleCat(), drawPrepared: vi.fn() },
      2,
      0.35,
      () => ({}),
      abortController.signal
    )).toThrow('Avatar rendering cancelled')

    let failMode: 'error' | 'messageerror' = 'error'
    class FailingWorker {
      onmessage: ((event: MessageEvent<PreparedMesh>) => void) | null = null
      onmessageerror: (() => void) | null = null
      onerror: ((event: ErrorEvent) => void) | null = null
      postMessage(): void {
        setTimeout(() => {
          if (failMode === 'error') this.onerror?.({ message: 'boom' } as ErrorEvent)
          else this.onmessageerror?.()
        }, 1)
      }
      terminate(): void { /* noop */ }
    }
    globalThis.Worker = FailingWorker as unknown as typeof Worker

    const q1 = createSculptQueue({ cat: sampleCat(), drawPrepared: vi.fn() }, 1, 0.35, () => ({}))
    await expect(q1.drawNext()).rejects.toThrow('boom')
    q1.dispose()

    failMode = 'messageerror'
    const q2 = createSculptQueue({ cat: sampleCat(), drawPrepared: vi.fn() }, 1, 0.35, () => ({}))
    await expect(q2.drawNext()).rejects.toThrow('Invalid avatar worker message')
    q2.dispose()

    // Adaptive worker count leaves two threads free, caps at 8 and at total frames.
    const originalConcurrency = navigator.hardwareConcurrency
    const countWorkers = (cores: number, total: number): number => {
      Object.defineProperty(navigator, 'hardwareConcurrency', { configurable: true, value: cores })
      let spawned = 0
      class CountingWorker {
        onmessage: ((event: MessageEvent<PreparedMesh>) => void) | null = null
        onmessageerror: (() => void) | null = null
        onerror: ((event: ErrorEvent) => void) | null = null
        constructor() { spawned += 1 }
        postMessage(): void { /* noop */ }
        terminate(): void { /* noop */ }
      }
      globalThis.Worker = CountingWorker as unknown as typeof Worker
      const q = createSculptQueue({ cat: sampleCat(), drawPrepared: vi.fn() }, total, 0.35, () => ({}))
      q.dispose()
      return spawned
    }
    try {
      expect(countWorkers(24, 10)).toBe(8)
      expect(countWorkers(16, 10)).toBe(8)
      expect(countWorkers(12, 10)).toBe(8)
      expect(countWorkers(12, 4)).toBe(4)
      expect(countWorkers(8, 10)).toBe(6)
      expect(countWorkers(6, 10)).toBe(4)
      expect(countWorkers(4, 10)).toBe(2)
      expect(countWorkers(2, 10)).toBe(1)
      expect(countWorkers(1, 10)).toBe(1)
    } finally {
      Object.defineProperty(navigator, 'hardwareConcurrency', { configurable: true, value: originalConcurrency })
    }

    const liveAbort = new AbortController()
    class SlowWorker {
      onmessage: ((event: MessageEvent<PreparedMesh>) => void) | null = null
      onmessageerror: (() => void) | null = null
      onerror: ((event: ErrorEvent) => void) | null = null
      postMessage(): void { /* never resolves */ }
      terminate(): void { /* noop */ }
    }
    globalThis.Worker = SlowWorker as unknown as typeof Worker
    const q3 = createSculptQueue({ cat: sampleCat(), drawPrepared: vi.fn() }, 2, 0.35, () => ({}), liveAbort.signal)
    const pending = q3.drawNext()
    liveAbort.abort()
    await expect(pending).rejects.toThrow('Avatar rendering cancelled')
  })

  it('sculpts frames inside sculpt-worker and recycles transferred buffers', async () => {
    const posted: PreparedMesh[] = []
    const originalPost = self.postMessage.bind(self)
    vi.spyOn(self, 'postMessage').mockImplementation(((msg: PreparedMesh) => {
      posted.push(msg)
    }) as typeof self.postMessage)
    try {
      await import('./sculpt-worker')
      const handler = self.onmessage as ((event: MessageEvent<SculptRequest>) => void) | null
      expect(handler).toBeTypeOf('function')
      const cat = { ...sampleCat(), source: undefined }
      handler?.({ data: { cat, detail: 0.35, pose: { yaw: 10, open: 0.3 } } } as MessageEvent<SculptRequest>)
      expect(posted).toHaveLength(1)
      const first = posted[0]
      if (!first) throw new Error('Expected initial sculpted mesh')
      expect(first.n).toBeGreaterThan(1000)
      expect(first.count).toBeGreaterThan(3000)
      handler?.({
        data: {
          pose: { yaw: -12, open: 0.5 },
          vertices: first.vertices.buffer,
          indices: first.indices.buffer
        }
      } as MessageEvent<SculptRequest>)
      expect(posted).toHaveLength(2)
      expect(posted[1]?.n ?? 0).toBeGreaterThan(1000)
      // Export frames come from this worker, preview frames from the renderer's own sculpt: one frame, one light.
      const pose: Partial<AvatarPose> = { pet: 'neon-jellyfish', time: 2.2, droneOffset: [-150, -20, 90] }
      handler?.({ data: { pose, vertices: first.vertices.buffer, indices: first.indices.buffer } } as MessageEvent<SculptRequest>)
      const preview = sculpt(new Mesh(), cat, pose).lights
      expect(posted[2]?.lights[8 * 3 + 7]).toBeGreaterThan(0)
      expect(Array.from(posted[2]?.lights ?? [])).toEqual(Array.from(preview))
    } finally {
      self.postMessage = originalPost
    }
  })
})
