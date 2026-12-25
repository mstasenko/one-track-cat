import { flashSpatialSupportMessage, rifeGeometrySupportMessage } from '@shared/upscale'
import type { UpscaleModelDownloadProgress, UpscalePackStatus } from '@shared/types'

export type UpscaleSelection = 'off' | 'fps60' | 'effects' | 'turbo'

interface PresentationInput {
  needsUpscale: boolean
  needsSpatial: boolean
  spatialSupported: boolean
  needsInterpolation: boolean
  rifeUnsupported?: boolean
  closeupsOnly?: boolean
  isNativePlan?: boolean
  visibleResolution?: string
  targetFps?: number
  hasZooms?: boolean
  canAll?: boolean
  canEffects?: boolean
  effectsNativeOutdated?: boolean
  nativeOutdatedMessage?: string
  effectsResolution?: string
  checkingPack: boolean
  downloadActive: boolean
  packStatus: UpscalePackStatus | null
  spatialUnavailable?: boolean
  rifeUnavailable?: boolean
  downloadError: string | null
  selection: UpscaleSelection
  downloadProgress: UpscaleModelDownloadProgress | null
}

function interpolateOnlyDescription(targetFps = 60): string {
  return `Convert the whole video to ${targetFps} fps using AI frame interpolation at the original resolution.`
}

function resolveSpatialFlags(input: PresentationInput) {
  const canAll = input.canAll ?? (input.needsSpatial && input.spatialSupported)
  const canEffects = input.canEffects ?? Boolean(input.hasZooms && !input.closeupsOnly && canAll)
  const anySpatial = canAll || canEffects
  const unsupportedAll = input.needsSpatial && !canAll
  const blockedSpatial = input.needsSpatial && !anySpatial && !input.needsInterpolation
  return { canAll, canEffects, anySpatial, unsupportedAll, blockedSpatial }
}

function getStatusMessage(
  input: PresentationInput,
  blockedSpatial: boolean,
  unsupportedAll: boolean,
  canEffects: boolean
): string | null {
  if (!input.needsUpscale) return 'No upscaling needed.'
  if (input.rifeUnsupported && !input.needsSpatial) return rifeGeometrySupportMessage
  if (blockedSpatial) return input.rifeUnsupported ? rifeGeometrySupportMessage : flashSpatialSupportMessage
  if (input.checkingPack) return 'Checking Upscaling availability…'
  if (input.downloadError) return input.downloadError
  if (input.effectsNativeOutdated && input.selection === 'effects' && input.nativeOutdatedMessage) {
    return input.nativeOutdatedMessage
  }
  if (input.packStatus?.available === false) {
    return input.packStatus.message || 'Upscaling is unavailable.'
  }
  if (unsupportedAll && !canEffects && input.selection !== 'fps60') return flashSpatialSupportMessage
  if (unsupportedAll && canEffects && input.selection === 'turbo') return flashSpatialSupportMessage
  if (input.effectsNativeOutdated && !input.canAll && input.selection === 'off' && input.nativeOutdatedMessage) {
    return input.nativeOutdatedMessage
  }
  return null
}

function getTargetLabel(input: PresentationInput): string {
  const fps = input.targetFps ?? 60
  if (!input.needsSpatial) return `${fps} fps`
  if (input.isNativePlan && input.closeupsOnly && input.visibleResolution) {
    return input.needsInterpolation
      ? `Zooms & ${fps} fps (${input.visibleResolution})`
      : `Zooms (${input.visibleResolution})`
  }
  return input.needsInterpolation ? `4K${fps}` : '4K'
}

function getSelectionOptions(
  input: PresentationInput,
  canAll: boolean,
  canEffects: boolean,
  targetLabel: string
): { value: UpscaleSelection; label: string; disabled?: boolean }[] {
  const fps = input.targetFps ?? 60
  const rifeDisabled = input.rifeUnavailable ? { disabled: true } : {}
  const spatialDisabled = input.spatialUnavailable ? { disabled: true } : {}
  const effectsDisabled = (input.spatialUnavailable || input.effectsNativeOutdated) ? { disabled: true } : {}
  if (input.needsSpatial) {
    const effectsLabel = input.needsInterpolation ? 'Zooms & slowdowns' : 'Zooms only'
    return [
      { value: 'off', label: 'Off' },
      ...(input.needsInterpolation ? [{ value: 'fps60' as const, label: `${fps} fps only`, ...rifeDisabled }] : []),
      ...(canEffects ? [{ value: 'effects' as const, label: effectsLabel, ...effectsDisabled }] : []),
      ...(canAll ? [{ value: 'turbo' as const, label: targetLabel, ...(input.isNativePlan && input.effectsNativeOutdated ? { disabled: true } : spatialDisabled) }] : [])
    ]
  }
  if (input.needsInterpolation) {
    return [{ value: 'off', label: 'Off' }, { value: 'turbo', label: `${fps} fps`, ...rifeDisabled }]
  }
  return [{ value: 'off', label: 'Not needed' }]
}

function getModeDescription(
  input: PresentationInput,
  unsupportedAll: boolean,
  canEffects: boolean
): string {
  const { selection, needsUpscale, needsSpatial, needsInterpolation, closeupsOnly, effectsResolution } = input
  const fps = input.targetFps ?? 60
  if (selection === 'fps60' && needsInterpolation) return interpolateOnlyDescription(fps)
  if (selection === 'effects') {
    const res = effectsResolution && (unsupportedAll || closeupsOnly) ? ` (${effectsResolution})` : ''
    const interpCopy = res ? `lower-rate/slow-motion (RIFE ${fps} fps)` : `slow-motion (RIFE ${fps} fps)`
    return needsInterpolation
      ? `Enhance only close-up zooms (FlashVSR+)${res} and ${interpCopy} at original resolution.`
      : `Enhance only close-up zooms (FlashVSR+)${res} at original resolution.`
  }
  if (unsupportedAll && !canEffects) return input.rifeUnsupported ? rifeGeometrySupportMessage : flashSpatialSupportMessage
  if (unsupportedAll && canEffects) {
    return needsInterpolation
      ? `Enhance only close-up zooms and lower-rate/slow-motion (${fps} fps) at original resolution, or convert the whole video to ${fps} fps.`
      : 'Enhance only close-up zooms at original resolution.'
  }
  if (selection === 'turbo' && !needsSpatial) {
    return `Convert the whole video to ${fps} fps using AI frame interpolation.`
  }
  if (!needsUpscale) return input.rifeUnsupported ? rifeGeometrySupportMessage : 'No upscaling needed.'
  if (needsSpatial && needsInterpolation) return `Upscale the whole video to 4K${fps}.`
  if (needsSpatial) return 'Upscale the whole video to 4K.'
  return `Convert the whole video to ${fps} fps.`
}

function getProgressPercent(downloadProgress: UpscaleModelDownloadProgress | null): number {
  if (!downloadProgress) return 0
  return Math.min(100, Math.max(0,
    Number.isFinite(downloadProgress.percent) ? downloadProgress.percent : 0))
}

function getProgressStatus(downloadProgress: UpscaleModelDownloadProgress | null): string | null {
  if (!downloadProgress) return null
  if (downloadProgress.phase === 'preparing') return 'Preparing Upscaling model'
  if (downloadProgress.phase === 'verifying') return 'Verifying Upscaling model'
  return `Downloading ${downloadProgress.name}`
}

/** Pure display state; download ownership and cancellation stay in the dialog. */
export function upscaleExportPresentation(input: PresentationInput) {
  const { needsUpscale, needsInterpolation, closeupsOnly, downloadActive, packStatus,
    spatialUnavailable, rifeUnavailable, selection, downloadProgress } = input
  const { canAll, canEffects, unsupportedAll, blockedSpatial } = resolveSpatialFlags(input)
  const allPackBlocked = packStatus?.available === false && packStatus.downloadable !== true &&
    !(spatialUnavailable && needsInterpolation && !rifeUnavailable)
  const upscaleDisabled = !needsUpscale || blockedSpatial || downloadActive || allPackBlocked
  const targetLabel = getTargetLabel(input)
  const fps = input.targetFps ?? 60
  const closeupDescription = closeupsOnly && canAll && selection !== 'fps60' && selection !== 'effects'
    ? input.isNativePlan && input.visibleResolution
      ? `Enhance only close-ups at original resolution (${input.visibleResolution})${needsInterpolation ? `; interpolate lower-rate footage to ${fps} fps` : ''}.`
      : `Upscale only close-ups at 4K${needsInterpolation ? `; convert the whole video to ${fps} fps` : ''}.`
    : getModeDescription(input, unsupportedAll, canEffects)

  return {
    upscaleDisabled,
    statusMessage: getStatusMessage(input, blockedSpatial, unsupportedAll, canEffects),
    selectionOptions: getSelectionOptions(input, canAll, canEffects, targetLabel),
    modeDescription: closeupDescription,
    progressPercent: getProgressPercent(downloadProgress),
    progressStatus: getProgressStatus(downloadProgress)
  }
}
