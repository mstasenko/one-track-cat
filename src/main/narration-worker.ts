import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { ffmpegPath } from './binaries'
import { restrictedIntelRenderNode } from './intel-device'
import { optionalPackDirectory } from './optional-pack'
import { authorizationUnavailable, readJsonLines, spawnPackPython } from './pack-python'

export function voicePackDirectory(): string {
  return optionalPackDirectory('voice')
}

export async function requireVoicePack(): Promise<string> {
  const directory = voicePackDirectory()
  try {
    await Promise.all(['runtime/bin/python', 'narration_worker.py', 'narration_separator.py', 'narration_voice.py', 'narration_vad.py', 'voxcpm2_tts_helper.py'].map((name) =>
      access(join(directory, name), name === 'runtime/bin/python' ? constants.X_OK : constants.R_OK)))
    return directory
  } catch {
    throw new Error('Re-voice requires the optional voice pack. Install voice-pack beside OneTrackCat (dist/voice-pack in development).')
  }
}

export interface NarrationWorkerProgress { stage: string; fraction: number }

/** One process holds authorization, but releases each model before the next stage. */
export class NarrationWorker {
  private child: ChildProcessWithoutNullStreams | undefined
  private pending: { resolve: (value: unknown) => void; reject: (error: Error) => void } | undefined
  private cancelled = false
  private hardware = 'CPU'
  private ready: Promise<void> = Promise.resolve()
  private finished: Promise<void> = Promise.resolve()

  constructor(private readonly onProgress: (value: NarrationWorkerProgress) => void) {}

  async start(pack: string, cpuFallback = false, models = pack): Promise<void> {
    const args = ['-B', join(pack, 'narration_worker.py'), '--pack', pack, '--models', models, '--ffmpeg', ffmpegPath(),
      '--uid', String(process.getuid?.() ?? 0), '--gid', String(process.getgid?.() ?? 0)]
    if (process.env.otc_CPU_ONLY === '1' || cpuFallback) args.push('--cpu')
    const elevated = cpuFallback ? undefined : await restrictedIntelRenderNode()
    this.checkCancellation()
    const python = join(pack, 'runtime', 'bin', 'python')
    const child = spawnPackPython(python, args, Boolean(elevated))
    this.child = child
    this.finished = new Promise((resolve) => { child.once('close', () => resolve()) })
    let ready = false
    this.ready = new Promise<void>((resolve, reject) => {
      const diagnostic = readJsonLines(child, 4_000_000, (message) => {
        const value = message as { ready?: boolean; hardware?: string; progress?: NarrationWorkerProgress; result?: unknown; error?: string }
        if (value.ready) { this.hardware = value.hardware === 'dGPU' ? 'dGPU' : 'CPU'; ready = true; resolve() }
        else if (value.progress) this.onProgress({ ...value.progress, stage: `${value.progress.stage} using ${this.hardware}` })
        // An exception without text (MemoryError()) arrives as an empty error and must still end the request.
        else if (typeof value.error === 'string') this.fail(new Error(value.error || 'Narration worker failed'))
        else if ('result' in value) { this.pending?.resolve(value.result); this.pending = undefined }
      }, (tooLarge) => {
        const error = new Error(tooLarge ? 'Narration response is too large' : 'Invalid narration worker response')
        reject(error); this.fail(error); child.stdin.end()
      })
      child.stdin.on('error', (error) => { reject(error); this.fail(error) })
      child.once('error', (error) => { reject(error); this.fail(error) })
      child.once('close', (code) => {
        const error = new Error(this.cancelled ? 'Narration cancelled' : `Narration worker exited (${code}): ${diagnostic()}`)
        reject(error)
        this.fail(error)
      })
    })
    try { await this.ready } catch (error) {
      await this.finished
      if (this.cancelled || !authorizationUnavailable(Boolean(elevated), ready, child.exitCode)) throw error
      this.onProgress({ stage: 'GPU authorization unavailable; continuing using CPU', fraction: 0 })
      await this.start(pack, true, models)
    }
  }

  async request(value: Record<string, unknown>): Promise<unknown> {
    await this.ready
    this.checkCancellation()
    if (this.pending) throw new Error('Narration worker is busy')
    const child = this.child
    if (child?.exitCode !== null) throw new Error('Narration worker is not running')
    return new Promise((resolve, reject) => {
      this.pending = { resolve, reject }
      child.stdin.write(`${JSON.stringify(value)}\n`, (error) => { if (error) this.fail(error) })
    })
  }

  private fail(error: Error): void { this.pending?.reject(error); this.pending = undefined }
  private checkCancellation(): void { if (this.cancelled) throw new Error('Narration cancelled') }

  close(cancelled = false): void {
    this.cancelled ||= cancelled
    // EOF is cooperative: the current finite inference finishes, then exits.
    // Never signal a pkexec wrapper and orphan its privileged compute child.
    this.child?.stdin.end()
    if (cancelled) this.fail(new Error('Narration cancelled; releasing the current model'))
  }

  async stopped(): Promise<void> { await this.finished }
}
