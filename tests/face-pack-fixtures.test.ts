import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

type Fixtures = { directory: string, large: string, small: string } | null
let fixtureDirectory: (defaultDirectory?: string) => Fixtures
let root = ''
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'otc-face-fixtures-'))
  fixtureDirectory = ((await import(pathToFileURL(resolve('scripts/build-face-pack.mjs')).href)) as { fixtureDirectory: typeof fixtureDirectory })
    .fixtureDirectory
})
afterEach(() => {
  delete process.env.otc_FACE_FIXTURE_DIR
  rmSync(root, { recursive: true, force: true })
})

function folder(...files: string[]): string {
  const directory = join(root, 'fixtures'); mkdirSync(directory)
  for (const name of files) writeFileSync(join(directory, name), 'not the pinned image')
  return directory
}

describe('face pack build fixtures', () => {
  it('builds without the known-face check when the default folder is absent or incomplete', () => {
    expect(fixtureDirectory(join(root, 'absent'))).toBeNull()
    // verify:face-pack creates the folder before it downloads and converts the fixtures; a failure there leaves it so.
    const directory = folder()
    expect(fixtureDirectory(directory)).toBeNull()
    writeFileSync(join(directory, 'large.ppm'), 'a partial conversion')
    expect(fixtureDirectory(directory)).toBeNull()
  })

  it('still rejects wrong files in a complete default folder', () => {
    expect(() => fixtureDirectory(folder('large.ppm', 'small.ppm'))).toThrow(/checksum mismatch/)
  })

  it('requires a configured folder to hold both pinned files', () => {
    process.env.otc_FACE_FIXTURE_DIR = folder('small.ppm')
    expect(() => fixtureDirectory(join(root, 'absent'))).toThrow(/missing pinned input/)
    writeFileSync(join(root, 'fixtures/large.ppm'), 'not the pinned image')
    expect(() => fixtureDirectory(join(root, 'absent'))).toThrow(/checksum mismatch/)
  })
})
