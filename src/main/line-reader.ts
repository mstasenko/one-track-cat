export interface LineReader {
  push: (chunk: string) => void
  /** Delivers an unterminated last line, as a child's output may end without a newline. */
  end: () => void
}

/**
 * Splits a child's text output into lines. A line longer than `limit` characters is dropped, not cut, so a status
 * pattern cannot match the tail of unrelated output, and output without newlines cannot grow memory; `onOverflow`
 * runs once for each dropped line.
 */
export function lineReader(onLine: (line: string) => void, limit: number, onOverflow?: () => void): LineReader {
  let pending = ''
  // True while the rest of a dropped line is still arriving.
  let dropping = false
  const deliver = (line: string): void => {
    if (line.length <= limit) onLine(line)
    else onOverflow?.()
  }
  return {
    push(chunk) {
      // Split only the new chunk: an AI worker's JSON line can be tens of megabytes, and splitting the whole pending line
      // again for every chunk is quadratic. Appending to a long string does not copy it in V8.
      const lines = chunk.split('\n')
      const rest = lines.pop() ?? ''
      for (const piece of lines) {
        const line = (pending + piece).replace(/\r$/, '')
        pending = ''
        if (dropping) dropping = false
        else deliver(line)
      }
      if (dropping) return
      pending += rest
      if (pending.length <= limit) return
      onOverflow?.()
      dropping = true
      pending = ''
    },
    end() {
      const line = pending.replace(/\r$/, '')
      pending = ''
      if (!dropping && line) deliver(line)
      dropping = false
    }
  }
}
