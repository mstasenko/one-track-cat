import { describe, expect, it } from 'vitest'
import { upscaleWorkerCommand } from './upscale-command'

describe('upscaleWorkerCommand selective spatial guard (B5)', () => {
  const canvas = { width: 1080, height: 1920, fps: 30, fit: 'cover' as const }
  const out = { width: 2160, height: 3840, fps: 60, fit: 'cover' as const }
  const pack = { executable: '/w', models: '/m', rife: '/r.xml', mode: 'turbo' as const, nativeResolution: true }

  it('refuses to emit an implicit full-video command when selective ranges clip to empty', () => {
    expect(() => upscaleWorkerCommand(
      pack, canvas, out, 2, false, 'turbo', '/s', [[1.999, 2.00005]], undefined, { selectiveSpatial: true }
    )).toThrow(/no non-empty spatial range/)
  })

  it('emits --spatial-range when a valid selective range remains', () => {
    const cmd = upscaleWorkerCommand(
      pack, canvas, out, 2, false, 'turbo', '/s', [[1.95, 2.0]], undefined, { selectiveSpatial: true }
    )
    expect(cmd.args).toContain('--spatial-range')
  })
})
