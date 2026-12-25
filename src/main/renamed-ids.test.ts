import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { avatarItems } from '../avatar-items'
import { avatarGlasses, avatarHats, avatarLightingOptions, avatarLightings, avatarNeckwear, avatarPets } from '../avatar-types'
import { transitionEffects } from '../types'
import { transitionChoices } from '../transitions/registry'
import { parseExportRequest, parseSavedSession } from './validation'
import oldProject from './renamed-ids-session.json'

// The ids a saved project from v0.4 and earlier can hold, with the id each one loads as. Written out here, not read
// from the alias table, so that a wrong or missing alias fails the test.
const renamed: Record<string, string> = {
  'wizard-sorting': 'wizard-crooked-hat',
  'stray-b12': 'neon-helper-drone',
  'stray-paperbag': 'alley-paper-bag',
  'stray-momo-hat': 'alley-straw-hat',
  'stray-sentinel': 'neon-patrol-drone',
  'wizard-beanie-gryffindor': 'wizard-club-beanie-red',
  'wizard-beanie-slytherin': 'wizard-club-beanie-green',
  'wizard-beanie-ravenclaw': 'wizard-club-beanie-blue',
  'wizard-beanie-hufflepuff': 'wizard-club-beanie-yellow',
  'wizard-diadem': 'wizard-diadem',
  'wizard-snitch': 'wizard-winged-orb',
  'wizard-round': 'wizard-round',
  'stray-visor': 'neon-band-visor',
  'stray-doc-goggles': 'alley-workshop-goggles',
  'wizard-spectrespecs': 'wizard-novelty-specs',
  'wizard-goggles': 'wizard-goggles',
  'stray-harness': 'alley-harness-pack',
  'stray-defluxor': 'neon-lamp-pack',
  'stray-outsider-scarf': 'alley-pin-bandana',
  'wizard-scarf': 'wizard-club-scarf-red',
  'wizard-scarf-slytherin': 'wizard-club-scarf-green',
  'wizard-scarf-ravenclaw': 'wizard-club-scarf-blue',
  'wizard-scarf-hufflepuff': 'wizard-club-scarf-yellow',
  'wizard-tie': 'wizard-club-tie-red',
  'wizard-tie-slytherin': 'wizard-club-tie-green',
  'wizard-tie-ravenclaw': 'wizard-club-tie-blue',
  'wizard-tie-hufflepuff': 'wizard-club-tie-yellow',
  'stray-slums': 'alley-lights',
  straydigitize: 'pixeldigitize',
  straydefluxor: 'uvburst',
  strayneon: 'alleyneon',
  straysentinel: 'scansweep',
  matrix: 'coderain',
  nyancat: 'rainbowtrail'
}
const retired = Object.keys(renamed).filter((id) => renamed[id] !== id)

interface Snapshot {
  playhead: number
  segments: { transition?: { effect: string } }[]
  overlays: { avatar: Record<string, string> }[]
  videoTransitions: { into: { effect: string }; out: { effect: string } }[]
}

// Every transition and avatar choice of a project in order, so a dropped row fails as well as a wrong id. `load` maps an
// old id as loading does; a pet was a hat until pets got a slot of their own, and such a hat loads as a pet with no hat.
const isPet = (id: string): boolean => id !== 'none' && (avatarPets as readonly string[]).includes(id)
function ids(project: Snapshot, load = (id: string): string => id): string[] {
  return [
    ...project.segments.map((segment) => load(segment.transition?.effect ?? '')),
    ...project.overlays.flatMap(({ avatar }) => {
      const hat = load(avatar.hat ?? '')
      const rest = ['glasses', 'neckwear', 'lighting'].map((key) => load(avatar[key] ?? ''))
      return isPet(hat) ? ['none', hat, ...rest] : [hat, avatar.pet ?? 'none', ...rest]
    }),
    ...project.videoTransitions.flatMap((range) => [load(range.into.effect), load(range.out.effect)])
  ]
}

const oldIds = ids(oldProject as unknown as Snapshot)
const newIds = ids(oldProject as unknown as Snapshot, (id) => renamed[id] ?? id)
// One project with an undo and a redo step; the playheads tell the three apart.
const oldSession = { ...oldProject, history: [{ ...oldProject, playhead: 0 }], future: [{ ...oldProject, playhead: 2 }] }

// Franchise and character names the app must not ship (whole words, any case). 'matrix' is a maths word too, so it is
// checked in ids and labels only.
const banned = new RegExp(`\\b(${[
  'stray', 'b[-/]?12', 'momo', "doc's", 'defluxor', 'sentinel', 'outsider', 'hogwarts', 'gryffindor', 'slytherin', 'ravenclaw',
  'hufflepuff', 'quidditch', 'snitch', 'spectrespecs', "luna'?s", 'harry', 'potter', 'nyan', 'diablo'
].join('|')})\\b`, 'i')
const src = join(__dirname, '..')
// The alias table and the old-project fixture must name the old ids, the two denylist tests the names; the meme
// catalogue is third-party data.
const exempt = new Set([
  'renamed-ids.ts', 'main/renamed-ids-session.json', 'main/renamed-ids.test.ts', 'transitions/registry.test.ts', 'main/imkg-catalog.json'
])

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    return entry.isDirectory() ? sourceFiles(path) : [path]
  })
}

describe('renamed ids', () => {
  it('loads a saved project holding every old id with the new ids, undo and redo included', () => {
    for (const id of Object.keys(renamed)) expect(oldIds).toContain(id)
    const session = parseSavedSession(structuredClone(oldSession))
    const projects = [session, ...session.history ?? [], ...session.future ?? []] as unknown as Snapshot[]
    expect(projects.map((project) => project.playhead)).toEqual([1, 0, 2])
    for (const project of projects) expect(ids(project)).toEqual(newIds)
  })

  it('maps old ids in export requests too', () => {
    const request = parseExportRequest({ ...structuredClone(oldProject), outputPath: '/out.mp4' })
    expect(ids(request as unknown as Snapshot)).toEqual(newIds)
  })

  it('offers only new ids to the pickers, Randomize and validation', () => {
    const current = [...avatarHats, ...avatarGlasses, ...avatarNeckwear, ...avatarPets, ...avatarLightings, ...transitionEffects] as string[]
    for (const id of retired) expect(current).not.toContain(id)
    for (const id of Object.values(renamed)) expect(current).toContain(id)
  })

  it('loads an unknown id (unknown-ids.test.ts) as none and still migrates the old ids beside it', () => {
    const overlay = { ...oldProject.overlays[0], avatar: { ...oldProject.overlays[0]?.avatar, hat: 'future-top-hat' } }
    const session = parseSavedSession({ ...oldProject, overlays: [overlay] })
    expect(session.overlays[0]?.type === 'avatar' && session.overlays[0].avatar).toMatchObject(
      { hat: 'none', glasses: 'wizard-round', neckwear: 'alley-harness-pack', lighting: 'alley-lights' })
  })

  it('keeps franchise names out of ids, labels, groups, file names and source text', () => {
    const shown = [
      ...avatarItems.flatMap((item) => [item.id, item.label, item.group]),
      ...avatarLightingOptions.flatMap((option) => [option.value, option.label]),
      ...transitionChoices.flatMap((choice) => [choice.value, choice.label])
    ]
    for (const text of shown) expect(text).not.toMatch(new RegExp(`${banned.source}|\\bmatrix\\b`, 'i'))
    for (const path of sourceFiles(src)) {
      const name = relative(src, path)
      expect(name).not.toMatch(banned)
      if (!exempt.has(name)) expect(readFileSync(path, 'utf8'), name).not.toMatch(banned)
    }
  })
})

describe('pets worn in the hat slot', () => {
  // Projects saved before pets had a slot of their own wore the pet as their hat.
  const project = (avatar: Record<string, unknown>) => {
    const [first] = oldProject.overlays
    return { ...structuredClone(oldProject), overlays: [{ ...first, avatar: { ...first?.avatar, ...avatar } }] }
  }
  const avatarOf = (session: { overlays: unknown[] }): unknown => (session.overlays[0] as { avatar?: unknown }).avatar

  it('loads a pet hat as that pet with no hat, and saves it back in the new form', () => {
    const session = parseSavedSession(project({ hat: 'alley-sparrow' }))
    expect(avatarOf(session)).toMatchObject({ hat: 'none', pet: 'alley-sparrow', glasses: 'wizard-round', neckwear: 'alley-harness-pack' })
    // The app saves the session it loaded; loading that again changes nothing.
    const saved: unknown = JSON.parse(JSON.stringify(session))
    expect(parseSavedSession(structuredClone(saved))).toEqual(saved)
    expect(avatarOf(parseExportRequest({ ...project({ hat: 'alley-sparrow' }), outputPath: '/out.mp4' }))).toMatchObject({ hat: 'none', pet: 'alley-sparrow' })
  })

  it('loads settings without a pet field with no pet, and keeps a hat and a pet worn together', () => {
    expect(avatarOf(parseSavedSession(project({ hat: 'beanie' })))).toMatchObject({ hat: 'beanie', pet: 'none' })
    expect(avatarOf(parseSavedSession(project({ hat: 'witch', pet: 'alley-sparrow' })))).toMatchObject({ hat: 'witch', pet: 'alley-sparrow' })
    expect(avatarOf(parseSavedSession(project({ hat: 'none', pet: 'neon-jellyfish' })))).toMatchObject({ hat: 'none', pet: 'neon-jellyfish' })
  })
})
