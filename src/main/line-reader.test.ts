import { describe, expect, it, vi } from 'vitest'
import { lineReader } from './line-reader'

describe('line reader', () => {
  it('joins lines across chunks, accepts CRLF and delivers the unterminated end', () => {
    const lines: string[] = []
    const reader = lineReader((line) => lines.push(line), 100)
    for (const chunk of ['progress=con', 'tinue\r\nout_time', '_us=5\n\nlast']) reader.push(chunk)
    expect(lines).toEqual(['progress=continue', 'out_time_us=5', ''])
    reader.end()
    reader.end()
    expect(lines.at(-1)).toBe('last')
    expect(lines).toHaveLength(4)
  })

  it('drops a 10 MB line without a newline, and any over-long line, reporting each once', () => {
    const lines: string[] = []
    const overflow = vi.fn()
    const reader = lineReader((line) => lines.push(line), 1000, overflow)
    for (let index = 0; index < 10; index += 1) reader.push('x'.repeat(1024 ** 2))
    reader.push('progress=0.5\nnext=1\n')
    expect(overflow).toHaveBeenCalledTimes(1)
    reader.push(`${'y'.repeat(1001)}\nkept\r\n${'z'.repeat(2000)}`)
    reader.end()
    expect(overflow).toHaveBeenCalledTimes(3)
    reader.push('last\r')
    reader.end()
    expect(lines).toEqual(['next=1', 'kept', 'last'])
  })
  it('reads a 32 MiB line in 16 KiB chunks in linear time', () => {
    // An AI worker's JSON response can be this large. Re-splitting the unterminated text on every chunk took minutes.
    const lines: string[] = []
    const reader = lineReader((line) => lines.push(line), 64_000_000)
    const chunk = 'x'.repeat(16 * 1024)
    const started = performance.now()
    for (let index = 0; index < 2048; index += 1) reader.push(chunk)
    reader.push('\r\nnext')
    reader.end()
    expect(performance.now() - started).toBeLessThan(2000)
    expect(lines.map((line) => line.length)).toEqual([32 * 1024 ** 2, 4])
  })
})
