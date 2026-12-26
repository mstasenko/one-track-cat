import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AvatarEncodeOptions } from '../avatar-types'
import { ffmpegPath } from './binaries'
import { ffmpegEnvironment } from './ffmpeg-environment'
import type { SessionPathRegistry } from './path-registry'

interface ActiveEncoder {
  id: string
  process: ChildProcess
  directory: string
  outputPath: string
  frameBytes: number
  stderr: string
  closed: Promise<number | null>
  failed?: Error
  finishing?: boolean
  resetGeneration?: number
}

const activeEncoders = new Map<string, ActiveEncoder>()
const completedTempDirs = new Map<string, string>() // outputPath -> temp directory
const completedResetGenerations = new Map<string, number>()
const pinnedPreviewCounts = new Map<string, number>()
let reservedSlots = 0
const MAX_CONCURRENT_ENCODERS = 4

export function hasActiveAvatarEncoders(): boolean {
  return reservedSlots > 0 || activeEncoders.size > 0
}

export function isOwnedAvatarRender(path: string): boolean {
  return completedTempDirs.has(path)
}

export function getAvatarRenderGeneration(path: string): number | undefined {
  return completedResetGenerations.get(path)
}

export function pinAvatarRenderPath(path: string): boolean {
  if (!completedTempDirs.has(path)) return false
  pinnedPreviewCounts.set(path, (pinnedPreviewCounts.get(path) ?? 0) + 1)
  return true
}

export function unpinAvatarRenderPath(path: string): void {
  const count = pinnedPreviewCounts.get(path) ?? 0
  if (count <= 1) pinnedPreviewCounts.delete(path)
  else pinnedPreviewCounts.set(path, count - 1)
}

export function buildAvatarEncodeArgs(width: number, height: number, fps: number, outputPath: string): string[] {
  return [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${width}x${height}`, '-r', String(fps),
    '-i', 'pipe:0',
    '-vf', 'format=yuva420p',
    '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p',
    // Row multithreading keeps realtime VP9 fast (~370 fps) without 4x lossless tmpfs bloat.
    '-b:v', '0', '-crf', '24', '-threads', '4', '-row-mt', '1',
    '-deadline', 'realtime', '-cpu-used', '8',
    '-lag-in-frames', '0', '-auto-alt-ref', '0',
    '-an', outputPath
  ]
}

function validateEncodeOptions(options: AvatarEncodeOptions): void {
  const { width, height, fps } = options
  if (!Number.isInteger(width) || width < 64 || width > 1024 || width % 2 !== 0) {
    throw new Error('Avatar export width must be an even integer between 64 and 1024')
  }
  if (!Number.isInteger(height) || height < 64 || height > 1024 || height % 2 !== 0) {
    throw new Error('Avatar export height must be an even integer between 64 and 1024')
  }
  if (!Number.isFinite(fps) || fps < 1 || fps > 120) {
    throw new Error('Avatar export frame rate must be between 1 and 120')
  }
}

export async function startAvatarEncode(options: AvatarEncodeOptions, resetGeneration?: number): Promise<string> {
  validateEncodeOptions(options)
  // Reserve the concurrency slot synchronously before awaiting disk I/O.
  if (reservedSlots >= MAX_CONCURRENT_ENCODERS) {
    throw new Error('Too many avatar encoders running simultaneously')
  }
  reservedSlots += 1
  const { width, height, fps } = options
  let directory: string | undefined
  try {
    directory = await mkdtemp(join(tmpdir(), 'otc-avatar-'))
    const id = randomUUID()
    const outputPath = join(directory, `${id}.webm`)
    const executable = ffmpegPath()
    const child = spawn(executable, buildAvatarEncodeArgs(width, height, fps, outputPath), {
      stdio: ['pipe', 'ignore', 'pipe'],
      env: ffmpegEnvironment(executable)
    })
    const state: ActiveEncoder = {
      id,
      process: child,
      directory,
      outputPath,
      frameBytes: width * height * 4,
      stderr: '',
      resetGeneration,
      closed: new Promise<number | null>((resolve, reject) => {
        child.once('error', (error: Error) => {
          state.failed ??= error
          reject(error)
        })
        child.once('close', resolve)
      })
    }
    // Prevent unhandled rejection if FFmpeg fails before finishAvatarEncode awaits closed.
    state.closed.catch(() => undefined)
    child.stderr.on('data', (chunk: Buffer) => {
      state.stderr = (state.stderr + chunk.toString('utf8')).slice(-2000)
    })
    child.stdin.on('error', (error: Error) => {
      state.failed ??= error
    })
    activeEncoders.set(id, state)
    return id
  } catch (error) {
    reservedSlots = Math.max(0, reservedSlots - 1)
    if (directory) await rm(directory, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
}

function waitForDrain(stdin: NodeJS.WritableStream, child: ChildProcess): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const cleanup = (): void => {
      stdin.removeListener('drain', onDrain)
      stdin.removeListener('error', onError)
      stdin.removeListener('close', onClose)
      child.removeListener('close', onClose)
    }
    const onDrain = (): void => { cleanup(); resolve() }
    const onError = (error: Error): void => { cleanup(); reject(error) }
    const onClose = (): void => { cleanup(); reject(new Error('Avatar encoder closed while receiving frames')) }
    stdin.once('drain', onDrain)
    stdin.once('error', onError)
    stdin.once('close', onClose)
    child.once('close', onClose)
  })
}

function checkFailed(encoder: ActiveEncoder): void {
  if (encoder.failed) throw encoder.failed
}

export async function writeAvatarFrame(id: string, rgba: Uint8Array): Promise<void> {
  const encoder = activeEncoders.get(id)
  if (!encoder || encoder.finishing) throw new Error('Avatar encoder session not found')
  checkFailed(encoder)
  if (rgba.byteLength !== encoder.frameBytes) {
    throw new Error(`Expected ${encoder.frameBytes} RGBA bytes, received ${rgba.byteLength}`)
  }
  const stdin = encoder.process.stdin
  if (!stdin || stdin.destroyed) throw new Error('Avatar encoder input stream is closed')
  const buffer = Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength)
  if (!stdin.write(buffer)) await waitForDrain(stdin, encoder.process)
  checkFailed(encoder)
}

export async function finishAvatarEncode(id: string, paths: SessionPathRegistry): Promise<string> {
  const encoder = activeEncoders.get(id)
  if (!encoder || encoder.finishing) throw new Error('Avatar encoder session not found')
  encoder.finishing = true
  try {
    checkFailed(encoder)
    encoder.process.stdin?.end()
    const code = await encoder.closed
    checkFailed(encoder)
    if (code !== 0) {
      throw new Error(`Avatar video encoding failed: ${encoder.stderr.trim() || `exit ${code}`}`)
    }
    const authorized = await paths.allowRead(encoder.outputPath)
    completedTempDirs.set(authorized, encoder.directory)
    if (encoder.resetGeneration !== undefined) completedResetGenerations.set(authorized, encoder.resetGeneration)
    return authorized
  } catch (error) {
    if (encoder.process.exitCode === null) encoder.process.kill('SIGKILL')
    await rm(encoder.directory, { recursive: true, force: true }).catch(() => undefined)
    throw error
  } finally {
    if (activeEncoders.delete(id)) reservedSlots = Math.max(0, reservedSlots - 1)
  }
}

export async function cancelAvatarEncode(id: string): Promise<void> {
  const encoder = activeEncoders.get(id)
  if (!encoder) return
  activeEncoders.delete(id)
  reservedSlots = Math.max(0, reservedSlots - 1)
  try {
    encoder.process.stdin?.destroy()
    if (encoder.process.exitCode === null) encoder.process.kill('SIGKILL')
    await encoder.closed.catch(() => undefined)
  } finally {
    await rm(encoder.directory, { recursive: true, force: true }).catch(() => undefined)
  }
}

export async function releaseAvatarRenderPaths(renderPaths: readonly string[], force = false): Promise<void> {
  await Promise.all(renderPaths.map(async (renderPath) => {
    if (!force && (pinnedPreviewCounts.get(renderPath) ?? 0) > 0) return
    pinnedPreviewCounts.delete(renderPath)
    const dir = completedTempDirs.get(renderPath)
    if (!dir) return
    completedTempDirs.delete(renderPath)
    completedResetGenerations.delete(renderPath)
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }))
}

export async function shutdownAvatarEncoders(): Promise<void> {
  await Promise.all([...activeEncoders.keys()].map((id) => cancelAvatarEncode(id)))
  await clearAvatarTempDirectories()
}

export async function clearAvatarTempDirectories(): Promise<void> {
  if (hasActiveAvatarEncoders()) return
  pinnedPreviewCounts.clear()
  const entries = [...completedTempDirs.entries()]
  completedTempDirs.clear()
  completedResetGenerations.clear()
  await Promise.all(entries.map(([, dir]) => rm(dir, { recursive: true, force: true }).catch(() => undefined)))
}
