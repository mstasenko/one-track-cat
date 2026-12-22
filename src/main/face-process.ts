import { PassThrough, type Readable } from 'node:stream'
import { BrowserWindow } from 'electron'
import type { HardwareLabel, JobPhase, JobProgress } from '../types'
import { estimateEtaSeconds, ffmpegProgress } from './progress'
import { ffmpegEnvironment } from './ffmpeg-environment'
import { cleanupFaceInputBuffer, spawnFaceProcess, type FaceProcess } from './face-process-stream'

export interface FaceCommand {
  executable: string
  args: string[]
  elevated?: boolean
  /** Keep native/GPU contexts on cooperative EOF instead of signalling them. */
  gpuWorker?: boolean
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
}

export type FacePipelineCommands =
  | [FaceCommand, FaceCommand]
  | [FaceCommand, FaceCommand, FaceCommand]
  | [FaceCommand, FaceCommand, FaceCommand, FaceCommand]

const active = new Map<string, () => void>()
const pending = new Map<string, Promise<void>>()
let shutdownRequested = false
const workerStartupMarker = 'otc-face-blur: starting'
const workerDeviceMarker = 'otc-face-blur: device='
const workerCacheMarker = 'otc-face-blur: mode=cached'
const workerInferenceMarker = 'otc-face-blur: mode=inference'
const upscaleStartupMarker = 'otc-upscale: starting'
const upscaleDeviceMarker = /^otc-upscale: (?:flash-|rife-)?device=/
const upscaleProgressMarker = /^otc-upscale: progress=(0(?:\.\d+)?|1(?:\.0+)?)$/
const workerStatusLineLimit = 4096
const preparationMarker = 'showinfo@otc_prepare'
const elevatedPreparationMessage = 'Preparing video; authorize GPU access if prompted…'
const videoPreparationMessage = 'Preparing video frames…'
const faceDetectionMessage = 'Masking faces…'
const cachedFaceMessage = 'Applying cached face analysis'

function phaseForLabel(label: string): JobPhase {
  return label.toLowerCase().includes('encod') ? 'encoding' : 'masking'
}

function workerHardwareLabel(line: string): HardwareLabel | undefined {
  const explicit = /\bhardware=(CPU|iGPU|dGPU)(?:\s|$)/.exec(line)?.[1]
  if (explicit === 'CPU' || explicit === 'iGPU' || explicit === 'dGPU') return explicit
  return /\bdevice=CPU(?:\s|$)/.test(line) ? 'CPU' : undefined
}

function faceAnalysisMessage(hardware: HardwareLabel | undefined): string {
  return hardware ? `Detecting faces using ${hardware}` : 'Detecting faces'
}

function report(progress: JobProgress): void {
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send('job:progress', progress)
}

function appendStderrDetail(detail: string, chunk: string): string {
  return `${detail}${chunk}`.split(/\r?\n/).filter((line, index, lines) =>
    // A status prefix may span chunks. Filter only complete lines, flushing
    // the final unterminated diagnostic when the child closes.
    index === lines.length - 1 ||
    (!line.startsWith('RCFACE1 ') && line !== workerStartupMarker && !line.startsWith(workerDeviceMarker)
      && !line.startsWith(workerCacheMarker) && !line.startsWith(workerInferenceMarker)
      && line !== upscaleStartupMarker && !upscaleProgressMarker.test(line)
      && (!upscaleDeviceMarker.test(line) || line.includes(' failed ')))
  ).join('\n').slice(-8000)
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
    const statusCarry: string[] = []
    const discardStatusLine: boolean[] = []
    let reportedVideoPreparation = false
    let lastAnalysisStatus: 'cached' | 'detected' | undefined
    let inferenceHardwareLabel = options.hardwareLabel
    let latestProgress = 0
    let maskingStarted = false
    let preparationCarry = ''
    let discardPreparationLine = false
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
        ? estimateEtaSeconds(phaseProgress, phaseStartedAt)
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
    const observePreparationStderr = (chunk: string): void => {
      if (!preparationEnabled || settled || cancelled) return
      const text = `${preparationCarry}${chunk}`
      let start = 0
      let end = text.indexOf('\n', start)
      while (end >= 0) {
        const line = text.slice(start, end).endsWith('\r') ? text.slice(start, end - 1) : text.slice(start, end)
        if (!discardPreparationLine && line.length <= workerStatusLineLimit) reportPreparationLine(line)
        start = end + 1
        discardPreparationLine = false
        end = text.indexOf('\n', start)
      }
      const remainder = text.slice(start)
      if (discardPreparationLine) preparationCarry = ''
      else if (remainder.length > workerStatusLineLimit) {
        preparationCarry = ''
        discardPreparationLine = true
      } else preparationCarry = remainder
    }
    const flushPreparationStderr = (): void => {
      if (!discardPreparationLine && preparationCarry) reportPreparationLine(preparationCarry.replace(/\r$/, ''))
      preparationCarry = ''
      discardPreparationLine = false
    }
    const reportWorkerLine = (line: string): void => {
      // An encoder may fail first on EOF after an upstream AI failure.
      // Keep the worker's explicit cause instead of that downstream symptom.
      if (/^otc-(?:upscale|face-blur): error=/.test(line)) workerError ??= new Error(line)
      const upscaleProgress = upscaling ? upscaleProgressMarker.exec(line) : null
      if (upscaleProgress) {
        // Model work can advance before the first encoded frame. Never move
        // backwards when the downstream encoder subsequently catches up.
        latestProgress = Math.max(latestProgress, Math.min(0.99, Number(upscaleProgress[1])))
        emit({ id, kind: 'export', state: 'running', progress: latestProgress, phase: 'upscaling',
          message: `${prefix}${upscaleLabel}: ${Math.round(latestProgress * 100)}%` })
      } else if (upscaling && upscaleDeviceMarker.test(line)) {
        if (line.includes(' failed ')) return
        const hardware = workerHardwareLabel(line)
        upscaleLabel = hardware ? `Upscaling video using ${hardware}` : 'Upscaling video'
        emit({ id, kind: 'export', state: 'running', progress: latestProgress,
          message: `${prefix}${upscaleLabel}: ${Math.round(latestProgress * 100)}%`,
          phase: 'upscaling', hardwareLabel: hardware })
      } else if ((line === workerStartupMarker || line === upscaleStartupMarker) && hasElevated && !reportedVideoPreparation && !maskingStarted) {
        reportedVideoPreparation = true
        // Do not include time spent waiting for the authorization agent in
        // the preparation-stage estimate.
        phaseStartedAt = Date.now()
        phaseStartProgress = latestProgress
        emit({ id, kind: 'export', state: 'running', progress: latestProgress, message: videoPreparationMessage, phase: 'preparing' })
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
    const observeWorkerStderr = (chunk: string, currentDetail: string, index: number): string => {
      const nextDetail = appendStderrDetail(currentDetail, chunk)
      if (index === 0 || index === commands.length - 1 || settled || cancelled) return nextDetail
      const text = `${statusCarry[index] ?? ''}${chunk}`
      let start = 0
      let end = text.indexOf('\n', start)
      while (end >= 0) {
        const line = text.slice(start, end).endsWith('\r') ? text.slice(start, end - 1) : text.slice(start, end)
        if (!discardStatusLine[index] && line.length <= workerStatusLineLimit) reportWorkerLine(line)
        start = end + 1
        discardStatusLine[index] = false
        end = text.indexOf('\n', start)
      }
      const remainder = text.slice(start)
      if (discardStatusLine[index]) statusCarry[index] = ''
      else if (remainder.length > workerStatusLineLimit) {
        statusCarry[index] = ''
        discardStatusLine[index] = true
      } else statusCarry[index] = remainder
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
          emit({
            id, kind: 'export', state: cancelled || authorizationPendingRetry ? cancelled ? 'cancelled' : 'running' : 'failed', progress: 0,
            message: cancelled ? failure.message : authorizationMessage ?? failure.message
          })
          reject(failure)
        } else {
          emit({ id, kind: 'export', state: 'running', progress: 0.99, message: `${prefix}Finalizing audio…`, phase: 'finalizing' })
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
      // descendant and leave the render node occupied.
      for (const [index, child] of children.entries()) {
        if (child?.exitCode !== null) continue
        if (index === 1 || commands[index]?.elevated || commands[index]?.gpuWorker) {
          child.stdin?.end()
          child.stdout.resume()
        } else {
          child.kill('SIGINT')
        }
      }
      timer ??= setTimeout(() => {
        for (const [index, child] of children.entries()) {
          if (child?.exitCode === null && index !== 1 && !commands[index]?.elevated && !commands[index]?.gpuWorker) {
            child.kill('SIGKILL')
          }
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
        if (index === 0) observePreparationStderr(chunk)
        detail = observeWorkerStderr(chunk, detail, index)
      })
      if (index === 0) child.stderr.once('end', flushPreparationStderr)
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
        if (index === 0) flushPreparationStderr()
        if (code !== 0) {
          const diagnostic = appendStderrDetail(detail, '\n').trim()
          fail(authorizationError(command, code) ?? new Error(diagnostic ||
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
    requiredChild(connectedChildren, 0).stdin?.end()
    for (let index = 0; index < connectedChildren.length - 1; index += 1) {
      const source = requiredChild(connectedChildren, index)
      const destination = requiredChild(connectedChildren, index + 1)
      if (upscaling && index === 0 && !directDecoderInput) {
        // One UHD RGB frame is ~24 MiB; keep decoder prefetch bounded.
        upscaleInputBuffer = new PassThrough({ highWaterMark: 32 * 1024 ** 2 })
        if (destination.stdin) source.stdout.pipe(upscaleInputBuffer).pipe(destination.stdin)
      } else if (destination.stdin) source.stdout.pipe(destination.stdin)
    }
    let progressBuffer = ''
    const progressStream = requiredChild(connectedChildren, connectedChildren.length - 1).stdout.setEncoding('utf8')
    progressStream.on('data', (chunk: string) => {
      const lines = `${progressBuffer}${chunk}`.split(/\r?\n/)
      progressBuffer = (lines.pop() ?? '').slice(-1000)
      for (const line of lines) {
        const encodedProgress = ffmpegProgress(line, duration)
        if (encodedProgress !== null) {
          const progress = upscaling ? Math.max(latestProgress, encodedProgress) : encodedProgress
          latestProgress = progress
          maskingStarted = true
          // Encoding-context callers provide the final encoder label. Detection
          // hardware remains diagnostic and must not replace that label.
          const processingLabel = (upscaling ? upscaleLabel : encodingProcessingLabel)
            ?? (lastAnalysisStatus === 'cached' ? cachedFaceMessage
              : lastAnalysisStatus === 'detected' ? faceAnalysisMessage(inferenceHardwareLabel) : label)
          emit({ id, kind: 'export', state: 'running', progress, message: `${prefix}${processingLabel}: ${Math.round(progress * 100)}%`, phase: defaultPhase })
        }
      }
    })
    finish()
  })
  pending.set(id, pipeline)
  return pipeline.finally(() => pending.delete(id))
}

function authorizationError(command: FaceCommand, status: number | string | Error | null): FaceAuthorizationError | undefined {
  if (!command.elevated) return undefined
  if (status === 126 || status === 127 || (status instanceof Error && (status as NodeJS.ErrnoException).code === 'ENOENT')) {
    return new FaceAuthorizationError('GPU worker authorization was denied, cancelled, or unavailable')
  }
  return undefined
}
