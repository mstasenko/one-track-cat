import { open, rm } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import type { Readable } from 'node:stream'

export const detectionCacheMaximumBytes = 64 * 1024 * 1024

const maximumLineBytes = 64 * 1024
const writeBatchBytes = 64 * 1024

function recordFrameRange(line: string, ranges: [number, number][]): boolean {
  const fields = line.trim().split(/\s+/)
  const frame = Number(fields[1])
  const count = Number(fields[2])
  if (!Number.isSafeInteger(frame) || frame < 0 || frame >= Number.MAX_SAFE_INTEGER
    || !Number.isInteger(count) || count < 0 || count > 256 || fields.length !== 3 + count * 5) return false
  const previous = ranges.at(-1)
  if (previous && frame < previous[1]) return false
  if (frame === previous?.[1]) previous[1] = frame + 1
  else {
    // Keep this optional optimization bounded even for an unusually fragmented cache.
    if (ranges.length >= 1024) return false
    ranges.push([frame, frame + 1])
  }
  return true
}

async function writeBuffer(handle: FileHandle, value: Buffer): Promise<void> {
  let offset = 0
  while (offset < value.length) {
    const result = await handle.write(value, offset)
    if (result.bytesWritten <= 0) throw new Error('Detection cache write made no progress')
    offset += result.bytesWritten
  }
}

function drain(stream: Readable): Promise<void> {
  return new Promise((resolve) => {
    if (stream.readableEnded || stream.destroyed || stream.closed || !stream.readable) {
      resolve()
      return
    }
    const finish = (): void => {
      stream.removeListener('end', finish)
      stream.removeListener('close', finish)
      stream.removeListener('error', finish)
      resolve()
    }
    stream.once('end', finish)
    stream.once('close', finish)
    stream.once('error', finish)
    stream.resume()
  })
}

export async function captureCacheStream(
  stream: Readable,
  outputPath: string,
  onComplete: (usable: boolean, ranges: [number, number][]) => void
): Promise<void> {
  let handle: FileHandle | undefined
  const state = { usable: true, bytes: 0, coverageUsable: true, pendingBytes: 0 }
  let carry = ''
  let discardLongLine = false
  const frameRanges: [number, number][] = []
  const pendingChunks: Buffer[] = []
  const flush = async (): Promise<void> => {
    if (!state.usable || !handle || state.pendingBytes === 0) return
    const batch = pendingChunks.length === 1 ? (pendingChunks[0] ?? Buffer.alloc(0)) : Buffer.concat(pendingChunks, state.pendingBytes)
    pendingChunks.length = 0
    state.pendingBytes = 0
    await writeBuffer(handle, batch)
  }
  const enqueueLine = async (line: string): Promise<void> => {
    const row = Buffer.from(`${line}\n`)
    if (row.length > maximumLineBytes || state.bytes + row.length > detectionCacheMaximumBytes) {
      state.usable = false
      return
    }
    state.bytes += row.length
    pendingChunks.push(row)
    state.pendingBytes += row.length
    state.coverageUsable = state.coverageUsable && recordFrameRange(line, frameRanges)
    if (state.pendingBytes >= writeBatchBytes) await flush()
  }
  try {
    // Stop a flowing stderr source while opening the per-attempt output file. The iterator
    // below is deliberately non-destroying so an optional cache write cannot SIGPIPE the worker.
    stream.pause()
    handle = await open(outputPath, 'w', 0o600)
    const iterator = stream.iterator({ destroyOnReturn: false })
    for await (const chunk of iterator) {
      const text = carry + String(chunk)
      let start = 0
      let end = text.indexOf('\n', start)
      while (end >= 0) {
        if (!discardLongLine) {
          let line = text.slice(start, end)
          if (line.endsWith('\r')) line = line.slice(0, -1)
          if (line.startsWith('RCFACE1 ')) await enqueueLine(line)
        }
        start = end + 1
        discardLongLine = false
        end = text.indexOf('\n', start)
      }
      carry = text.slice(start)
      if (carry.length > maximumLineBytes) {
        carry = ''
        discardLongLine = true
        state.usable = false
      }
    }
    if (carry && !discardLongLine && carry.startsWith('RCFACE1 ')) await enqueueLine(carry)
    await flush()
  } catch {
    state.usable = false
    await drain(stream)
  } finally {
    await handle?.close().catch(() => undefined)
    if (!state.usable) await rm(outputPath, { force: true }).catch(() => undefined)
    onComplete(state.usable, state.coverageUsable ? frameRanges : [])
  }
}
