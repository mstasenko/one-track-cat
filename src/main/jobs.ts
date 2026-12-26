import type { ChildProcessByStdio } from 'node:child_process'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { BrowserWindow } from 'electron'
import type { Readable } from 'node:stream'
import type { HardwareLabel, JobKind, JobPhase, JobProgress } from '../types'
import { estimateEtaSeconds, ffmpegOutTime, ffmpegProgress } from './progress'
import { ffmpegEnvironment } from './ffmpeg-environment'
import { lineReader } from './line-reader'
import { cancelLatches, throwIfLatchCancelled } from './cancel-latch'

/**
 * A job whose FFmpeg has not moved its output time for this long has stalled: FFmpeg 7.0.2 deadlocks in about one run
 * of 1,500, and a hung FFmpeg goes on printing progress with a frozen time. A healthy run's longest gaps come before its
 * first packet (seconds) and in the +faststart pass after its last one, which rewrites the whole file and prints
 * nothing meanwhile: about 20 s per GB on a hard disk, so this covers an hour of 4K60 (27 GB at 60 Mbit/s).
 */
const FFMPEG_STALL_LIMIT_MS = 10 * 60_000

interface ActiveJob {
  child: ChildProcessByStdio<null, Readable, Readable>
  cancelled: boolean
}

interface JobContext {
  id: string
  kind: JobKind
  duration: number
  startedAt: number
  phase: JobPhase
  hardwareLabel?: HardwareLabel
}

export interface JobRunOptions {
  phase?: JobPhase
  hardwareLabel?: HardwareLabel
  /** Continue an already-announced job without resetting its progress UI. */
  announce?: boolean
  /** Suppress terminal completed/failed events for intermediate sub-jobs. */
  suppressTerminal?: boolean
  /** Optional mapper translating local FFmpeg [0, 0.99] progress into global progress/ETA. */
  mapProgress?: (fraction: number) => { progress: number; etaSeconds?: number } | null
  /** Optional per-call stall timeout override (e.g. bounded size-based `+faststart` mux deadline). */
  stallLimitMs?: number
}

function isAlive(target: { isDestroyed?: () => boolean }): boolean {
  return !target.isDestroyed?.()
}

function broadcast(progress: JobProgress): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (isAlive(window) && isAlive(window.webContents)) window.webContents.send('job:progress', progress)
  }
}

function prefixedMessage(prefix: string, message: string): string {
  return prefix ? `${prefix}: ${message}` : message
}

function reportProgress(line: string, context: JobContext, messagePrefix: string, mapProgress?: JobRunOptions['mapProgress']): void {
  const raw = ffmpegProgress(line, context.duration)
  if (raw === null) return
  const mapped = mapProgress ? mapProgress(raw) : { progress: raw }
  if (!mapped) return
  const progress = mapped.progress
  const etaSeconds = mapped.etaSeconds ?? estimateEtaSeconds(progress, context.startedAt)
  broadcast({
    id: context.id,
    kind: context.kind,
    state: 'running',
    progress,
    message: prefixedMessage(messagePrefix, `${Math.round(progress * 100)}%`),
    phase: context.phase,
    ...(context.hardwareLabel === undefined ? {} : { hardwareLabel: context.hardwareLabel }),
    ...(etaSeconds === undefined ? {} : { etaSeconds })
  })
}

function failureDetail(code: number | null, stderr: string): string {
  return stderr.trim().split('\n').slice(-8).join('\n') || `Exited with code ${code}`
}

export class JobManager {
  private readonly active = new Map<string, ActiveJob>()
  private readonly pending = new Set<Promise<void>>()
  private closed = false
  private shutdownPromise: Promise<void> | undefined

  constructor(private readonly stallLimitMs = FFMPEG_STALL_LIMIT_MS) {}

  registerCancelLatch(id: string, onCancel?: () => void): void {
    cancelLatches.register(id, onCancel)
  }

  clearCancelLatch(id: string): void {
    cancelLatches.clear(id)
  }

  isCancelled(id: string): boolean {
    return cancelLatches.isCancelled(id)
  }

  private requestCancellation(job: ActiveJob): void {
    if (job.cancelled) return
    job.cancelled = true
    job.child.kill('SIGINT')
  }

  private scheduleEscalation(id: string, job: ActiveJob): void {
    const timer = setTimeout(() => {
      if (this.active.get(id) === job) job.child.kill('SIGKILL')
    }, 3_000)
    timer.unref()
  }

  cancel(id: string): boolean {
    const latched = cancelLatches.trigger(id)
    const job = this.active.get(id)
    if (!job) return latched
    this.requestCancellation(job)
    if (!this.closed) this.scheduleEscalation(id, job)
    return true
  }

  hasActiveJobs(): boolean {
    return this.active.size > 0 || this.pending.size > 0
  }

  shutdown(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise
    this.closed = true
    for (const [id, job] of this.active) {
      this.requestCancellation(job)
      this.scheduleEscalation(id, job)
    }
    this.shutdownPromise = Promise.allSettled([...this.pending]).then(() => undefined)
    return this.shutdownPromise
  }

  /** `args` must make FFmpeg report progress on stdout (`-progress pipe:1`): the stall limit is judged by it. */
  async run(
    executable: string,
    args: string[],
    kind: JobKind,
    duration: number,
    forcedId?: string,
    messagePrefix = '',
    options: JobRunOptions = {}
  ): Promise<void> {
    if (this.closed) throw new Error('Job manager is shutting down')
    const id = forcedId ?? randomUUID()
    throwIfLatchCancelled(id)
    if (options.announce !== false) {
      broadcast({
        id, kind, state: 'queued', progress: 0, message: prefixedMessage(messagePrefix, 'Queued'), phase: 'queued',
        ...(options.hardwareLabel === undefined ? {} : { hardwareLabel: options.hardwareLabel })
      })
    }

    const pending = new Promise<void>((resolve, reject) => {
      const child = spawn(executable, args, { stdio: ['ignore', 'pipe', 'pipe'], env: ffmpegEnvironment(executable) })
      const job: ActiveJob = { child, cancelled: false }
      this.active.set(id, job)
      let stderr = ''
      const context = {
        id, kind, duration, startedAt: Date.now(),
        phase: options.phase ?? (kind === 'export' ? 'encoding' : 'preparing'),
        hardwareLabel: options.hardwareLabel
      }
      let failedToStart = false
      let stalled = false
      let outTime: number | null = null
      // Its own PID only. The close handler then fails the job and its owner cleans up, as after any failed run.
      const limitMs = options.stallLimitMs !== undefined && this.stallLimitMs >= FFMPEG_STALL_LIMIT_MS
        ? options.stallLimitMs
        : this.stallLimitMs
      const watchdog = setTimeout(() => { stalled = true; child.kill('SIGKILL') }, limitMs)

      if (options.announce !== false) {
        broadcast({
          id, kind, state: 'running', progress: 0, message: prefixedMessage(messagePrefix, 'Starting'), phase: 'starting',
          ...(options.hardwareLabel === undefined ? {} : { hardwareLabel: options.hardwareLabel })
        })
      }

      // FFmpeg progress lines are short; a longer unfinished line is not progress.
      const progressLines = lineReader((line) => {
        const time = ffmpegOutTime(line)
        if (time !== null && time !== outTime) {
          outTime = time
          watchdog.refresh()
        }
        reportProgress(line, context, messagePrefix, options.mapProgress)
      }, 1000)
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', progressLines.push)

      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk: string) => {
        stderr = `${stderr}${chunk}`.slice(-64_000)
      })

      child.on('error', (error) => {
        failedToStart = true
        clearTimeout(watchdog)
        this.active.delete(id)
        if (!options.suppressTerminal) {
          broadcast({
            id,
            kind,
            state: 'failed',
            progress: 0,
            message: 'Could not start media processor'
          })
        }
        reject(error)
      })

      child.on('close', (code) => {
        if (failedToStart) return
        clearTimeout(watchdog)
        this.active.delete(id)
        if (job.cancelled) {
          const error = new Error('Job cancelled')
          broadcast({ id, kind, state: 'cancelled', progress: 0, message: 'Cancelled' })
          reject(error)
          return
        }
        if (code !== 0) {
          const detail = stalled ? 'Media processing made no progress for too long and was stopped. Try again.' : failureDetail(code, stderr)
          if (!options.suppressTerminal) {
            broadcast({
              id,
              kind,
              state: 'failed',
              progress: 0,
              message: 'Media processing failed'
            })
          }
          reject(new Error(detail))
          return
        }
        if (!options.suppressTerminal) {
          broadcast({
            id, kind, state: 'completed', progress: 1, message: prefixedMessage(messagePrefix, 'Complete'), phase: 'complete',
            ...(options.hardwareLabel === undefined ? {} : { hardwareLabel: options.hardwareLabel })
          })
        }
        resolve()
      })
    })
    this.pending.add(pending)
    void pending.then(
      () => this.pending.delete(pending),
      () => this.pending.delete(pending)
    )
    return pending
  }
}

export const jobs = new JobManager()

export function hasActiveJobs(): boolean {
  return jobs.hasActiveJobs()
}
