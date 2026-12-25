import { describe, expect, it } from 'vitest'
import { flashSpatialSupportMessage } from '@shared/upscale'
import { upscaleExportPresentation } from './upscale-export-presentation'
import type { UpscaleModelDownloadProgress } from '@shared/types'

const defaults = {
  needsUpscale: true, needsSpatial: true, needsInterpolation: true,
  spatialSupported: true,
  checkingPack: false, downloadActive: false, packStatus: { available: true, message: '' },
  downloadError: null, selection: 'off' as const, downloadProgress: null
}

describe('Upscale export presentation', () => {
  it.each([
    [true, true, ['Off', '60 fps only', '4K60'], 'Upscale the whole video to 4K60.'],
    [true, false, ['Off', '4K'], 'Upscale the whole video to 4K.'],
    [false, true, ['Off', '60 fps'], 'Convert the whole video to 60 fps.'],
    [false, false, ['Not needed'], 'No upscaling needed.']
  ])('derives options for spatial=%s interpolation=%s', (needsSpatial, needsInterpolation, labels, description) => {
    const view = upscaleExportPresentation({ ...defaults, needsSpatial, needsInterpolation,
      needsUpscale: needsSpatial || needsInterpolation })
    expect(view.selectionOptions.map((option) => option.label)).toEqual(labels)
    expect(view.modeDescription).toBe(description)
    expect(view.upscaleDisabled).toBe(!needsSpatial && !needsInterpolation)
  })

  it.each([
    ['turbo', true, 'Upscale the whole video to 4K60.'],
    ['turbo', false, 'Convert the whole video to 60 fps using AI frame interpolation.'],
    ['fps60', true, 'Convert the whole video to 60 fps using AI frame interpolation at the original resolution.'],
    ['effects', true, 'Enhance only close-up zooms (FlashVSR+) and slow-motion (RIFE 60 fps) at original resolution.']
  ] as const)('describes %s spatial=%s', (selection, needsSpatial, expected) => {
    expect(upscaleExportPresentation({ ...defaults, selection, needsSpatial }).modeDescription).toBe(expected)
    expect(expected).not.toMatch(/Turbo|Base/)
    if (selection === 'fps60') {
      expect(upscaleExportPresentation({ ...defaults, selection, closeupsOnly: true }).modeDescription).toBe(expected)
    }
  })

  it('includes zooms-and-slowdowns or zooms-only options below 4K only when zooms exist', () => {
    const withSlow = upscaleExportPresentation({ ...defaults, hasZooms: true, needsInterpolation: true })
    expect(withSlow.selectionOptions.map((o) => o.label)).toEqual(['Off', '60 fps only', 'Zooms & slowdowns', '4K60'])
    const zoomOnly = upscaleExportPresentation({ ...defaults, hasZooms: true, needsInterpolation: false })
    expect(zoomOnly.selectionOptions.map((o) => o.label)).toEqual(['Off', 'Zooms only', '4K'])
    expect(upscaleExportPresentation({ ...defaults, hasZooms: true, needsInterpolation: false, selection: 'effects' }).modeDescription)
      .toBe('Enhance only close-up zooms (FlashVSR+) at original resolution.')
    const closeup4k = upscaleExportPresentation({ ...defaults, hasZooms: true, closeupsOnly: true, needsInterpolation: false })
    expect(closeup4k.selectionOptions.map((o) => o.label)).toEqual(['Off', '4K'])
    expect(upscaleExportPresentation({ ...defaults, hasZooms: true, closeupsOnly: true, needsInterpolation: true, selection: 'turbo' }).modeDescription)
      .toBe('Upscale only close-ups at 4K; convert the whole video to 60 fps.')
  })

  it('blocks unsupported spatial geometry when interpolation is unneeded, but allows 60 fps only otherwise', () => {
    const blocked = upscaleExportPresentation({ ...defaults, spatialSupported: false, needsInterpolation: false })
    expect(blocked.selectionOptions).toEqual([{ value: 'off', label: 'Off' }])
    expect(blocked.upscaleDisabled).toBe(true)
    expect(blocked.statusMessage).toBe(flashSpatialSupportMessage)
    expect(blocked.modeDescription).toBe(flashSpatialSupportMessage)

    const rife = upscaleExportPresentation({ ...defaults, spatialSupported: false, needsInterpolation: true })
    expect(rife.selectionOptions).toEqual([{ value: 'off', label: 'Off' }, { value: 'fps60', label: '60 fps only' }])
    expect(rife.upscaleDisabled).toBe(false)
    expect(rife.statusMessage).toBe(flashSpatialSupportMessage)

    const selected = upscaleExportPresentation({ ...defaults, spatialSupported: false, needsInterpolation: true, selection: 'fps60' })
    expect(selected.statusMessage).toBeNull()
    expect(selected.modeDescription).toContain('original resolution')
  })

  it('allows native zooms when whole-video spatial is unsupported', () => {
    const view = upscaleExportPresentation({
      ...defaults, spatialSupported: false, canAll: false, canEffects: true,
      effectsResolution: '2560×1080', needsInterpolation: true, selection: 'effects'
    })
    expect(view.selectionOptions.map((o) => o.label)).toEqual(['Off', '60 fps only', 'Zooms & slowdowns'])
    expect(view.upscaleDisabled).toBe(false)
    expect(view.statusMessage).toBeNull()
    expect(view.modeDescription).toContain('2560×1080')
    expect(view.modeDescription).toContain('lower-rate/slow-motion (RIFE 60 fps)')
    expect(view.modeDescription).toContain('original resolution')

    const onlyEffects = upscaleExportPresentation({
      ...defaults, spatialSupported: false, canAll: false, canEffects: true,
      effectsResolution: '1440×1080', needsInterpolation: false, selection: 'off'
    })
    expect(onlyEffects.selectionOptions.map((o) => o.label)).toEqual(['Off', 'Zooms only'])
    expect(onlyEffects.upscaleDisabled).toBe(false)
    expect(onlyEffects.statusMessage).toBeNull()
  })

  it('prioritizes checking, errors and unavailable status without changing eligibility', () => {
    expect(upscaleExportPresentation({ ...defaults, needsUpscale: false }).statusMessage).toBe('No upscaling needed.')
    expect(upscaleExportPresentation({ ...defaults, checkingPack: true, downloadError: 'error' }).statusMessage)
      .toBe('Checking Upscaling availability…')
    expect(upscaleExportPresentation({ ...defaults, downloadError: 'error' }).statusMessage).toBe('error')
    for (const downloadable of [true, false, undefined]) {
      const view = upscaleExportPresentation({ ...defaults, packStatus: { available: false, downloadable, message: '' } })
      expect(view.statusMessage).toBe('Upscaling is unavailable.')
      expect(view.upscaleDisabled).toBe(downloadable !== true)
    }
    expect(upscaleExportPresentation({ ...defaults, packStatus: { available: false, message: 'missing' } }).statusMessage).toBe('missing')
    expect(upscaleExportPresentation({ ...defaults, packStatus: null }).statusMessage).toBeNull()
    expect(upscaleExportPresentation({ ...defaults, downloadActive: true }).upscaleDisabled).toBe(true)
    expect(upscaleExportPresentation({ ...defaults, checkingPack: true }).upscaleDisabled).toBe(false)
  })

  it.each([
    ['downloading', 'Downloading model'], ['preparing', 'Preparing Upscaling model'],
    ['verifying', 'Verifying Upscaling model']
  ] as const)('labels the %s phase and clamps malformed display percentages', (phase, expected) => {
    for (const [percent, clamped] of [[NaN, 0], [-1, 0], [25, 25], [101, 100], [Infinity, 0]]) {
      const progress: UpscaleModelDownloadProgress = { phase, name: 'model', downloadedBytes: 0,
        totalBytes: 100, percent: percent ?? 0, bytesPerSecond: null, etaSeconds: null }
      const view = upscaleExportPresentation({ ...defaults, downloadProgress: progress })
      expect(view.progressPercent).toBe(clamped)
      expect(view.progressStatus).toBe(expected)
    }
    const empty = upscaleExportPresentation(defaults)
    expect(empty.progressPercent).toBe(0)
    expect(empty.progressStatus).toBeNull()
  })
})
