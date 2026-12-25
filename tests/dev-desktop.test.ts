import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const script = resolve('scripts/install-dev-desktop.mjs')

const devDesktop = `[Desktop Entry]
Type=Application
Version=1.0
Name=OneTrackCat Dev
Comment=Run the OneTrackCat development build
Icon=OneTrackCat
Exec=/bin/sh "${resolve('scripts/dev-desktop-launch.sh')}"
Path=${resolve('.')}
Terminal=false
Categories=AudioVideo;Video;
StartupNotify=false
StartupWMClass=OneTrackCat
X-OneTrackCat-Development=true
`

function run(dataHome: string): void {
  execFileSync(process.execPath, [script], {
    env: { ...process.env, XDG_DATA_HOME: dataHome },
    stdio: 'pipe'
  })
}

function desktopPath(dataHome: string): string {
  return join(dataHome, 'applications', 'OneTrackCat.desktop')
}

describe('development desktop integration', () => {
  it('preserves an existing packaged desktop entry', () => {
    const dataHome = mkdtempSync(join(tmpdir(), 'otc-dev-desktop-'))
    const packaged = `[Desktop Entry]
Type=Application
Name=OneTrackCat
Exec="/opt/OneTrackCat.AppImage" %F
Icon=OneTrackCat
Terminal=false
Categories=AudioVideo;Video;
StartupWMClass=OneTrackCat
MimeType=video/mp4;video/quicktime;video/x-matroska;video/webm;
`
    mkdirSync(join(dataHome, 'applications'), { recursive: true })
    writeFileSync(desktopPath(dataHome), packaged)

    try {
      run(dataHome)
      run(dataHome)
      expect(readFileSync(desktopPath(dataHome), 'utf8')).toBe(packaged)
    } finally {
      rmSync(dataHome, { recursive: true, force: true })
    }
  })

  it('creates a development entry and permits a second invocation', () => {
    const dataHome = mkdtempSync(join(tmpdir(), 'otc-dev-desktop-'))

    try {
      expect(existsSync(desktopPath(dataHome))).toBe(false)
      run(dataHome)
      run(dataHome)
      expect(readFileSync(desktopPath(dataHome), 'utf8')).toBe(devDesktop)
    } finally {
      rmSync(dataHome, { recursive: true, force: true })
    }
  })

  it.each([[0, 0], [1, 1]])('restarts an earlier session from the launcher (systemd-run exit %i)', (runStatus, exitStatus) => {
    const bin = mkdtempSync(join(tmpdir(), 'otc-dev-launch-'))
    const log = join(bin, 'calls.log')
    // Stand-ins that record their arguments; systemd-run exits with the case's status.
    for (const [name, status] of [['systemctl', 0], ['systemd-run', runStatus], ['notify-send', 0]] as const) {
      writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${log}"\nexit ${status}\n`, { mode: 0o755 })
    }

    try {
      const launched = spawnSync('/bin/sh', [resolve('scripts/dev-desktop-launch.sh')], { env: { ...process.env, PATH: `${bin}:/usr/bin:/bin` } })
      const calls = readFileSync(log, 'utf8').trim().split('\n')
      expect({ status: launched.status, calls: calls.slice(0, 2) }).toEqual({
        status: exitStatus,
        calls: [
          'systemctl --user stop one-track-cat-dev.service',
          'systemd-run --user --collect --quiet --unit=one-track-cat-dev --property=TimeoutStopSec=20s --same-dir /usr/local/bin/npm run dev'
        ]
      })
      expect(calls.slice(2).map((call) => call.split(' ')[0])).toEqual(runStatus === 0 ? [] : ['notify-send'])
    } finally {
      rmSync(bin, { recursive: true, force: true })
    }
  })

  it('updates an existing development entry', () => {
    const dataHome = mkdtempSync(join(tmpdir(), 'otc-dev-desktop-'))
    mkdirSync(join(dataHome, 'applications'), { recursive: true })
    writeFileSync(desktopPath(dataHome), `[Desktop Entry]
Type=Application
Name=OneTrackCat Dev
Exec=/usr/local/bin/npm run dev
Terminal=false
`)

    try {
      run(dataHome)
      expect(readFileSync(desktopPath(dataHome), 'utf8')).toBe(devDesktop)
    } finally {
      rmSync(dataHome, { recursive: true, force: true })
    }
  })
})
