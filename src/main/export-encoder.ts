import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access, readdir, readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { promisify } from 'node:util'
import type { HardwareLabel } from '../types'
import { ffmpegPath, hardwareFfmpegCandidates } from './binaries'
import {
  DEFAULT_PROBE_H264_BPS,
  softwareBitrateArgs,
  vaapiBitrateArgs,
  type ExportVideoCodec,
  type VaapiVideoCodec
} from './export-bitrate'

export { hardwareFfmpegCandidates } from './binaries'

const execFileAsync = promisify(execFile)
export const vaapiCodecs = ['av1_vaapi', 'hevc_vaapi', 'h264_vaapi'] as const
export type VaapiCodec = VaapiVideoCodec

export interface ExportEncoder {
  executable: string
  input: string[]
  filterSuffix: string
  /** Filter needed after raw RGB input has been read by a hardware encoder. */
  rawVideoFilter?: string
  videoLabel: (softwareLabel: string) => string
  output: string[]
  /** Set on real encoders so output flags can be specialized to each export's bitrate target. */
  codec?: ExportVideoCodec
  hardwareLabel?: HardwareLabel
}

interface RenderDevice {
  path: string
  vendor: string
  pciSlot?: string
}

export function softwareEncoder(h264TargetBps?: number): ExportEncoder {
  return {
    executable: ffmpegPath(),
    input: [],
    filterSuffix: '',
    videoLabel: (label) => label,
    output: softwareBitrateArgs(h264TargetBps),
    codec: 'libx264',
    hardwareLabel: 'CPU'
  }
}

function isIntelVendor(vendor: string): boolean {
  return vendor.trim().toLowerCase() === '0x8086'
}

function renderDeviceHardwareLabel(device: RenderDevice): HardwareLabel | undefined {
  if (!isIntelVendor(device.vendor) || !device.pciSlot) return undefined
  // Intel's integrated controller occupies PCI slot 00:02.0; other Intel render
  // nodes are discrete controllers. Non-Intel vendors remain unlabeled.
  return device.pciSlot.trim().endsWith(':00:02.0') ? 'iGPU' : 'dGPU'
}

export function vaapiCodecOutput(codec: VaapiCodec, h264TargetBps = DEFAULT_PROBE_H264_BPS): string[] {
  return vaapiBitrateArgs(codec, h264TargetBps)
}

async function readRenderDevice(entry: string): Promise<RenderDevice> {
  const [vendor, uevent] = await Promise.all([
    readFile(`/sys/class/drm/${entry}/device/vendor`, 'utf8').catch(() => ''),
    readFile(`/sys/class/drm/${entry}/device/uevent`, 'utf8').catch(() => '')
  ])
  const pciSlot = /^PCI_SLOT_NAME=(.+)$/m.exec(uevent)?.[1]
  return { path: `/dev/dri/${entry}`, vendor, ...(pciSlot ? { pciSlot } : {}) }
}

/** Reads the same sysfs identity used for VAAPI discovery without guessing unknown vendors. */
export async function hardwareLabelForRenderNode(renderNode: string): Promise<HardwareLabel | undefined> {
  const entry = basename(renderNode)
  if (!/^renderD\d+$/.test(entry)) return undefined
  return renderDeviceHardwareLabel(await readRenderDevice(entry))
}

function vaapiEncoder(executable: string, device: RenderDevice, codec: VaapiCodec): ExportEncoder {
  const hardwareLabel = renderDeviceHardwareLabel(device)
  return {
    executable,
    input: ['-vaapi_device', device.path],
    filterSuffix: 'format=nv12,hwupload[hardwarev]',
    rawVideoFilter: 'format=nv12,hwupload',
    videoLabel: () => 'hardwarev',
    output: vaapiCodecOutput(codec),
    codec,
    ...(hardwareLabel === undefined ? {} : { hardwareLabel })
  }
}

export function rankRenderDevices(devices: RenderDevice[]): RenderDevice[] {
  // Prefer an Intel discrete GPU (e.g. Arc) over the integrated 00:02.0 controller,
  // while keeping deterministic ordering across all render nodes.
  const rank = (device: RenderDevice): number => {
    if (!isIntelVendor(device.vendor)) return 2
    return device.pciSlot && !device.pciSlot.endsWith(':00:02.0') ? 0 : 1
  }
  return [...devices].sort((left, right) => rank(left) - rank(right) || left.path.localeCompare(right.path))
}

async function renderDevices(): Promise<RenderDevice[]> {
  try {
    const entries = await readdir('/dev/dri', { withFileTypes: true })
    const devices = await Promise.all(
      entries
        .filter((entry) => entry.isCharacterDevice() && /^renderD\d+$/.test(entry.name))
        .map((entry) => readRenderDevice(entry.name))
    )
    return rankRenderDevices(devices.filter((device) => isIntelVendor(device.vendor)))
  } catch {
    return []
  }
}

/** Returns the highest-ranked accessible Intel VAAPI render node (dGPU first, then iGPU). */
export async function accessibleIntelDecodeDevice(): Promise<string | undefined> {
  if (process.platform !== 'linux' || process.env.otc_CPU_ONLY === '1') return undefined
  for (const device of await renderDevices()) {
    try {
      await access(device.path, constants.R_OK | constants.W_OK)
      return device.path
    } catch {
      // Skip restricted nodes so callers never trigger elevation prompts for decode.
    }
  }
  return undefined
}

/** Returns an accessible Intel iGPU for decode while leaving a dGPU to inference/encoding. */
export async function integratedDecodeDevice(sources: readonly { path: string }[] = []): Promise<string | undefined> {
  if (process.env.otc_CPU_ONLY === '1') return undefined
  const device = (await renderDevices()).find((candidate) => renderDeviceHardwareLabel(candidate) === 'iGPU')
  if (!device) return undefined
  try {
    await access(device.path, constants.R_OK | constants.W_OK)
    // Pin VAAPI rather than FFmpeg's auto selection, which can initialize CUDA
    // even with an Intel render-node argument. Unsupported inputs retain CPU
    // decoding instead of making an otherwise valid export fail.
    for (const path of new Set(sources.map((source) => source.path))) {
      await execFileAsync(ffmpegPath(), [
        '-hide_banner', '-loglevel', 'error', '-hwaccel', 'vaapi',
        '-hwaccel_device', device.path, '-i', path,
        '-frames:v', '1', '-an', '-sn', '-f', 'null', '-'
      ], { timeout: 5_000 })
    }
    return device.path
  } catch {
    return undefined
  }
}

export function vaapiProbeArgs(renderDevice: string, codec: VaapiCodec): string[] {
  return [
    '-hide_banner', '-loglevel', 'error', '-vaapi_device', renderDevice,
    '-f', 'lavfi', '-i', 'color=size=1280x720:duration=0.04',
    '-vf', 'format=nv12,hwupload', ...vaapiCodecOutput(codec), '-frames:v', '1', '-f', 'null', '-'
  ]
}

async function availableFfmpegs(): Promise<string[]> {
  const available: string[] = []
  for (const path of hardwareFfmpegCandidates()) {
    try {
      await access(path)
      available.push(path)
    } catch {
      // Try the next trusted system location.
    }
  }
  return available
}

async function vaapiWorks(executable: string, renderDevice: string, codec: VaapiCodec): Promise<boolean> {
  try {
    await access(renderDevice)
    await execFileAsync(executable, vaapiProbeArgs(renderDevice, codec), { timeout: 10_000 })
    return true
  } catch {
    return false
  }
}

async function vaapiEncoders(executable: string, devices: RenderDevice[]): Promise<ExportEncoder[]> {
  const encoders: ExportEncoder[] = []
  for (const device of devices) {
    for (const codec of vaapiCodecs) {
      if (await vaapiWorks(executable, device.path, codec)) {
        encoders.push(vaapiEncoder(executable, device, codec))
      }
    }
  }
  return encoders
}

async function detectEncoders(): Promise<ExportEncoder[]> {
  const devices = await renderDevices()
  for (const executable of await availableFfmpegs()) {
    const hardware = await vaapiEncoders(executable, devices)
    if (hardware.length) return [...hardware, softwareEncoder()]
  }
  return [softwareEncoder()]
}

let cachedEncoders: Promise<ExportEncoder[]> | null = null

export function exportEncoders(): Promise<ExportEncoder[]> {
  if (process.env.otc_CPU_ONLY === '1') return Promise.resolve([softwareEncoder()])
  cachedEncoders ??= detectEncoders()
  return cachedEncoders
}
