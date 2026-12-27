import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const mock = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  showSaveDialog: vi.fn()
}))

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/tmp' },
  BrowserWindow: { getAllWindows: () => [] },
  dialog: { showOpenDialog: vi.fn(), showSaveDialog: mock.showSaveDialog },
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => {
      mock.handlers.set(channel, fn)
    }
  }
}))

import { registerAvatarIpc } from './avatar-ipc'
import { SessionPathRegistry } from './path-registry'

function validPng1024(): Uint8Array {
  const bytes = new Uint8Array(40)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  const view = new DataView(bytes.buffer)
  view.setUint32(8, 13)
  view.setUint32(12, 0x49484452)
  view.setUint32(16, 1024)
  view.setUint32(20, 1024)
  return bytes
}

let tempDir = ''
afterEach(async () => {
  mock.handlers.clear()
  mock.showSaveDialog.mockReset()
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true })
    tempDir = ''
  }
})

describe('avatar:save-thumbnail IPC', () => {
  it('validates PNG signature, 1024x1024 dimensions, preset, and writes atomically to chosen path', async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'otc-thumb-ipc-'))
    const directories = { open: tempDir, export: tempDir, media: tempDir }
    const paths = new SessionPathRegistry()
    registerAvatarIpc(directories, paths, () => Promise.reject(new Error('unused')))
    const handler = mock.handlers.get('avatar:save-thumbnail')
    if (!handler) throw new Error('avatar:save-thumbnail handler was not registered')

    await expect(handler({}, new Uint8Array(10), 'shocked')).rejects.toThrow(/size/)
    await expect(handler({}, new Uint8Array(40), 'shocked')).rejects.toThrow(/1024x1024 PNG/)
    await expect(handler({}, validPng1024(), 'bogus')).rejects.toThrow(/preset/)

    const wrongSize = validPng1024()
    new DataView(wrongSize.buffer).setUint32(16, 512)
    await expect(handler({}, wrongSize, 'rage')).rejects.toThrow(/1024x1024 PNG/)

    mock.showSaveDialog.mockResolvedValueOnce({ canceled: true, filePath: undefined })
    await expect(handler({}, validPng1024(), 'smug')).resolves.toBeNull()

    const outNoExt = join(tempDir, 'my-cat')
    mock.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: outNoExt })
    const png = validPng1024()
    const saved = await handler({}, png, 'hyped')
    expect(saved).toBe(`${outNoExt}.png`)
    expect(new Uint8Array(await readFile(`${outNoExt}.png`))).toEqual(png)

    // Omitted preset defaults to shocked and uppercase .PNG is preserved without doubling.
    const upperOut = join(tempDir, 'KEEP.PNG')
    mock.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: upperOut })
    expect(await handler({}, png)).toBe(upperOut)
    expect(mock.showSaveDialog).toHaveBeenLastCalledWith(expect.objectContaining({
      defaultPath: join(tempDir, 'cat-thumbnail-shocked.png')
    }))

    // Overwriting a readable source file is refused even when dialog returns an extensionless path.
    const sourcePng = join(tempDir, 'source.png')
    await writeFile(sourcePng, png)
    await paths.allowRead(sourcePng)
    mock.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: join(tempDir, 'source') })
    await expect(handler({}, png, 'shocked')).rejects.toThrow(/overwrite a source file/)

    // Failed rename (e.g. EISDIR) cleans up the temporary .png.tmp file.
    const dirTarget = join(tempDir, 'blocked.png')
    await mkdir(dirTarget)
    mock.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: dirTarget })
    await expect(handler({}, png, 'rage')).rejects.toThrow()
    expect((await readdir(tempDir)).filter((name) => name.endsWith('.png.tmp'))).toEqual([])
  })
})
