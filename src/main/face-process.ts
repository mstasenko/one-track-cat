import { PassThrough, type Readable } from 'node:stream'
import { BrowserWindow } from 'electron'
import type { HardwareLabel, JobPhase, JobProgress } from '../types'
import { estimateEtaSeconds, ffmpegProgress } from './progress'
import { ffmpegEnvironment } from './ffmpeg-environment'
import { lineReader, type LineReader } from './line-reader'
import { cleanupFaceInputBuffer, spawnFaceProcess, type FaceProcess } from './face-process-stream'
import { throwIfLatchCancelled } from './cancel-latch'
import type { UpscaleProgressTracker } from './upscale-progress'
import {
  appendStderrDetail, cachedFaceMessage, elevatedPreparationMessage, faceAnalysisMessage,
  faceDetectionMessage, phaseForLabel, preparationMarker, upscaleDeviceMarker, upscaleProgressMarker,
  upscaleStartupMarker, videoPreparationMessage, workerCacheMarker, workerDeviceMarker,
  workerHardwareLabel, workerInferenceMarker, workerStartupMarker, workerStatusLineLimit
} from './face-process-status'

export interface FaceCommand {
  executable: string
  args: string[]
  elevated?: boolean
  /** Keep native/GPU contexts on cooperative EOF instead of signalling them. */
  gpuWorker?: boolean
  /** Parse worker startup/device/progress markers from stderr even as child 0. */
  workerStatus?: boolean
  /** Written to child 0's stdin before EOF; ignored for later children, which read their predecessor. */
  input?: string
}

export class FaceAuthorizationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FaceAuthorizationError'
  }
}

export interface FacePipelineOptions {
  label?: string
  message?: string
  authorizationMessage?: string
  hardwareLabel?: HardwareLabel
  encodingHardwareLabel?: HardwareLabel
  phase?: JobPhase
  onWorkerStderr?: (stream: Readable) => Promise<void>
  /** Notify a buffered native worker without signalling its elevated process. */
  onCancel?: () => Promise<void>
  preparationStart?: number
  preparationEnd?: number
  /** Optional cost-weighted tracker for selective/span upscaling progress & ETA. */
  progressTracker?: UpscaleProgressTracker
  /** Starting global frame index for local span progress mapping. */
  progressStartFrame?: number
  /** Total frames covered by this pipeline invocation (defaults to duration * fps). */
  progressFrameCount?: number
  /** Ignore unscaled local worker progress lines (used when global remux time drives progress). */
  ignoreWorkerProgress?: boolean
  /** Suppress interim "Finalizing audio…" broadcast on intermediate video spans. */
  suppressFinalizing?: boolean
  /** Suppress terminal failure broadcast when an outer export owner reports the final outcome. */
  suppressTerminal?: boolean
}

export type FacePipelineCommands =
  | [FaceCommand, FaceCommand]
  | [FaceCommand, FaceCommand, FaceCommand]
  | [FaceCommand, FaceCommand, FaceCommand, FaceCommand]

const active = new Map<string, () => void>()
const pending = new Map<string, Promise<void>>()
let shutdownRequested = false

function isAlive(target: { isDestroyed?: () => boolean }): boolean {
  return !target.isDestroyed?.()
}

function report(progress: JobProgress): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (isAlive(window) && isAlive(window.webContents)) window.webContents.send('job:progress', progress)
  }
}

export function cancelFaceExport(id: string): boolean {
  const cancel = active.get(id)
  if (!cancel) return false
  cancel()
  return true
}

export function hasActiveFaceExports(): boolean {
  return active.size > 0 || pending.size > 0
}

/** Cancels every face pipeline and waits for cooperative GPU/CPU teardown. */
export async function shutdownFaceExports(): Promise<void> {
  shutdownRequested = true
  for (const cancel of active.values()) cancel()
  await Promise.allSettled(pending.values())
}

/** Use the existing job ownership/cancel/shutdown path for first-use downloads. */
export async function runFacePreparation(id: string, action: (signal: AbortSignal,
  progress: (message: string, fraction: number, etaSeconds?: number) => void) => Promise<void>): Promise<void> {
  if (shutdownRequested || active.has(id)) throw new Error('Job cancelled')
  throwIfLatchCancelled(id)
  const controller = new AbortController()
  active.set(id, () => controller.abort())
  const task = Promise.resolve().then(() => action(controller.signal, (message, progress, etaSeconds) => {
    report({ id, kind: 'export', state: 'running', progress, message, phase: 'preparing',
      ...(etaSeconds === undefined ? {} : { etaSeconds }) })
  }))
  pending.set(id, task)
  try { await task; controller.signal.throwIfAborted() }
  catch (error) {
    report({ id, kind: 'export', state: controller.signal.aborted ? 'cancelled' : 'failed', progress: 0,
      message: controller.signal.aborted ? 'Job cancelled' : error instanceof Error ? error.message : String(error) })
    if (controller.signal.aborted) throw new Error('Job cancelled', { cause: error })
    throw error
  } finally { active.delete(id); pending.delete(id) }
}

function requiredChild(children: FaceProcess[], index: number): FaceProcess {
  const child = children[index]
  if (!child) throw new Error('Face processing pipeline child is missing')
  return child
}

/** Pipes exert backpressure: even a long 4K export keeps only a few frames in flight. */
export async function runFacePipeline(
  commands: FacePipelineCommands,
  id: string,
  duration: number,
  options: FacePipelineOptions = {}
): Promise<void> {
  if (shutdownRequested) throw new Error('Job cancelled')
  throwIfLatchCancelled(id)
  const label = options.label ?? 'Masking faces'
  const prefix = options.message ? `${options.message} ` : ''
  const upscaling = options.phase === 'upscaling'
  const directDecoderInput = process.platform === 'linux'
  const encodingContext = !upscaling && (options.phase === 'encoding' || options.encodingHardwareLabel !== undefined)
  const directWriterInput = process.platform === 'linux' && (upscaling || encodingContext)
  const encodingProcessingLabel = encodingContext
    ? options.encodingHardwareLabel ? `Encoding video using ${options.encodingHardwareLabel}`
      : label === 'Masking faces' ? 'Encoding video' : label
    : undefined
  const hasElevated = commands.some((command) => command.elevated === true)
  const initialMessage = options.message ?? (hasElevated
    ? elevatedPreparationMessage
    : encodingProcessingLabel ?? (label === 'Masking faces' ? faceDetectionMessage : `${label}…`))
  const defaultPhase = options.phase ?? (encodingContext ? 'encoding' : phaseForLabel(label))
  const processingPhase = upscaling ? 'upscaling' : encodingContext ? 'encoding' : 'masking'
  const initialPhase = hasElevated ? 'preparing' : defaultPhase
  const pipeline = new Promise<void>((resolve, reject) => {
    const children: (FaceProcess | undefined)[] = []
    let failure: Error | undefined
    let workerError: Error | undefined
    let remaining = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    let stopping = false
    let settled = false
    let cancelled = false
    let stderrCapture: Promise<void> | undefined
    let cancelNotification: Promise<void> | undefined
    let finishStarted = false
    const wrapperEntered: boolean[] = []
    // Status lines per pipeline stage; a line over the limit is not a status line.
    const statusLines: LineReader[] = []
    let reportedVideoPreparation = false
    const tracker = options.progressTracker
    const progressStartFrame = options.progressStartFrame ?? 0
    const progressFrameCount = options.progressFrameCount
    const mapFraction = (fraction: number): { progress: number; etaSeconds?: number } => {
      if (!tracker || !progressFrameCount) return { progress: fraction }
      return tracker.update(progressStartFrame + fraction * progressFrameCount)
    }
    let lastAnalysisStatus: 'cached' | 'detected' | undefined
    let inferenceHardwareLabel = options.hardwareLabel
    let latestProgress = 0
    let maskingStarted = false
    let lastPreparationPts: number | undefined
    let lastPreparationProgress = 0
    let reportedPreparationProgress = false
    let hardwareLabel = options.hardwareLabel
    let encodingHardwareLabel = options.encodingHardwareLabel
    let upscaleInputBuffer: PassThrough | undefined
    let upscaleLabel = 'Upscaling video'
    let phase = initialPhase
    let phaseStartedAt = Date.now()
    let phaseStartProgress = 0
    const preparationStart = Number.isFinite(options.preparationStart) ? options.preparationStart : undefined
    const preparationEnd = Number.isFinite(options.preparationEnd) ? options.preparationEnd : undefined
    const preparationSpan = preparationStart !== undefined && preparationEnd !== undefined
      ? preparationEnd - preparationStart
      : 0
    const preparationEnabled = preparationSpan > 0
    const emit = (progress: JobProgress): void => {
      // An explicit undefined label clears a stale inference label when a later
      // frame is served by the cache. Omitting the property preserves it across
      // ordinary progress updates.
      if (Object.prototype.hasOwnProperty.call(progress, 'hardwareLabel')) hardwareLabel = progress.hardwareLabel
      const nextPhase = progress.phase ?? phase
      if (nextPhase !== phase) {
        phase = nextPhase
        phaseStartedAt = Date.now()
        phaseStartProgress = progress.progress
      }
      const phaseProgress = phaseStartProgress >= 1
        ? 0
        : Math.max(0, Math.min(1, (progress.progress - phaseStartProgress) / (1 - phaseStartProgress)))
      const etaSeconds = progress.state === 'running'
        ? (progress.etaSeconds ?? estimateEtaSeconds(phaseProgress, phaseStartedAt))
        : undefined
      const emitted: JobProgress = { ...progress, phase }
      if (hardwareLabel === undefined) delete emitted.hardwareLabel
      else emitted.hardwareLabel = hardwareLabel
      if (Object.prototype.hasOwnProperty.call(progress, 'encodingHardwareLabel')) encodingHardwareLabel = progress.encodingHardwareLabel
      if (encodingHardwareLabel === undefined) delete emitted.encodingHardwareLabel
      else emitted.encodingHardwareLabel = encodingHardwareLabel
      if (etaSeconds === undefined) delete emitted.etaSeconds
      else emitted.etaSeconds = etaSeconds
      report(emitted)
    }
    emit({
      id, kind: 'export', state: 'running', progress: 0,
      message: initialMessage, phase: initialPhase,
      ...(encodingHardwareLabel === undefined ? {} : { encodingHardwareLabel })
    })
    const reportPreparationLine = (line: string): void => {
      if (!preparationEnabled || maskingStarted || settled || cancelled || !line.includes(preparationMarker)) return
      const match = /\bpts_time:\s*([^\s]+)/.exec(line)
      if (!match) return
      const pts = Number(match[1])
      if (!Number.isFinite(pts) || (lastPreparationPts !== undefined && pts - lastPreparationPts < 1)) return
      lastPreparationPts = pts
      if (preparationStart === undefined) return
      const rawProgress = (pts - preparationStart) / preparationSpan
      const progress = Math.max(0, Math.min(1, rawProgress))
      if (reportedPreparationProgress && progress <= lastPreparationProgress) return
      lastPreparationProgress = progress
      reportedPreparationProgress = true
      reportedVideoPreparation = true
      emit({
        id, kind: 'export', state: 'running', progress,
        message: `Preparing video frames: ${Math.round(progress * 100)}%`, phase: 'preparing'
      })
    }
    const preparationLines = lineReader(reportPreparationLine, workerStatusLineLimit)
    const reportWorkerLine = (line: string): void => {
      // An encoder may fail first on EOF after an upstream AI failure: keep the worker's explicit cause instead of that
      // symptom. A worker error after another child failed, or a closed output pipe, is itself the symptom.
      if (!failure && /^otc-(?:upscale|face-blur): error=(?!output pipe closed$)/.test(line)) workerError ??= new Error(line)
      const upscaleProgress = upscaling && !options.ignoreWorkerProgress ? upscaleProgressMarker.exec(line) : null
      if (upscaleProgress) {
        const mapped = mapFraction(Math.min(1, Number(upscaleProgress[1])))
        // Model work can advance before the first encoded frame. Never move
        // backwards when the downstream encoder subsequently catches up.
        latestProgress = Math.max(latestProgress, Math.min(0.99, mapped.progress))
        emit({ id, kind: 'export', state: 'running', progress: latestProgress, phase: 'upscaling',
          message: `${prefix}${upscaleLabel}: ${Math.round(latestProgress * 100)}%`,
          ...(mapped.etaSeconds === undefined ? {} : { etaSeconds: mapped.etaSeconds }) })
      } else if (upscaling && upscaleDeviceMarker.test(line)) {
        if (line.includes(' failed ')) return
        const hardware = workerHardwareLabel(line)
        upscaleLabel = hardware ? `Upscaling video using ${hardware}` : 'Upscaling video'
        emit({ id, kind: 'export', state: 'running', progress: latestProgress,
          message: `${prefix}${upscaleLabel}: ${Math.round(latestProgress * 100)}%`,
          phase: 'upscaling', hardwareLabel: hardware })
      } else if (line === workerStartupMarker || line === upscaleStartupMarker) {
        wrapperEntered[currentStatusChild] = true
        if (hasElevated && !reportedVideoPreparation && !maskingStarted) {
          reportedVideoPreparation = true
          // Do not include time spent waiting for the authorization agent in
          // the preparation-stage estimate.
          phaseStartedAt = Date.now()
          phaseStartProgress = latestProgress
          emit({ id, kind: 'export', state: 'running', progress: latestProgress, message: videoPreparationMessage, phase: 'preparing' })
        }
      } else if (!upscaling && line.startsWith(workerCacheMarker) && (!commands[1].elevated || reportedVideoPreparation) && lastAnalysisStatus !== 'cached') {
        lastAnalysisStatus = 'cached'
        emit({
          id, kind: 'export', state: 'running', progress: latestProgress,
          message: encodingProcessingLabel ?? cachedFaceMessage, phase: processingPhase, hardwareLabel: undefined
        })
      } else if (!upscaling && (line.startsWith(workerDeviceMarker) || line.startsWith(workerInferenceMarker)) && (!commands[1].elevated || reportedVideoPreparation) && lastAnalysisStatus !== 'detected') {
        const detectedHardware = workerHardwareLabel(line)
        if (detectedHardware) inferenceHardwareLabel = detectedHardware
        hardwareLabel = inferenceHardwareLabel
        lastAnalysisStatus = 'detected'
        emit({
          id, kind: 'export', state: 'running', progress: latestProgress,
          message: encodingProcessingLabel ?? faceAnalysisMessage(inferenceHardwareLabel), phase: processingPhase, hardwareLabel
        })
      }
    }
    let currentStatusChild = 0
    const observeWorkerStderr = (chunk: string, currentDetail: string, index: number): string => {
      currentStatusChild = index
      const nextDetail = appendStderrDetail(currentDetail, chunk)
      const parseStatus = Boolean(commands[index]?.workerStatus) || (index > 0 && index < commands.length - 1)
      if (!parseStatus || settled || cancelled) return nextDetail
      statusLines[index] ??= lineReader(reportWorkerLine, workerStatusLineLimit)
      statusLines[index].push(chunk)
      return nextDetail
    }
    const finish = (): void => {
      if (remaining > 0 || settled || finishStarted) return
      finishStarted = true
      upscaleInputBuffer = cleanupFaceInputBuffer(upscaleInputBuffer, children[0]?.stdout)
      void Promise.all([stderrCapture, cancelNotification]).then(() => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        active.delete(id)
        if (failure) {
          if (workerError && !cancelled && !(failure instanceof FaceAuthorizationError)) failure = workerError
          const authorizationMessage = !cancelled && failure instanceof FaceAuthorizationError ? options.authorizationMessage : undefined
          const authorizationPendingRetry = authorizationMessage !== undefined
          if (cancelled || authorizationPendingRetry || !options.suppressTerminal) {
            emit({
              id, kind: 'export', state: cancelled || authorizationPendingRetry ? cancelled ? 'cancelled' : 'running' : 'failed', progress: 0,
              message: cancelled ? failure.message : authorizationMessage ?? failure.message
            })
          }
          reject(failure)
        } else {
          if (!options.suppressFinalizing) {
            emit({ id, kind: 'export', state: 'running', progress: 0.99, message: `${prefix}Finalizing audio…`, phase: 'finalizing' })
          }
          resolve()
        }
      })
    }
    const stop = (): void => {
      if (stopping || settled) return
      stopping = true
      // Drop queued input before cooperative GPU EOF, even when the relay is full.
      upscaleInputBuffer = cleanupFaceInputBuffer(upscaleInputBuffer, children[0]?.stdout)
      for (let index = 0; index < children.length - 1; index += 1) {
        const source = children[index]
        const destination = children[index + 1]
        if (source && destination?.stdin) source.stdout.unpipe(destination.stdin)
      }
      // Elevated GPU processes must see EOF and drain their stdout so they can
      // release the device context normally. Only ordinary CPU children get
      // signal escalation; signalling a pkexec child can orphan its root
      // descendant and leave the render node occupied. Child 1 is the worker,
      // except behind an encoder that reads its graph on stdin: there it is the
      // ordinary remuxer, and stopping it lets the encoder unwind on its pipe.
      const cooperative = (index: number): boolean => (index === 1 && commands[0].input === undefined) ||
        commands[index]?.elevated === true || commands[index]?.gpuWorker === true
      for (const [index, child] of children.entries()) {
        if (child?.exitCode !== null) continue
        if (cooperative(index)) {
          child.stdin?.end()
          child.stdout.resume()
        } else {
          child.kill('SIGINT')
        }
      }
      timer ??= setTimeout(() => {
        for (const [index, child] of children.entries()) {
          if (child?.exitCode === null && !cooperative(index)) child.kill('SIGKILL')
        }
      }, 3000)
      timer.unref()
    }
    const fail = (error: Error): void => {
      if (settled) return
      if (error instanceof FaceAuthorizationError && !cancelled) failure = error
      else failure ??= error
      stop()
    }
    active.set(id, () => {
      if (settled) return
      cancelled = true
      cancelNotification ??= Promise.resolve().then(() => options.onCancel?.()).catch(() => undefined)
      failure = new Error('Job cancelled')
      stop()
    })
    for (const [index, command] of commands.entries()) {
      if (failure) break
      let child: FaceProcess
      try {
        const useDirect = (directDecoderInput && index === 1) ||
          (directWriterInput && index === commands.length - 1 && index > 1 && !hasElevated)
        const directInput = useDirect ? children[index - 1]?.stdout : undefined
        child = spawnFaceProcess(command.executable, command.args,
          ffmpegEnvironment(command.executable, directDecoderInput && index === 0), directInput)
      } catch (error) {
        const failure = error instanceof Error ? error : new Error(String(error))
        fail(authorizationError(command, failure) ?? failure)
        break
      }
      children[index] = child
      remaining += 1
      let detail = ''
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk: string) => {
        if (index === 0 && preparationEnabled) preparationLines.push(chunk)
        detail = observeWorkerStderr(chunk, detail, index)
      })
      if (index === 0) child.stderr.once('end', preparationLines.end)
      if (index === 1 && options.onWorkerStderr) {
        stderrCapture = Promise.resolve().then(() => options.onWorkerStderr?.(child.stderr)).then(() => undefined).catch(() => {
          child.stderr.on('error', () => undefined)
          child.stderr.resume()
        })
      }
      child.once('error', (error) => fail(authorizationError(command, error) ?? error))
      // A downstream error closes its input; the child exit remains the authoritative failure.
      child.stdin?.on('error', (error: NodeJS.ErrnoException) => {
        if (error.code !== 'EPIPE') fail(authorizationError(command, error) ?? error)
      })
      child.once('close', (code, signal) => {
        if (index === 0) preparationLines.end()
        if (code !== 0) {
          const diagnostic = appendStderrDetail(detail, '\n').trim()
          fail(authorizationError(command, code, Boolean(wrapperEntered[index])) ?? new Error(diagnostic ||
            `Video processing stopped unexpectedly (${signal ?? `exit ${code}`})`))
        }
        remaining -= 1
        finish()
      })
    }
    if (children.some((child) => child === undefined) || failure) {
      finish()
      return
    }
    const connectedChildren = children as FaceProcess[]
    requiredChild(connectedChildren, 0).stdin?.end(commands[0].input)
    for (let index = 0; index < connectedChildren.length - 1; index += 1) {
      const source = requiredChild(connectedChildren, index)
      const destination = requiredChild(connectedChildren, index + 1)
      if (upscaling && index === 0 && !directDecoderInput) {
        // One UHD RGB frame is ~24 MiB; keep decoder prefetch bounded.
        upscaleInputBuffer = new PassThrough({ highWaterMark: 32 * 1024 ** 2 })
        if (destination.stdin) source.stdout.pipe(upscaleInputBuffer).pipe(destination.stdin)
      } else if (destination.stdin) source.stdout.pipe(destination.stdin)
    }
    const progressStream = requiredChild(connectedChildren, connectedChildren.length - 1).stdout.setEncoding('utf8')
    progressStream.on('data', lineReader((line) => {
      const encodedProgress = ffmpegProgress(line, duration)
      if (encodedProgress === null) return
      const mapped = mapFraction(encodedProgress)
      const progress = upscaling ? Math.max(latestProgress, mapped.progress) : mapped.progress
      latestProgress = progress
      maskingStarted = true
      // Encoding-context callers provide the final encoder label. Detection
      // hardware remains diagnostic and must not replace that label.
      const processingLabel = (upscaling ? upscaleLabel : encodingProcessingLabel)
        ?? (lastAnalysisStatus === 'cached' ? cachedFaceMessage
          : lastAnalysisStatus === 'detected' ? faceAnalysisMessage(inferenceHardwareLabel) : label)
      emit({ id, kind: 'export', state: 'running', progress, message: `${prefix}${processingLabel}: ${Math.round(progress * 100)}%`, phase: defaultPhase,
        ...(mapped.etaSeconds === undefined ? {} : { etaSeconds: mapped.etaSeconds }) })
    }, 1000).push)
    finish()
  })
  pending.set(id, pipeline)
  return pipeline.finally(() => pending.delete(id))
}

function authorizationError(command: FaceCommand, status: number | string | Error | null, entered = false): FaceAuthorizationError | undefined {
  if (!command.elevated || entered) return undefined
  if (status === 126 || status === 127 || (status instanceof Error && (status as NodeJS.ErrnoException).code === 'ENOENT')) {
    return new FaceAuthorizationError('GPU worker authorization was denied, cancelled, or unavailable')
  }
  return undefined
}
