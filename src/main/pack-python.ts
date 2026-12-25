import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { lineReader } from './line-reader'

const pkexecPath = '/usr/bin/pkexec'

/**
 * Starts a Python worker of an optional pack, through pkexec when the GPU render node needs root. Stop such a child
 * by ending its stdin, never by a signal: signalling the pkexec wrapper orphans its root child.
 */
export function spawnPackPython(python: string, args: string[], elevated: boolean): ChildProcessWithoutNullStreams {
  return spawn(elevated ? pkexecPath : python, elevated ? ['--disable-internal-agent', python, ...args] : args,
    { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } })
}

/** pkexec exits 126 when authorization is declined and 127 when it cannot ask; the worker then runs on the CPU. */
export function authorizationUnavailable(elevated: boolean, ready: boolean, code: number | null): boolean {
  return elevated && !ready && (code === 126 || code === 127)
}

/**
 * Passes each JSON line of the worker's stdout to `onMessage`. A line over `maxLine` characters, malformed JSON or a
 * message `onMessage` rejects goes to `onInvalid`. Returns a reader of the stderr tail for error reports.
 */
export function readJsonLines(
  child: ChildProcessWithoutNullStreams,
  maxLine: number,
  onMessage: (message: unknown) => void,
  onInvalid: (tooLarge: boolean) => void
): () => string {
  let diagnostic = ''
  child.stderr.on('data', (chunk: Buffer) => { diagnostic = (diagnostic + chunk.toString('utf8')).slice(-8192) })
  const lines = lineReader((line) => {
    try {
      onMessage(JSON.parse(line))
    } catch {
      onInvalid(false)
    }
  }, maxLine, () => { onInvalid(true) })
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', lines.push)
  child.stdout.once('end', lines.end)
  return () => diagnostic
}
