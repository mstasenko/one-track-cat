import type { AvatarItemId } from './avatar-items'
import type { AvatarLighting } from './avatar-types'
import type { TransitionEffect } from './transitions/registry'

// Ids that were renamed to drop franchise and character names. Saved projects keep their old ids for good:
// the session and export parsers map each old id to its new one, and nothing writes an old id again. This table is the
// only place the old ids appear outside the test fixture; never reuse one of its keys as a new id.
const renamedIds = {
  'wizard-sorting': 'wizard-crooked-hat',
  'stray-b12': 'neon-helper-drone',
  'stray-paperbag': 'alley-paper-bag',
  'stray-momo-hat': 'alley-straw-hat',
  'stray-sentinel': 'neon-patrol-drone',
  'wizard-beanie-gryffindor': 'wizard-club-beanie-red',
  'wizard-beanie-slytherin': 'wizard-club-beanie-green',
  'wizard-beanie-ravenclaw': 'wizard-club-beanie-blue',
  'wizard-beanie-hufflepuff': 'wizard-club-beanie-yellow',
  'wizard-snitch': 'wizard-winged-orb',
  'stray-visor': 'neon-band-visor',
  'stray-doc-goggles': 'alley-workshop-goggles',
  'wizard-spectrespecs': 'wizard-novelty-specs',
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
} as const satisfies Record<string, AvatarItemId | AvatarLighting | TransitionEffect>

/** The current id of a stored value: an old id maps to its new id, anything else comes back unchanged for validation. */
export function currentId(value: unknown): unknown {
  // An own-key test: a stored 'constructor' or '__proto__' must stay an unknown id, not reach Object.prototype.
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(renamedIds, value)
    ? renamedIds[value as keyof typeof renamedIds]
    : value
}
