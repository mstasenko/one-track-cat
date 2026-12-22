import { afterEach, describe, expect, it, vi } from 'vitest'

const electronMock = vi.hoisted(() => ({ app: { isPackaged: false } }))
const binaryMocks = vi.hoisted(() => ({
  ffmpegPath: vi.fn(() => '/bundled/ffmpeg'),
  hardwareFfmpegCandidates: vi.fn(() => [
    '/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg', `${process.cwd()}/dist/ffmpeg-vaapi/ffmpeg`,
    `${process.cwd()}/node_modules/ffmpeg-static/ffmpeg`
  ])
}))
const childMocks = vi.hoisted(() => ({ execFile: vi.fn() }))
vi.mock('node:child_process', () => ({ default: { execFile: childMocks.execFile }, execFile: childMocks.execFile }))
const fsMocks = vi.hoisted(() => ({ access: vi.fn(), readdir: vi.fn(), readFile: vi.fn() }))
vi.mock('electron', () => electronMock)
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    default: { ...actual, access: fsMocks.access, readdir: fsMocks.readdir, readFile: fsMocks.readFile },
    access: fsMocks.access, readdir: fsMocks.readdir, readFile: fsMocks.readFile
  }
})
vi.mock('./binaries', () => binaryMocks)

import { exportEncoders, hardwareFfmpegCandidates, hardwareLabelForRenderNode, integratedDecodeDevice, rankRenderDevices, softwareEncoder, vaapiCodecOutput, vaapiProbeArgs } from './export-encoder'

afterEach(() => {
  electronMock.app.isPackaged = false
  binaryMocks.hardwareFfmpegCandidates.mockReturnValue([
    '/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg', `${process.cwd()}/dist/ffmpeg-vaapi/ffmpeg`,
    `${process.cwd()}/node_modules/ffmpeg-static/ffmpeg`
  ])
  childMocks.execFile.mockReset()
  fsMocks.readFile.mockReset()
  fsMocks.access.mockReset()
  fsMocks.readdir.mockReset()
  vi.unstubAllEnvs()
})

describe('export encoder', () => {
  it('uses only software encoding when CPU-only testing is requested', async () => {
    vi.stubEnv('otc_CPU_ONLY', '1')
    const encoders = await exportEncoders()
    expect(encoders).toHaveLength(1)
    const encoder = encoders[0]
    expect(encoder).toBeDefined()
    expect(encoder).toMatchObject({
      executable: '/bundled/ffmpeg',
      input: [],
      filterSuffix: '',
      output: softwareEncoder().output
    })
    expect(encoder?.videoLabel('test')).toBe('test')
  })
  it('uses the fast high-quality bounded-thread fallback', () => {
    const encoder = softwareEncoder()
    expect(encoder.executable).toBe('/bundled/ffmpeg')
    expect(encoder.output).toContain('veryfast')
    expect(encoder.output).toContain('16')
    expect(encoder.output.slice(encoder.output.indexOf('-threads'))).toEqual(expect.arrayContaining(['4']))
  })

  it('keeps system-first hardware candidates independent of the software path', () => {
    expect(hardwareFfmpegCandidates()).toEqual([
      '/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg', `${process.cwd()}/dist/ffmpeg-vaapi/ffmpeg`,
      `${process.cwd()}/node_modules/ffmpeg-static/ffmpeg`
    ])
  })

  it('omits the development VAAPI build from packaged candidates', () => {
    electronMock.app.isPackaged = true
    binaryMocks.hardwareFfmpegCandidates.mockReturnValue(['/bundled/ffmpeg', '/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg'])
    expect(hardwareFfmpegCandidates()).toEqual(['/bundled/ffmpeg', '/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg'])
  })

  it('probes VAAPI at an AV1-safe video resolution', () => {
    const args = vaapiProbeArgs('/dev/dri/renderD128', 'av1_vaapi')
    expect(args).toContain('color=size=1280x720:duration=0.04')
    expect(args).toEqual(expect.arrayContaining(['-frames:v', '1']))
  })

  it('uses VAAPI VBR options scaled to codec efficiency and target bitrate', () => {
    expect(vaapiCodecOutput('av1_vaapi')).toEqual([
      '-c:v', 'av1_vaapi', '-rc_mode', 'VBR', '-b:v', '3250k', '-maxrate', '4063k', '-bufsize', '6500k',
      '-async_depth', '8', '-compression_level', '6'
    ])
    expect(vaapiCodecOutput('hevc_vaapi')).toEqual([
      '-c:v', 'hevc_vaapi', '-rc_mode', 'VBR', '-b:v', '3750k', '-maxrate', '4688k', '-bufsize', '7500k'
    ])
    expect(vaapiCodecOutput('h264_vaapi')).toEqual([
      '-c:v', 'h264_vaapi', '-rc_mode', 'VBR', '-b:v', '5000k', '-maxrate', '6250k', '-bufsize', '10000k'
    ])
    expect(vaapiCodecOutput('av1_vaapi', 24_000_000)).toEqual([
      '-c:v', 'av1_vaapi', '-rc_mode', 'VBR', '-b:v', '15600k', '-maxrate', '19500k', '-bufsize', '31200k',
      '-async_depth', '8', '-compression_level', '6'
    ])
    expect(vaapiProbeArgs('/dev/dri/renderD128', 'av1_vaapi')).toEqual(expect.arrayContaining([
      '-rc_mode', 'VBR', '-b:v', '3250k', '-maxrate', '4063k', '-bufsize', '6500k'
    ]))
  })

  it('prefers an Intel discrete GPU, then its iGPU, while retaining every render node', () => {
    expect(rankRenderDevices([
      { path: '/dev/dri/renderD129', vendor: '0x1002\n' },
      { path: '/dev/dri/renderD130', vendor: '0x8086\n', pciSlot: '0000:00:02.0' },
      { path: '/dev/dri/renderD131', vendor: '0x8086\n', pciSlot: '0000:03:00.0' },
      { path: '/dev/dri/renderD128', vendor: '0x10de\n' }
    ]).map((device) => device.path)).toEqual([
      '/dev/dri/renderD131',
      '/dev/dri/renderD130',
      '/dev/dri/renderD128',
      '/dev/dri/renderD129'
    ])
  })

  it('labels a render node only from its exact Intel sysfs identity', async () => {
    fsMocks.readFile.mockImplementation((path: string) =>
      Promise.resolve(path.endsWith('/vendor') ? '0x8086\n' : 'PCI_SLOT_NAME=0000:03:00.0\n'))
    const label = await hardwareLabelForRenderNode('/dev/dri/renderD131')
    expect(label).toBe('dGPU')
    expect(fsMocks.readFile).toHaveBeenNthCalledWith(1, '/sys/class/drm/renderD131/device/vendor', 'utf8')
    expect(fsMocks.readFile).toHaveBeenNthCalledWith(2, '/sys/class/drm/renderD131/device/uevent', 'utf8')

    fsMocks.readFile.mockImplementation((path: string) =>
      Promise.resolve(path.endsWith('/vendor') ? '0x1002\n' : 'PCI_SLOT_NAME=0000:00:02.0\n'))
    expect(await hardwareLabelForRenderNode('/dev/dri/renderD132')).toBeUndefined()
  })

  it('selects only an accessible Intel integrated GPU for decoding', async () => {
    vi.stubEnv('otc_CPU_ONLY', '0')
    fsMocks.readdir.mockResolvedValue([
      { name: 'renderD128', isCharacterDevice: () => true },
      { name: 'renderD129', isCharacterDevice: () => true }
    ])
    fsMocks.readFile.mockImplementation((path: string) => {
      if (path.endsWith('/vendor')) return Promise.resolve('0x8086\n')
      return Promise.resolve(path.includes('renderD128')
        ? 'PCI_SLOT_NAME=0000:00:02.0\n'
        : 'PCI_SLOT_NAME=0000:03:00.0\n')
    })
    fsMocks.access.mockResolvedValue(undefined)
    await expect(integratedDecodeDevice()).resolves.toBe('/dev/dri/renderD128')
    expect(fsMocks.access).toHaveBeenCalledWith('/dev/dri/renderD128', expect.any(Number))
  })

  it.each([false, true])('probes only explicit Intel VAAPI and keeps CPU fallback (failure=%s)', async (failure) => {
    vi.stubEnv('otc_CPU_ONLY', '0')
    fsMocks.readdir.mockResolvedValue([{ name: 'renderD128', isCharacterDevice: () => true }])
    fsMocks.readFile.mockImplementation((path: string) => Promise.resolve(
      path.endsWith('/vendor') ? '0x8086\n' : 'PCI_SLOT_NAME=0000:00:02.0\n'))
    fsMocks.access.mockResolvedValue(undefined)
    childMocks.execFile.mockImplementation((_file: string, _args: string[], _options: object,
      callback: (error: Error | null) => void) => callback(failure ? new Error('unsupported profile') : null))
    await expect(integratedDecodeDevice([{ path: '/input.mp4' }, { path: '/input.mp4' }]))
      .resolves.toBe(failure ? undefined : '/dev/dri/renderD128')
    expect(childMocks.execFile).toHaveBeenCalledTimes(1)
    const args = childMocks.execFile.mock.calls[0]?.[1] as string[]
    expect(args).toEqual(expect.arrayContaining(['-hwaccel', 'vaapi', '-hwaccel_device', '/dev/dri/renderD128']))
    expect(args).not.toContain('auto')
  })

  it('never probes AMD or NVIDIA render nodes for hardware encoding', async () => {
    vi.stubEnv('otc_CPU_ONLY', '0')
    fsMocks.readdir.mockResolvedValue([
      { name: 'renderD130', isCharacterDevice: () => true },
      { name: 'renderD131', isCharacterDevice: () => true }
    ])
    fsMocks.readFile.mockImplementation((path: string) => Promise.resolve(path.endsWith('/vendor')
      ? path.includes('renderD130') ? '0x1002' : '0x10de' : 'PCI_SLOT_NAME=0000:0a:00.0'))
    fsMocks.access.mockResolvedValue(undefined)
    const encoders = await exportEncoders()
    expect(encoders).toHaveLength(1)
    expect(encoders[0]).toMatchObject({ hardwareLabel: 'CPU', output: softwareEncoder().output })
    expect(childMocks.execFile).not.toHaveBeenCalled()
  })

  it('falls back to CPU decoding when the integrated GPU is inaccessible', async () => {
    vi.stubEnv('otc_CPU_ONLY', '0')
    fsMocks.readdir.mockResolvedValue([{ name: 'renderD128', isCharacterDevice: () => true }])
    fsMocks.readFile.mockImplementation((path: string) => Promise.resolve(
      path.endsWith('/vendor') ? '0x8086\n' : 'PCI_SLOT_NAME=0000:00:02.0\n'
    ))
    fsMocks.access.mockRejectedValue(new Error('permission denied'))
    await expect(integratedDecodeDevice()).resolves.toBeUndefined()
    expect(fsMocks.access).toHaveBeenCalledWith('/dev/dri/renderD128', expect.any(Number))
  })

  it('skips integrated GPU discovery in CPU-only mode', async () => {
    vi.stubEnv('otc_CPU_ONLY', '1')
    await expect(integratedDecodeDevice()).resolves.toBeUndefined()
    expect(fsMocks.readdir).not.toHaveBeenCalled()
    expect(fsMocks.access).not.toHaveBeenCalled()
  })

  it('does not select a discrete GPU for CPU-filter decode when no iGPU exists', async () => {
    vi.stubEnv('otc_CPU_ONLY', '0')
    fsMocks.readdir.mockResolvedValue([{ name: 'renderD129', isCharacterDevice: () => true }])
    fsMocks.readFile.mockImplementation((path: string) => Promise.resolve(
      path.endsWith('/vendor') ? '0x8086\n' : 'PCI_SLOT_NAME=0000:03:00.0\n'
    ))
    fsMocks.access.mockResolvedValue(undefined)
    await expect(integratedDecodeDevice()).resolves.toBeUndefined()
  })

  it('memoizes surface decode probes across probeVaapiSurfaceDecode and integratedDecodeDevice', async () => {
    vi.stubEnv('otc_CPU_ONLY', '0')
    fsMocks.readdir.mockResolvedValue([{ name: 'renderD128', isCharacterDevice: () => true }])
    fsMocks.readFile.mockImplementation((path: string) => Promise.resolve(
      path.endsWith('/vendor') ? '0x8086\n' : 'PCI_SLOT_NAME=0000:00:02.0\n'
    ))
    fsMocks.access.mockResolvedValue(undefined)
    childMocks.execFile.mockImplementation((_file: string, _args: string[], _options: object,
      callback: (error: Error | null) => void) => callback(null))

    const { probeVaapiSurfaceDecode } = await import('./export-encoder')
    const source = { path: '/memo-test.mp4', modifiedAt: 1700000001, size: 4096 }
    await expect(integratedDecodeDevice([source])).resolves.toBe('/dev/dri/renderD128')
    await expect(probeVaapiSurfaceDecode('/bundled/ffmpeg', '/dev/dri/renderD128', [source])).resolves.toBe(true)
    expect(childMocks.execFile).toHaveBeenCalledTimes(1)

    await expect(integratedDecodeDevice([{ ...source, modifiedAt: 1700000002 }])).resolves.toBe('/dev/dri/renderD128')
    expect(childMocks.execFile).toHaveBeenCalledTimes(2)

    await expect(integratedDecodeDevice([{ ...source, size: 8192 }])).resolves.toBe('/dev/dri/renderD128')
    expect(childMocks.execFile).toHaveBeenCalledTimes(3)
  })

  it('falls back to CPU decoding when no render devices are available', async () => {
    vi.stubEnv('otc_CPU_ONLY', '0')
    fsMocks.readdir.mockResolvedValue([])
    await expect(integratedDecodeDevice()).resolves.toBeUndefined()
    expect(fsMocks.access).not.toHaveBeenCalled()
  })

  it('discovers working Intel VAAPI encoders ahead of CPU fallback and caches the result', async () => {
    vi.resetModules()
    vi.stubEnv('otc_CPU_ONLY', '0')
    fsMocks.readdir.mockResolvedValue([
      { name: 'renderD128', isCharacterDevice: () => true },
      { name: 'renderD129', isCharacterDevice: () => true }
    ])
    fsMocks.readFile.mockImplementation((path: string) => Promise.resolve(
      path.endsWith('/vendor')
        ? '0x8086\n'
        : path.includes('renderD129') ? 'PCI_SLOT_NAME=0000:03:00.0\n' : 'PCI_SLOT_NAME=0000:00:02.0\n'
    ))
    fsMocks.access.mockImplementation((path: string) =>
      path === '/usr/bin/ffmpeg' ? Promise.reject(new Error('missing')) : Promise.resolve(undefined))
    childMocks.execFile.mockImplementation((_file: string, args: string[], _options: object,
      callback: (error: Error | null) => void) => {
      const codec = args[args.indexOf('-c:v') + 1]
      const device = args[args.indexOf('-vaapi_device') + 1]
      callback(device === '/dev/dri/renderD129' && codec === 'av1_vaapi' ? null : new Error('unsupported'))
    })
    const fresh = await import('./export-encoder')
    const encoders = await fresh.exportEncoders()
    expect(encoders).toHaveLength(2)
    expect(encoders[0]).toMatchObject({
      executable: '/usr/local/bin/ffmpeg',
      devicePath: '/dev/dri/renderD129',
      codec: 'av1_vaapi',
      hardwareLabel: 'dGPU',
      input: ['-init_hw_device', 'vaapi=enc:/dev/dri/renderD129', '-filter_hw_device', 'enc']
    })
    expect(encoders[0]?.videoLabel('ignored')).toBe('hardwarev')
    expect(encoders[1]).toMatchObject({ codec: 'libx264', hardwareLabel: 'CPU' })
    expect(await fresh.hardwareLabelForRenderNode('/dev/dri/invalid')).toBeUndefined()
  })
})
