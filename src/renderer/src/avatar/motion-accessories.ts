import { rows } from './motion-idles'
import type { MotionRow } from './motions'

const hatIdle = rows('random', 'hat')
const hat = (signal: Parameters<typeof rows>[0]) => rows(signal, 'hat')
const pet = (signal: Parameters<typeof rows>[0]) => rows(signal, 'companion')
const clothIdle = rows('random', 'neckwear')
const cloth = (signal: Parameters<typeof rows>[0]) => rows(signal, 'neckwear')
const glasses = (signal: Parameters<typeof rows>[0]) => rows(signal, 'glasses')
const wings = (signal: Parameters<typeof rows>[0]) => rows(signal, 'wings')

// Accessory rows. Hats move through fit.ts hatFrame (hatTilt degrees, hatBob lift 0..1), ties, bows, scarves and ruffs
// through fit.ts knotFrame and hangingP (clothSway degrees), wings through celestial.ts wingFrame (wingFlap), companions
// through the droneX/Y/Z mount offsets (fit.ts floatingFrame, +-40 / +-30 / +-30 units; a companion is about 100 units
// wide, so rows travel 10-40 units). They pick from their own stream (motions.ts accessoryTargets).
export const accessoryMotions: readonly MotionRow[] = [
  hatIdle('hat-slide-tilt', 2, 'hold', { hatTilt: 4 }),
  hatIdle('hat-wobble', 1.2, 'wave', { hatTilt: 2.5 }, { cycles: 2 }),
  hatIdle('hat-settle', 0.8, 'flick', { hatBob: 0.35 }),
  hatIdle('hat-lift-peek', 1.4, 'bell', { hatBob: 0.45, hatTilt: 1.5 }),
  hat('accent')('hat-bob-nod', 0.45, 'flick', { hatBob: 0.4 }, { weight: 2 }),
  hat('accent')('hat-tilt-flick', 0.5, 'flick', { hatTilt: 3 }),
  hat('spike')('hat-lift-surprise', 0.6, 'flick', { hatBob: 0.9 }),
  hat('cheer')('hat-pop-cheer', 0.7, 'pop', { hatBob: 0.8 }),
  hat('happy')('hat-happy-tilt', 1.6, 'hold', { hatTilt: 6 }),
  hat('sad')('hat-sad-slump', 2, 'hold', { hatTilt: 3, hatBob: -0.2 }),
  hat('pan')('hat-pan-lag', 0.7, 'flick', { hatTilt: 4 }),
  hat('cut')('hat-cut-jolt', 0.5, 'flick', { hatBob: 0.5 }),
  hat('question')('hat-question-tip', 1, 'hold', { hatTilt: 5 }),
  hat('phraseEnd')('hat-phrase-settle', 0.8, 'bell', { hatBob: 0.25 }),
  hat('swear')('hat-swear-pull-down', 1.4, 'hold', { hatBob: -0.3, hatTilt: -2 }),

  pet('accent')('companion-beat-bounce', 0.4, 'flick', { droneY: -12 }),
  pet('phraseEnd')('companion-phrase-drift', 1.4, 'bell', { droneX: -16, droneY: 9 }),
  pet('cut')('companion-cut-startle', 0.6, 'pop', { droneX: 28, droneY: -30, droneZ: 14 }),
  pet('pan')('companion-pan-follow', 1.2, 'bell', { droneX: 28 }),
  pet('flash')('companion-flash-dodge', 0.7, 'flick', { droneX: 26, droneZ: -20 }),
  pet('angry')('companion-angry-shake', 0.9, 'wave', { droneX: 10 }, { cycles: 5 }),
  pet('happy')('companion-happy-spiral', 2.4, 'wave', { droneX: 18, droneZ: 18, droneY: -9 }, { cycles: 2 }),
  pet('lullStart')('companion-lull-wander', 2.6, 'hold', { droneX: 30, droneY: -14 }),
  pet('outro')('companion-outro-wave', 1.6, 'wave', { droneY: -15 }, { cycles: 2 }),

  clothIdle('tie-sway-idle', 2.2, 'wave', { clothSway: 4 }, { cycles: 1 }),
  clothIdle('bow-wiggle', 0.9, 'wave', { clothSway: 5 }, { cycles: 3 }),
  clothIdle('scarf-drift', 2.4, 'hold', { clothSway: 3 }),
  cloth('accent')('tie-swing-bounce', 0.6, 'flick', { clothSway: 5 }),
  cloth('cheer')('bow-wiggle-happy', 0.9, 'wave', { clothSway: 7 }, { cycles: 3 }),
  cloth('spike')('tie-flip', 0.7, 'flick', { clothSway: 10 }),
  cloth('pan')('scarf-lag-pan', 0.9, 'flick', { clothSway: 8 }),
  cloth('cut')('tie-jolt-cut', 0.6, 'flick', { clothSway: 6 }),
  cloth('happy')('bow-bounce-happy', 0.8, 'double', { clothSway: 6 }),
  cloth('sad')('tie-hang-sad', 2, 'hold', { clothSway: -3 }),
  cloth('phraseEnd')('tie-settle-phrase', 0.9, 'bell', { clothSway: 3 }),
  cloth('lullStart')('scarf-breeze', 2, 'wave', { clothSway: 3 }, { cycles: 2 }),

  // Wings (back pieces in the neckwear slot) beat through their own channel and target: only 4 of the neckwear items
  // are wings, so their rows pick from a stream of their own (motions.ts) and never take a beat from a tie or scarf.
  rows('random', 'wings')('wing-breathe', 3.2, 'wave', { wingFlap: 0.3 }, { cycles: 1 }),
  wings('spike')('wing-flare', 0.7, 'flick', { wingFlap: 1.2 }),
  wings('cheer')('wing-flap-cheer', 0.9, 'wave', { wingFlap: 0.9 }, { cycles: 2 }),
  wings('happy')('wing-flap-happy', 1.2, 'wave', { wingFlap: 0.7 }, { cycles: 2 }),
  wings('sad')('wing-droop', 2, 'hold', { wingFlap: -0.6 }),

  // A glint sweeps across worn lenses (lenses.ts) and back when the light or the shot changes, at most every 6 s per
  // signal: half of all cuts glinted before.
  ...(['flash', 'cut', 'pan'] as const).map((s) => glasses(s)(`glasses-glint-${s}`, 0.8, 'bell', { glint: 1 }, { cooldown: 6 }))
]
