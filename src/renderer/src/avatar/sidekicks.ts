import type { ItemDrawers } from './types'
import { lanternBug } from './pets/lantern-bug'
import { paperPlane } from './pets/paper-plane'
import { wisp } from './pets/wisp'

// Pets of the alley, neon and school themes, worn in the pet slot: they float at the shared anchor beside the head,
// join flybys and the screen roam, and carry their own light when dark.

export const sidekickItems = {
  'alley-paper-plane': { draw: paperPlane },
  'neon-lantern-bug': { draw: lanternBug },
  'school-wisp': { draw: wisp }
} satisfies ItemDrawers
