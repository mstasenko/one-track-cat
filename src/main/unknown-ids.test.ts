import { describe, expect, it } from 'vitest'
import { defaultAvatarSettings } from '../avatar-types'
import { parseExportRequest, parseSavedSession } from './validation'
import fixture from './renamed-ids-session.json'

type Avatar = Record<string, unknown>
interface Snapshot { overlays: { avatar: Avatar }[] }
interface Session extends Snapshot { history: [Snapshot] }

// Item and lighting ids a newer version might write: one plain, four that are Object.prototype keys.
const unknown = { hat: 'future-top-hat', glasses: 'constructor', neckwear: '__proto__', pet: 'valueOf', lighting: 'toString' }
const custom = { desk: 'gaming', expressionStrength: 1.25, headMotion: 0.5, pawReactivity: 0.75, fluffiness: 1.5, speechMode: 'standard', droneSeed: 7 }
const fallback = { hat: 'none', glasses: 'none', neckwear: 'none', pet: 'none', lighting: defaultAvatarSettings.lighting }

function withAvatar(snapshot: Snapshot, avatar: Avatar): Snapshot {
  const [first, ...rest] = snapshot.overlays
  return { ...snapshot, overlays: [{ ...first, avatar: { ...first?.avatar, ...avatar } }, ...rest] }
}

function session(avatar: Avatar): Session {
  const project = withAvatar(JSON.parse(JSON.stringify(fixture)) as Snapshot, avatar)
  return { ...project, history: [structuredClone(project)] }
}

describe('unknown avatar ids', () => {
  it('loads a saved project with unknown item and lighting ids as none and the default lighting, history included', () => {
    const parsed = parseSavedSession(session({ ...unknown, ...custom })) as unknown as Session
    // A copy: parsing migrates ids in place, and the other cases build on the original fixture.
    const known = parseSavedSession(structuredClone(fixture)) as unknown as Snapshot
    for (const snapshot of [parsed, parsed.history[0]]) {
      expect(snapshot.overlays[0]?.avatar).toEqual({ ...custom, ...fallback })
      // Every other overlay loads exactly as it does without the unknown ids.
      expect(snapshot.overlays.slice(1)).toEqual(known.overlays.slice(1))
    }
  })

  it('falls back in export requests too', () => {
    const request = parseExportRequest({ ...session(unknown), outputPath: '/out.mp4' }) as unknown as Snapshot
    expect(request.overlays[0]?.avatar).toMatchObject(fallback)
  })

  it('still rejects values that are not ids and every other unsupported setting', () => {
    const cases: [Avatar, RegExp][] = [
      [{ hat: 42 }, /Avatar hat/], [{ glasses: null }, /Avatar glasses/], [{ neckwear: ['none'] }, /Avatar neckwear/], [{ pet: 7 }, /Avatar pet/],
      [{ lighting: {} }, /Avatar lighting/], [{ speechMode: 'future-mode' }, /Avatar speech mode/],
      [{ fluffiness: 5 }, /Fur fluffiness/], [{ droneSeed: 1.5 }, /Drone seed/]
    ]
    for (const [avatar, error] of cases) expect(() => parseSavedSession(session(avatar))).toThrow(error)
  })
})
