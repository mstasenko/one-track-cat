import { isFlashSpatialSupported, isRifeGeometrySupported, upscalePlan } from '@shared/upscale'
import type { ExportRequest, FocusZoomEffect, ProjectCanvas, UpscaleOptions, UpscalePackStatus } from '@shared/types'
import type { UpscaleSelection } from './upscale-export-presentation'

export const nativeOutdatedMessage =
  'Native-resolution close-up zooms require an updated Upscale pack. Extract the latest otc-upscale-pack.zip beside OneTrackCat.'

export function deriveUpscaleDialogState(
  canvas: ProjectCanvas,
  focusZooms?: FocusZoomEffect[],
  timeline?: Pick<ExportRequest, 'sources' | 'segments'>
) {
  const plan = upscalePlan(canvas, 'turbo', focusZooms, timeline)
  const effectsPlan = upscalePlan(canvas, 'turbo', focusZooms, timeline, 'effects')
  const spatialSupported = isFlashSpatialSupported(plan)
  const rifeNativeOk = !plan.interpolate || isRifeGeometrySupported(canvas.width, canvas.height)
  const rifeAllOk = !plan.interpolate || isRifeGeometrySupported(plan.canvas.width, plan.canvas.height)
  const rifeEffectsOk = !effectsPlan.interpolate || isRifeGeometrySupported(effectsPlan.canvas.width, effectsPlan.canvas.height)
  const canAll = plan.spatial && spatialSupported && rifeAllOk
  const effectsSupported = effectsPlan.spatial && isFlashSpatialSupported(effectsPlan) && rifeEffectsOk
  const canEffects = effectsSupported && (!plan.spatialRanges ||
    effectsPlan.canvas.width !== plan.canvas.width || effectsPlan.canvas.height !== plan.canvas.height)
  const needsSpatial = plan.spatial
  const needsInterpolation = plan.interpolate && rifeNativeOk
  const rifeUnsupported = (plan.interpolate && !rifeNativeOk) ||
    (plan.spatial && spatialSupported && !rifeAllOk) ||
    (effectsPlan.spatial && isFlashSpatialSupported(effectsPlan) && !rifeEffectsOk)
  return {
    plan, effectsPlan, spatialSupported, canAll, canEffects, needsSpatial,
    needsInterpolation, rifeUnsupported, needsUpscale: needsSpatial || needsInterpolation
  }
}

export function resolveSelectedUpscale(
  state: ReturnType<typeof deriveUpscaleDialogState>,
  selection: UpscaleSelection,
  rifeUnavailable: boolean,
  effectsNativeOutdated: boolean
): UpscaleOptions | undefined {
  if (!state.needsUpscale || selection === 'off') return undefined
  if (selection === 'fps60') return state.needsInterpolation && !rifeUnavailable ? { scope: 'interpolate' } : undefined
  if (selection === 'effects') return state.canEffects && !effectsNativeOutdated ? { mode: 'turbo', scope: 'effects' } : undefined
  if (state.needsSpatial && (!state.canAll || (state.plan.clipResolutionFlash && effectsNativeOutdated))) return undefined
  if (!state.needsSpatial) return rifeUnavailable ? undefined : {}
  return { mode: 'turbo' }
}

export function isStartDisabledForSelection(
  downloadActive: boolean,
  selection: UpscaleSelection,
  checkingPack: boolean,
  isNativePlan: boolean,
  effectsNativeOutdated: boolean
): boolean {
  if (downloadActive) return true
  if (selection === 'off') return false
  if (checkingPack) return true
  return effectsNativeOutdated && (selection === 'effects' || (selection === 'turbo' && isNativePlan))
}

export async function runPackAvailabilityProbe(
  getUpscalePackStatus: (spatial?: boolean, mode?: 'turbo' | 'base') => Promise<UpscalePackStatus>,
  querySpatial: boolean,
  needsInterpolation: boolean
): Promise<{ spatial?: UpscalePackStatus; rife?: UpscalePackStatus; resetToOff: boolean }> {
  const failed: UpscalePackStatus = { available: false, message: 'OneTrackCat could not check the Upscaling pack.' }
  let result: UpscalePackStatus
  try {
    result = querySpatial ? await getUpscalePackStatus(true, 'turbo') : await getUpscalePackStatus(false)
  } catch {
    result = failed
  }
  if (!querySpatial) return { rife: result, resetToOff: !result.available }
  if (result.available || result.downloadable === true) return { spatial: result, resetToOff: false }
  if (!needsInterpolation) return { spatial: result, resetToOff: true }
  const rife = await getUpscalePackStatus(false).catch(() => failed)
  return { spatial: result, rife, resetToOff: true }
}
