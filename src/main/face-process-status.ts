import type { HardwareLabel, JobPhase } from '../types'

export const workerStartupMarker = 'otc-face-blur: starting'
export const workerDeviceMarker = 'otc-face-blur: device='
export const workerCacheMarker = 'otc-face-blur: mode=cached'
export const workerInferenceMarker = 'otc-face-blur: mode=inference'
export const upscaleStartupMarker = 'otc-upscale: starting'
export const upscaleDeviceMarker = /^otc-upscale: (?:flash-|rife-)?device=/
export const upscaleProgressMarker = /^otc-upscale: progress=(0(?:\.\d+)?|1(?:\.0+)?)$/
export const workerStatusLineLimit = 4096
export const preparationMarker = 'showinfo@otc_prepare'
export const elevatedPreparationMessage = 'Preparing video; authorize GPU access if prompted…'
export const videoPreparationMessage = 'Preparing video frames…'
export const faceDetectionMessage = 'Masking faces…'
export const cachedFaceMessage = 'Applying cached face analysis'

export function phaseForLabel(label: string): JobPhase {
  return label.toLowerCase().includes('encod') ? 'encoding' : 'masking'
}

export function workerHardwareLabel(line: string): HardwareLabel | undefined {
  const explicit = /\bhardware=(CPU|iGPU|dGPU)(?:\s|$)/.exec(line)?.[1]
  if (explicit === 'CPU' || explicit === 'iGPU' || explicit === 'dGPU') return explicit
  return /\bdevice=CPU(?:\s|$)/.test(line) ? 'CPU' : undefined
}

export function faceAnalysisMessage(hardware: HardwareLabel | undefined): string {
  return hardware ? `Detecting faces using ${hardware}` : 'Detecting faces'
}

export function appendStderrDetail(detail: string, chunk: string): string {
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
