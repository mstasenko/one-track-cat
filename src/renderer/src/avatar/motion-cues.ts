import { accessoryMotions } from './motion-accessories'
import { idleMotions, rows } from './motion-idles'
import { reactionMotions } from './motion-reactions'
import type { MotionRow } from './motions'

const accent = (t: Parameters<typeof rows>[1]) => rows('accent', t)
const phrase = (t: Parameters<typeof rows>[1]) => rows('phraseEnd', t)
const on = (signal: Parameters<typeof rows>[0], t: Parameters<typeof rows>[1]) => rows(signal, t)

// Context rows: each fires on a signal the performance already computes (motion-signals.ts).
// Several rows per signal; the scheduler picks one per event by weight from the seeded hash.
// Amplitudes are sized to be seen: a context row moves an outline or the eyes by at least 4 px in the 410 px avatar box
// of a 1080p export (measured per channel from product renders: bounce needs about 0.65, crane 0.9, breath 1.2, gazeX
// 0.27; pupil stops at its 0.6 limit short of that, so pupil rows add an ear or lid move). Smaller values only make the
// schedule busy while the picture stays still.
export const cueMotions: readonly MotionRow[] = [
  accent('head')('nod-emphasis', 0.45, 'flick', { pitch: 4 }, { weight: 3 }),
  accent('head')('nod-double', 0.7, 'double', { pitch: 3.5 }),
  accent('head')('chin-jut-point', 0.5, 'flick', { crane: 0.35, pitch: -2 }),
  accent('head')('roll-sass-accent', 0.7, 'bell', { roll: 5 }),
  accent('head')('head-tilt-explain', 0.9, 'bell', { roll: 6, yaw: 3 }),
  accent('ears')('ear-flick-stress', 0.35, 'flick', { earR: 0.55 }, { weight: 2 }),
  accent('ears')('ear-swivel-accent', 0.5, 'flick', { earL: 0.35, earR: 0.35 }),
  accent('ears')('beat-ear-pulse', 0.3, 'flick', { earL: 0.25, earR: 0.25 }),
  accent('brow')('brow-pop-accent', 0.4, 'flick', { brow: 0.45 }, { weight: 2 }),
  accent('body')('lean-in-accent', 0.6, 'bell', { crane: 0.9 }),
  accent('body')('bounce-accent', 0.4, 'flick', { bounce: 0.6 }),
  accent('body')('beat-bounce', 0.3, 'flick', { bounce: 0.7 }),
  accent('gaze')('eyes-widen-accent', 0.5, 'flick', { pupil: 0.5, earL: 0.2, earR: 0.2 }),
  accent('gaze')('gaze-to-camera-accent', 0.7, 'hold', { gazeX: -0.08, gazeY: -0.04 }, { weight: 0.25 }),
  accent('whiskers')('whisker-pop-accent', 0.4, 'flick', { ripple: 0.8 }),
  accent('head')('beat-nod', 0.3, 'flick', { pitch: 2.5 }),

  phrase('body')('breath-after-phrase', 1, 'bell', { breath: 1.2 }, { weight: 2 }),
  phrase('head')('nod-phrase-end', 0.6, 'bell', { pitch: 3 }),
  phrase('body')('settle-phrase-end', 0.9, 'bell', { bounce: -0.5, crane: -0.2 }),
  phrase('gaze')('look-away-phrase-end', 0.9, 'hold', { gazeX: 0.3, gazeY: 0.05 }),
  phrase('gaze')('glance-back-phrase-end', 0.7, 'double', { gazeX: 0.3 }),
  phrase('ears')('ear-relax-phrase-end', 0.9, 'bell', { earL: -0.2, earR: -0.2 }),

  on('question', 'head')('tilt-question', 1, 'hold', { roll: 8, earR: 0.25 }, { weight: 2 }),
  on('question', 'ears')('ears-out-question', 0.8, 'bell', { earL: 0.4, earR: 0.4 }),
  on('question', 'brow')('brow-up-question', 0.8, 'hold', { brow: 0.5 }),
  on('question', 'gaze')('gaze-up-question', 0.9, 'hold', { gazeY: -0.25, pitch: -3 }),
  on('question', 'companion')('companion-question-bob', 1, 'wave', { droneY: 15 }, { cycles: 1 }),

  on('cheer', 'body')('cheer-bounce', 0.7, 'double', { bounce: 1.3 }, { weight: 2 }),
  on('cheer', 'ears')('cheer-ears-out', 0.8, 'bell', { earL: 0.5, earR: 0.5 }),
  on('cheer', 'head')('cheer-wiggle', 0.8, 'wave', { roll: 5 }, { cycles: 2 }),
  on('cheer', 'companion')('companion-react-cheer', 1.4, 'wave', { droneY: -20, droneX: 16 }, { cycles: 1 }),

  on('spike', 'lids')('spike-blink', 0.35, 'flick', { blinkL: 0.8, blinkR: 0.8 }),
  on('spike', 'ears')('shout-ears-back', 0.7, 'flick', { earL: -0.5, earR: -0.5 }),
  on('spike', 'body')('spike-flinch', 0.5, 'pop', { crane: -0.8, bounce: 1.2 }),
  on('spike', 'companion')('companion-react-spike', 0.6, 'pop', { droneY: -20, droneZ: -14 }),

  on('restEnd', 'body')('restart-perk', 0.6, 'bell', { bounce: 0.55, crane: 0.3 }),
  on('restEnd', 'body')('restart-breath', 0.7, 'bell', { breath: 1.2 }),
  on('restEnd', 'companion')('companion-undock-speech', 1.2, 'bell', { droneY: -16 }),

  on('lullStart', 'gaze')('lull-look-around', 1.8, 'wave', { gazeX: 0.36 }, { cycles: 1 }),
  on('lullStart', 'ears')('lull-ear-swivel', 1.2, 'bell', { earR: 0.4, earL: -0.1 }),
  on('lullStart', 'body')('lull-breath-deep', 1.6, 'bell', { breath: 1.3 }),
  on('lullStart', 'whiskers')('lull-whisker-sniff', 0.9, 'double', { ripple: 0.9 }),
  on('lullStart', 'companion')('lull-companion-dock', 1.6, 'hold', { droneY: 16, droneX: -10 }),

  on('cut', 'lids')('cut-blink', 0.4, 'bell', { blinkL: 0.9, blinkR: 0.9 }, { weight: 2 }),
  on('cut', 'ears')('cut-ears-out', 0.6, 'flick', { earL: 0.45, earR: 0.45 }),
  on('cut', 'whiskers')('cut-whisker-pop', 0.5, 'flick', { ripple: 0.9 }),
  on('cut', 'head')('cut-double-take', 0.9, 'double', { yaw: 7, gazeX: 0.15 }),
  on('pan', 'ears')('pan-ear-swivel', 0.9, 'bell', { earR: 0.45 }),
  on('pan', 'body')('pan-lean', 1, 'bell', { follow: 6 }),

  on('flash', 'lids')('flash-squint', 0.8, 'hold', { blinkL: 0.6, blinkR: 0.6 }),
  on('flash', 'ears')('flash-ears-back', 0.8, 'flick', { earL: -0.45, earR: -0.45 }),
  on('motion', 'gaze')('motion-track-eyes', 0.9, 'hold', { gazeX: 0.3, pupil: 0.2 }, { weight: 2 }),
  on('motion', 'ears')('motion-ear-turn', 0.7, 'flick', { earR: 0.5 }),
  on('motion', 'whiskers')('motion-whisker-forward', 0.8, 'bell', { ripple: 0.8 }),
  on('motion', 'companion')('motion-companion-dart', 0.8, 'flick', { droneX: 26 }),

  on('happy', 'body')('happy-bounce', 0.9, 'double', { bounce: 1.2 }, { weight: 2 }),
  on('happy', 'ears')('happy-ears-out', 1.2, 'hold', { earL: 0.4, earR: 0.4 }),
  on('happy', 'lids')('happy-squint', 1.2, 'hold', { blinkL: 0.4, blinkR: 0.4 }),
  on('happy', 'head')('happy-sway', 1.6, 'wave', { roll: 5 }, { cycles: 1 }),
  on('happy', 'whiskers')('happy-whisker-fan', 1, 'bell', { ripple: 0.7 }),
  on('happy', 'companion')('companion-happy-loop', 2, 'wave', { droneX: 20, droneY: -14 }, { cycles: 1 }),
  on('angry', 'ears')('angry-ears-pinned', 1.4, 'hold', { earL: -0.6, earR: -0.6 }, { weight: 2 }),
  on('angry', 'brow')('angry-brow-knit', 1.4, 'hold', { brow: -0.4 }),
  on('angry', 'head')('angry-chin-down', 1.2, 'hold', { pitch: 4 }),
  on('angry', 'whiskers')('angry-whisker-tense', 1, 'hold', { ripple: 0.4 }),
  on('sad', 'ears')('sad-ears-droop', 2, 'hold', { earL: -0.4, earR: -0.4 }, { weight: 2 }),
  on('sad', 'head')('sad-head-down', 1.8, 'hold', { pitch: 5 }),
  on('sad', 'gaze')('sad-gaze-down', 1.6, 'hold', { gazeY: 0.25, pitch: 3 }),
  on('sad', 'body')('sad-sigh', 1.8, 'bell', { breath: 1.2 }),
  on('sad', 'companion')('companion-sad-sink', 2, 'hold', { droneY: 22 }),

  on('intro', 'body')('intro-wake', 1.4, 'bell', { bounce: 0.3, breath: 0.45 }),
  on('outro', 'body')('outro-settle', 1.8, 'hold', { bounce: -0.75, breath: 0.5 }),
  on('outro', 'lids')('outro-slow-blink', 1.2, 'bell', { blinkL: 0.95, blinkR: 0.95 }),
  on('swear', 'gaze')('swear-look-away', 1, 'hold', { gazeX: 0.3, gazeY: 0.06 }),
  on('swear', 'companion')('companion-shy-hide', 1.6, 'hold', { droneX: -36, droneZ: -30 })
]

/** Every row the performance schedules: idles, context rows, then accessory rows. */
export const motionCatalogue: readonly MotionRow[] = [...idleMotions, ...cueMotions, ...reactionMotions, ...accessoryMotions]
