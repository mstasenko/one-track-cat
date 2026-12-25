import { EventEmitter, once } from 'node:events'
import { PassThrough } from 'node:stream'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import { authorizationUnavailable, readJsonLines } from './pack-python'

describe('pack Python workers', () => {
  it.each([
    [true, false, 126, true], [true, false, 127, true], [true, true, 126, false], [false, false, 126, false], [true, false, 1, false]
  ])('elevated %s, ready %s, exit %s: CPU fallback %s', (elevated, ready, code, fallback) => {
    expect(authorizationUnavailable(elevated, ready, code)).toBe(fallback)
  })

  it('reads JSON lines, reports oversized, malformed and rejected lines, and keeps a stderr tail', async () => {
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() })
    const messages: unknown[] = []
    const invalid = vi.fn()
    const diagnostic = readJsonLines(child as unknown as ChildProcessWithoutNullStreams, 20, (message) => {
      if (message === 'reject') throw new Error('unexpected shape')
      messages.push(message)
    }, invalid)
    child.stdout.write('{"ready":true}\n{"a":\nnot json\n"reject"\n')
    child.stdout.write(`${'x'.repeat(30)}\n{"last":1}`)
    child.stdout.end()
    child.stderr.write(`${'e'.repeat(9000)}boom`)
    await once(child.stdout, 'end')
    expect(messages).toEqual([{ ready: true }, { last: 1 }])
    expect(invalid.mock.calls).toEqual([[false], [false], [false], [true]])
    expect(diagnostic()).toHaveLength(8192)
    expect(diagnostic().endsWith('boom')).toBe(true)
  })
})
