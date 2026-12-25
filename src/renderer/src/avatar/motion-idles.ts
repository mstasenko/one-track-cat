import type { MotionChannel, MotionRow, MotionShape, MotionSignal, MotionTarget } from './motions'

type Moves = Partial<Record<MotionChannel, number>>

/** Row builder: one call per catalogue row keeps the tables readable. */
export const rows = (trigger: MotionSignal, target: MotionTarget) =>
  (id: string, duration: number, shape: MotionShape, moves: Moves, extra: Partial<MotionRow> = {}): MotionRow =>
    ({ id, target, trigger, weight: 1, duration, shape, moves, ...extra })

const ears = rows('random', 'ears')
const lids = rows('random', 'lids')
const gaze = rows('random', 'gaze')
const head = rows('random', 'head')
const body = rows('random', 'body')
const whiskers = rows('random', 'whiskers')
const brow = rows('random', 'brow')
const companion = rows('random', 'companion')

// Side +1 rows; the scheduler mirrors them at random, so "-l/-r" pairs of the catalogue are one row here.
// Units: ears + swivel the tip out (radar), - pin it back (both lower the tip; furnishings.ts sculptEars); yaw, pitch
// (+ chin down), roll in degrees; crane + forward; bounce + up.
// Breath idles keep a quarter of their weight: at their amplitudes nothing visible moves at product size, so a lull
// slot spent on them is a slot without motion. (Whisker and brow idles are back at full weight since ripple bolds the
// whiskers in furnishings.ts and brow slants the upper lids in character.ts.)
export const idleMotions: readonly MotionRow[] = [
  ears('ear-flick', 0.35, 'flick', { earR: 0.75 }, { weight: 3 }),
  ears('ear-double-flick', 0.6, 'double', { earR: 0.7 }, { weight: 2 }),
  ears('ear-swivel-out', 1.1, 'bell', { earR: 0.45, earL: 0.2 }),
  ears('ear-swivel-back', 1, 'bell', { earR: -0.5 }),
  ears('ears-radar-out', 0.9, 'bell', { earL: 0.55, earR: 0.55 }),
  ears('ear-relax-both', 1.6, 'hold', { earL: -0.3, earR: -0.3 }),
  ears('ear-twitch-tip', 0.25, 'flick', { earR: 0.35 }, { weight: 2 }),
  ears('ear-alternate', 1.2, 'wave', { earL: 0.4, earR: -0.4 }, { cycles: 1.5 }),
  ears('ear-airplane-brief', 1.1, 'hold', { earL: -0.6, earR: -0.6 }),
  ears('ear-listen', 1.4, 'hold', { earR: 0.6, earL: -0.15 }),
  ears('ear-lazy-droop', 1.8, 'hold', { earR: -0.35 }),
  ears('ear-shake', 0.5, 'wave', { earL: 0.35, earR: 0.35 }, { cycles: 3 }),
  ears('ears-slow-swivel-out', 1.5, 'bell', { earL: 0.4, earR: 0.4 }),
  ears('ear-flutter', 0.6, 'wave', { earR: 0.3 }, { cycles: 4 }),
  ears('ear-scan-sweep', 1.6, 'wave', { earL: 0.35, earR: 0.35 }, { cycles: 1 }),
  ears('ear-one-back', 1.2, 'hold', { earL: -0.55 }),
  ears('ear-asym-hold', 1.5, 'hold', { earL: 0.3, earR: -0.3 }),
  ears('ear-bat-out', 1.2, 'hold', { earL: -0.25, earR: -0.25 }),
  ears('ear-nudge', 0.45, 'bell', { earR: 0.3 }),
  ears('ear-micro-twitch', 0.2, 'flick', { earL: 0.2 }, { weight: 2 }),
  ears('ear-settle', 0.9, 'double', { earL: -0.25, earR: -0.25 }),
  ears('ear-dip-rise', 1, 'wave', { earR: -0.4 }, { cycles: 1 }),

  lids('blink-double', 0.5, 'double', { blinkL: 1, blinkR: 1 }, { weight: 2 }),
  lids('blink-slow-half', 1.1, 'bell', { blinkL: 0.55, blinkR: 0.55 }),
  lids('blink-flutter', 0.6, 'wave', { blinkL: 0.6, blinkR: 0.6 }, { cycles: 3 }),
  lids('wink', 0.5, 'bell', { blinkR: 1, earR: 0.15 }),
  lids('squint-content', 1.6, 'hold', { blinkL: 0.45, blinkR: 0.45 }, { weight: 2 }),
  lids('lids-heavy', 2, 'hold', { blinkL: 0.35, blinkR: 0.35 }),
  lids('eyes-wide-brief', 0.7, 'bell', { pupil: 0.3, brow: 0.3 }),

  gaze('glance-side', 0.8, 'hold', { gazeX: 0.3 }, { weight: 3 }),
  gaze('glance-up', 0.8, 'hold', { gazeY: -0.15 }),
  gaze('glance-down', 0.8, 'hold', { gazeY: 0.15 }),
  gaze('look-around-sweep', 1.8, 'wave', { gazeX: 0.36 }, { cycles: 1 }),
  gaze('look-around-triple', 2.4, 'wave', { gazeX: 0.32 }, { cycles: 1.5 }),
  gaze('side-eye', 1.3, 'hold', { gazeX: 0.32, blinkL: 0.25, blinkR: 0.25 }),
  gaze('gaze-drift', 2.2, 'bell', { gazeX: 0.15, gazeY: 0.06 }),
  gaze('gaze-up-think', 1.6, 'hold', { gazeX: 0.12, gazeY: -0.18 }),
  gaze('gaze-wander', 2.6, 'wave', { gazeX: 0.2, gazeY: 0.05 }, { cycles: 2 }),
  gaze('pupil-dilate', 1.2, 'bell', { pupil: 0.55 }),
  gaze('pupil-pinpoint', 1.2, 'bell', { pupil: -0.5 }),
  gaze('eye-roll-small', 0.9, 'wave', { gazeY: -0.15, gazeX: 0.12 }, { cycles: 0.5 }),
  gaze('glance-at-desk', 1, 'hold', { gazeY: 0.22, gazeX: -0.05 }),
  gaze('glance-at-companion', 1, 'hold', { gazeX: 0.3, gazeY: -0.1 }),
  gaze('gaze-follow-fly', 1.8, 'wave', { gazeX: 0.22, gazeY: -0.1 }, { cycles: 2 }),
  gaze('focus-far', 1.4, 'hold', { pupil: -0.15, gazeY: -0.05 }),
  gaze('eye-dart', 0.4, 'double', { gazeX: 0.3 }),

  head('head-tilt', 1.4, 'hold', { roll: 9, earR: 0.15 }, { weight: 3 }),
  head('head-bob-small', 0.6, 'bell', { pitch: 3 }),
  head('chin-lift', 1.2, 'hold', { pitch: -5 }),
  head('chin-tuck', 1.1, 'hold', { pitch: 4 }),
  head('neck-crane-peek', 1.2, 'bell', { crane: 0.9, pupil: 0.2 }),
  head('slow-nod', 1.4, 'bell', { pitch: 5 }),
  head('head-shake-tiny', 0.8, 'wave', { yaw: 4 }, { cycles: 2 }),
  head('head-roll-loose', 2, 'wave', { roll: 5, pitch: 2 }, { cycles: 1 }),
  head('look-up-ceiling', 1.5, 'hold', { pitch: -6, gazeY: -0.12 }),
  head('nuzzle-side', 1.3, 'bell', { roll: 7, yaw: 4, blinkL: 0.4, blinkR: 0.4 }),
  head('chin-scratch-tilt', 1.6, 'hold', { pitch: -4, roll: 5, blinkL: 0.5, blinkR: 0.5 }),
  head('head-figure-eight', 2.4, 'wave', { yaw: 3, roll: 3 }, { cycles: 2 }),
  head('doze-nod', 1.8, 'hold', { pitch: 5, blinkL: 0.8, blinkR: 0.8 }),
  head('stretch-neck-side', 1.8, 'hold', { roll: 11, crane: -0.15 }),
  head('turn-glance', 1.2, 'hold', { yaw: 8, gazeX: 0.12 }),

  body('breath-deep', 2.2, 'bell', { breath: 0.8 }, { weight: 0.5 }),
  body('breath-sigh', 1.8, 'bell', { breath: 0.6, pitch: 2, earL: -0.15, earR: -0.15 }, { weight: 0.25 }),
  body('breath-quick-sniff', 0.6, 'double', { breath: 0.3, ripple: 0.8 }),
  body('shoulder-shrug', 0.9, 'bell', { bounce: 0.6, breath: 0.2 }),
  body('settle-down', 1.4, 'hold', { bounce: -0.6, breath: -0.2 }),
  body('perk-up', 1, 'bell', { bounce: 0.5, earL: 0.25, earR: 0.25 }),
  body('lean-forward', 1.6, 'hold', { crane: 0.9 }),
  body('lean-back', 1.6, 'hold', { crane: -0.8 }),
  body('stretch-up', 2.6, 'hold', { crane: -0.3, breath: 0.7, pitch: -4, blinkL: 0.6, blinkR: 0.6 }),
  body('groom-shake', 0.9, 'wave', { yaw: 6, earL: -0.3, earR: -0.3, ripple: 1 }, { cycles: 3 }),
  body('wobble', 1.2, 'wave', { roll: 3, bounce: 0.15 }, { cycles: 2 }),
  body('bounce-content', 0.8, 'double', { bounce: 0.6 }),
  body('rock-gentle', 2.6, 'wave', { follow: 6 }, { cycles: 1.5 }),
  body('hiccup', 0.35, 'flick', { bounce: 0.5, blinkL: 0.5, blinkR: 0.5 }),
  body('shiver', 0.7, 'wave', { follow: 2, ripple: 0.6 }, { cycles: 5 }),
  body('sway-side', 2.2, 'wave', { follow: 5, roll: 2 }, { cycles: 1 }),
  body('doze-wake', 0.7, 'flick', { bounce: 0.4, pupil: 0.25, earL: 0.3, earR: 0.3 }),

  whiskers('whisker-quiver', 0.8, 'wave', { ripple: 0.9 }, { cycles: 3, weight: 2 }),
  whiskers('whisker-sniff-pulse', 1, 'double', { ripple: 1 }),
  whiskers('whisker-forward', 1.2, 'hold', { ripple: 0.6 }),
  whiskers('whisker-flutter', 0.6, 'wave', { ripple: 1.1 }, { cycles: 5 }),
  whiskers('whisker-pulse-double', 0.7, 'double', { ripple: 0.8 }),
  whiskers('whisker-sweep', 1.4, 'bell', { ripple: 0.7 }),

  brow('brow-raise-quick', 0.5, 'flick', { brow: 0.5 }),
  brow('brow-knit', 1.2, 'hold', { brow: -0.4 }),
  brow('brow-wiggle', 0.8, 'wave', { brow: 0.4 }, { cycles: 2 }),
  brow('brow-think', 1.6, 'hold', { brow: 0.4, gazeY: -0.08 }),
  brow('whisker-brow-curious', 1.4, 'hold', { curious: 0.45, ripple: 0.5 }),

  companion('companion-bob', 1.6, 'wave', { droneY: 14 }, { cycles: 1, weight: 2 }),
  companion('companion-drift', 2.4, 'hold', { droneX: 20 }),
  companion('companion-dip', 1, 'bell', { droneY: 18 }),
  companion('companion-rise', 1.2, 'bell', { droneY: -20 }),
  companion('companion-orbit-small', 2.8, 'wave', { droneX: 18, droneZ: 18 }, { cycles: 1 }),
  companion('companion-figure-eight', 3.2, 'wave', { droneX: 22, droneY: 11 }, { cycles: 2 }),
  companion('companion-hover-wobble', 1.2, 'wave', { droneX: 9 }, { cycles: 4 }),
  companion('companion-peek', 1.6, 'hold', { droneX: -26, droneZ: 16 })
]
