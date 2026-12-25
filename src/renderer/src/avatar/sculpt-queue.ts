import type { AvatarPose } from './types'
import type { PreparedMesh, SculptRequest } from './sculpt-worker'
import type { AvatarRenderer } from './webgl'

interface Pending {
  worker: Worker
  pose: Partial<AvatarPose>
  ready: Promise<PreparedMesh | Error>
  cancel: () => void
}

function submit(worker: Worker, job: SculptRequest): Pending {
  // A later worker may fail before its turn. Deliver errors in order, too.
  let cancel!: () => void
  const ready = new Promise<PreparedMesh | Error>((resolve) => {
    cancel = () => { resolve(new Error('Avatar rendering cancelled')) }
    worker.onmessage = (event: MessageEvent<PreparedMesh>) => { resolve(event.data) }
    worker.onmessageerror = () => { resolve(new Error('Invalid avatar worker message')) }
    worker.onerror = (event) => { resolve(new Error(event.message || 'Avatar worker failed')) }
  })
  worker.postMessage(job, 'cat' in job ? [] : [job.vertices, job.indices])
  return { worker, pose: job.pose, ready, cancel }
}

export interface SculptQueue {
  drawNext: () => Promise<void>
  dispose: () => void
}

/** One outstanding mesh per worker. Only the render thread owns the WebGL context. */
export function createSculptQueue(
  renderer: Pick<AvatarRenderer, 'cat' | 'drawPrepared'>,
  total: number,
  detail: number,
  poseAt: (i: number) => Partial<AvatarPose>,
  signal?: AbortSignal,
  options?: { skipStaticDesk?: boolean }
): SculptQueue {
  if (!renderer.cat) throw new Error('Missing avatar profile')
  const cat = { ...renderer.cat, source: undefined }
  const skipStaticDesk = Boolean(options?.skipStaticDesk)
  const cores = typeof navigator !== 'undefined' && Number.isFinite(navigator.hardwareConcurrency)
    ? navigator.hardwareConcurrency
    : 2
  // Two threads stay free for the render thread, the GPU process and the encoder. Counted in threads, not cores: a
  // hyperthread sibling still adds sculpt throughput (on 6 threads, 4 workers render about 7 % faster than 3). The cap of
  // 8 bounds memory, a full-size mesh per worker.
  const width = Math.min(total, 8, Math.max(1, cores - 2))
  const workers: Worker[] = []
  const pending: Pending[] = []
  let next = 0

  function dispose(): void {
    signal?.removeEventListener('abort', dispose)
    for (const item of pending) item.cancel()
    for (const worker of workers) worker.terminate()
    workers.length = 0
    pending.length = 0
  }

  function enqueue(worker: Worker, reuse?: PreparedMesh): void {
    if (next >= total) return
    const pose = poseAt(next++)
    const job = reuse
      ? { pose, vertices: reuse.vertices.buffer, indices: reuse.indices.buffer }
      : { pose, detail, cat, ...(skipStaticDesk ? { skipStaticDesk: true } : {}) }
    pending.push(submit(worker, job))
  }

  async function drawNext(): Promise<void> {
    const item = pending[0]
    if (!item) throw new Error('No queued avatar frame')
    const mesh = await item.ready
    pending.shift()
    if (signal?.aborted) throw new Error('Avatar rendering cancelled')
    if (mesh instanceof Error) throw mesh
    renderer.drawPrepared(mesh, item.pose)
    // bufferData has consumed both views. Recycle while readback and encoding run.
    enqueue(item.worker, mesh)
  }

  try {
    if (signal?.aborted) throw new Error('Avatar rendering cancelled')
    signal?.addEventListener('abort', dispose, { once: true })
    for (let i = 0; i < width; i += 1) {
      const worker = new Worker(new URL('./sculpt-worker.ts', import.meta.url), { type: 'module' })
      workers.push(worker)
      enqueue(worker)
    }
    return { drawNext, dispose }
  } catch (error) {
    dispose()
    throw error
  }
}
