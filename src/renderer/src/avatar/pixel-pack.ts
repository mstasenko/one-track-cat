export class ExportFallbackError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ExportFallbackError'
  }
}

export interface PixelPackRing {
  readonly capacity: number
  submit: () => void
  tryReadReady: () => Uint8Array | null
  waitNext: (signal?: AbortSignal) => Promise<Uint8Array>
  pendingCount: () => number
  dispose: () => void
}

interface PackSlot {
  buffer: WebGLBuffer
  sync: WebGLSync | null
}

function hasPixelPackApis(gl: WebGL2RenderingContext): boolean {
  const rec = gl as unknown as Record<string, unknown>
  return (
    typeof gl.createBuffer === 'function' &&
    typeof gl.bindBuffer === 'function' &&
    typeof gl.bufferData === 'function' &&
    typeof gl.deleteBuffer === 'function' &&
    typeof gl.readPixels === 'function' &&
    typeof gl.fenceSync === 'function' &&
    typeof gl.clientWaitSync === 'function' &&
    typeof gl.deleteSync === 'function' &&
    typeof gl.getBufferSubData === 'function' &&
    typeof gl.flush === 'function' &&
    rec.PIXEL_PACK_BUFFER !== undefined &&
    rec.STREAM_READ !== undefined &&
    rec.SYNC_GPU_COMMANDS_COMPLETE !== undefined
  )
}

export function createPixelPackRing(
  gl: WebGL2RenderingContext,
  width: number,
  height: number,
  options: { slots?: number; maxWaitMs?: number } = {}
): PixelPackRing | null {
  if (!hasPixelPackApis(gl) || width <= 0 || height <= 0) return null
  const slotCount = Math.max(2, options.slots ?? 2)
  const maxWaitMs = options.maxWaitMs ?? 5000
  const byteLength = width * height * 4
  const slots: PackSlot[] = []
  const outputs: Uint8Array[] = Array.from({ length: slotCount + 1 }, () => new Uint8Array(byteLength))
  let outCursor = 0
  let disposed = false
  const free: PackSlot[] = []
  const pending: PackSlot[] = []

  const dispose = (): void => {
    if (disposed) return
    disposed = true
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
    for (const slot of slots) {
      if (slot.sync) {
        gl.deleteSync(slot.sync)
        slot.sync = null
      }
      gl.deleteBuffer(slot.buffer)
    }
    slots.length = 0
    free.length = 0
    pending.length = 0
  }

  try {
    for (let i = 0; i < slotCount; i += 1) {
      const buffer = gl.createBuffer() as WebGLBuffer | null
      if (!buffer) {
        dispose()
        return null
      }
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer)
      gl.bufferData(gl.PIXEL_PACK_BUFFER, byteLength, gl.STREAM_READ)
      const slot: PackSlot = { buffer, sync: null }
      slots.push(slot)
      free.push(slot)
    }
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
  } catch {
    dispose()
    return null
  }

  const readSlot = (slot: PackSlot): Uint8Array => {
    const out = outputs[outCursor] ?? new Uint8Array(byteLength)
    outCursor = (outCursor + 1) % outputs.length
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, slot.buffer)
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, out)
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
    if (slot.sync) {
      gl.deleteSync(slot.sync)
      slot.sync = null
    }
    free.push(slot)
    return out
  }

  const tryReadReady = (): Uint8Array | null => {
    const head = pending[0]
    if (!head?.sync) return null
    const status = gl.clientWaitSync(head.sync, 0, 0)
    if (status === gl.ALREADY_SIGNALED || status === gl.CONDITION_SATISFIED) {
      pending.shift()
      return readSlot(head)
    }
    if (status === gl.TIMEOUT_EXPIRED) return null
    throw new ExportFallbackError('WebGL2 pixel pack fence wait failed')
  }

  const submit = (): void => {
    if (disposed || gl.isContextLost()) throw new Error('WebGL2 context was lost during avatar render')
    const slot = free.shift()
    if (!slot) throw new ExportFallbackError('WebGL2 pixel pack ring is full')
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, slot.buffer)
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, 0)
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
    gl.flush()
    if (!sync) {
      free.push(slot)
      throw new ExportFallbackError('WebGL2 fenceSync returned null')
    }
    slot.sync = sync
    pending.push(slot)
  }

  const waitNext = async (signal?: AbortSignal): Promise<Uint8Array> => {
    const started = Date.now()
    while (pending.length > 0) {
      if (signal?.aborted) throw new Error('Avatar rendering cancelled')
      if (disposed || gl.isContextLost()) throw new Error('WebGL2 context was lost during avatar render')
      const ready = tryReadReady()
      if (ready) return ready
      if (Date.now() - started > maxWaitMs) {
        throw new ExportFallbackError('WebGL2 pixel pack readback timed out')
      }
      await new Promise<void>((resolve) => { setTimeout(resolve, 0) })
    }
    throw new ExportFallbackError('No pending WebGL2 pixel pack frame')
  }

  return {
    capacity: slotCount,
    submit,
    tryReadReady,
    waitNext,
    pendingCount: () => pending.length,
    dispose
  }
}
