import { rows } from './motion-idles'
import type { MotionRow } from './motions'

type Signal = Parameters<typeof rows>[0]
const on = (signal: Signal, target: Parameters<typeof rows>[1]) => rows(signal, target)

// Second set of context rows (catalogue groups 3.5-3.9 and 3.12): more choices per signal and target, so a long
// take does not repeat the same answer to every accent, emotion, pause, cut or click.
export const reactionMotions: readonly MotionRow[] = [
  on('accent', 'head')('nod-deep', 0.7, 'bell', { pitch: 6 }),
  on('accent', 'mood')('sass-flash', 0.6, 'flick', { sass: 0.65 }),
  on('phraseEnd', 'head')('chin-up-proud', 1, 'hold', { pitch: -3 }),
  on('phraseEnd', 'brow')('brow-relax-phrase', 0.8, 'bell', { brow: -0.3 }),
  on('phraseEnd', 'lids')('blink-phrase-end', 0.35, 'bell', { blinkL: 0.9, blinkR: 0.9 }),
  on('question', 'body')('crane-question', 1, 'hold', { crane: 0.95 }),
  on('question', 'whiskers')('whisker-question', 0.8, 'bell', { ripple: 0.6 }),
  on('question', 'mood')('curious-question', 1, 'hold', { curious: 0.7, earL: 0.25, earR: 0.25 }),
  on('cheer', 'gaze')('cheer-eyes-wide', 0.6, 'flick', { pupil: 0.55, earL: 0.25, earR: 0.25 }),
  on('cheer', 'whiskers')('cheer-whisker-fan', 0.8, 'bell', { ripple: 1 }),
  on('cheer', 'mood')('cheer-hype', 0.8, 'bell', { hype: 0.4 }),
  on('spike', 'gaze')('spike-wide-eyes', 0.5, 'flick', { pupil: 0.6, earL: 0.3, earR: 0.3 }),
  on('spike', 'head')('spike-recoil', 0.6, 'pop', { pitch: -4 }),
  on('restEnd', 'ears')('restart-ear-swivel', 0.5, 'flick', { earL: 0.3, earR: 0.3 }),
  on('restEnd', 'gaze')('restart-look-lens', 0.7, 'hold', { gazeX: -0.06 }, { weight: 0.25 }),

  on('happy', 'brow')('happy-brow-lift', 1.2, 'hold', { brow: 0.5 }),
  on('happy', 'head')('happy-nod', 0.8, 'double', { pitch: 3 }),
  on('happy', 'body')('happy-crane', 1, 'bell', { crane: 0.95 }),
  on('happy', 'mood')('happy-glow', 1.4, 'hold', { hype: 0.35 }),
  on('angry', 'head')('angry-shake', 1, 'wave', { yaw: 4 }, { cycles: 3 }),
  on('angry', 'gaze')('angry-stare', 1.4, 'hold', { pupil: -0.45, blinkL: 0.35, blinkR: 0.35 }),
  on('angry', 'body')('angry-huff', 0.8, 'flick', { breath: 1.2 }),
  on('angry', 'mood')('angry-sass', 1.4, 'hold', { sass: 0.7 }),
  on('angry', 'lids')('angry-squint', 1.4, 'hold', { blinkL: 0.3, blinkR: 0.3 }),
  on('sad', 'lids')('sad-slow-blink', 1.2, 'bell', { blinkL: 0.8, blinkR: 0.8 }),
  on('sad', 'brow')('worry-brow', 1.6, 'hold', { brow: 0.5 }),
  on('sad', 'head')('sad-tilt', 1.8, 'hold', { roll: 6 }),

  on('lullStart', 'lids')('lull-slow-blink-pair', 1.4, 'double', { blinkL: 0.9, blinkR: 0.9 }),
  on('lullStart', 'head')('lull-head-rest', 2.4, 'hold', { pitch: 3, roll: 4 }),
  on('lullStart', 'head')('lull-tilt-wonder', 1.6, 'hold', { roll: 7 }),
  on('lullStart', 'brow')('lull-brow-think', 1.6, 'hold', { brow: 0.4 }),
  on('lullStart', 'mood')('lull-curious', 1.6, 'hold', { curious: 0.7, earL: 0.25, earR: 0.25 }),
  on('lullStart', 'gaze')('lull-glance-camera', 1, 'hold', { gazeX: -0.08 }, { weight: 0.25 }),

  on('cut', 'gaze')('cut-glance', 0.7, 'hold', { gazeX: 0.3 }),
  on('cut', 'body')('cut-crane', 0.8, 'bell', { crane: 0.9 }),
  on('cut', 'brow')('cut-brow-up', 0.6, 'flick', { brow: 0.5 }),
  on('pan', 'gaze')('pan-follow-eyes', 1, 'hold', { gazeX: 0.3 }),
  on('pan', 'whiskers')('pan-whisker', 0.7, 'bell', { ripple: 0.5 }),
  on('pan', 'head')('pan-tilt', 1, 'bell', { roll: 5 }),
  on('flash', 'body')('flash-flinch', 0.5, 'pop', { crane: -0.9 }),
  on('flash', 'gaze')('flash-pupils', 0.9, 'hold', { pupil: -0.5, blinkL: 0.3, blinkR: 0.3 }),
  on('flash', 'brow')('flash-brow-knit', 0.8, 'hold', { brow: -0.45 }),
  on('motion', 'body')('motion-crane-peek', 1, 'bell', { crane: 0.95 }),
  on('motion', 'head')('motion-head-follow', 1, 'hold', { yaw: 6 }),
  on('motion', 'mood')('motion-curious', 1, 'bell', { curious: 0.7, earL: 0.25, earR: 0.25 }),
  on('swear', 'ears')('swear-ears-back', 1, 'hold', { earL: -0.4, earR: -0.4 }),
  on('swear', 'lids')('swear-squeeze', 0.6, 'bell', { blinkL: 0.6, blinkR: 0.6 }),

  on('click', 'ears')('click-ear-flick', 0.3, 'flick', { earR: 0.4 }),
  on('click', 'lids')('click-blink', 0.3, 'bell', { blinkL: 0.7, blinkR: 0.7 }),
  on('click', 'whiskers')('click-whisker-twitch', 0.4, 'flick', { ripple: 0.6 }),
  on('click', 'companion')('click-companion-hop', 0.5, 'flick', { droneY: -14 }),
  on('click', 'hat')('click-hat-bob', 0.4, 'flick', { hatBob: 0.3 }),

  // Paw gestures, at a desk only (speech.ts drops them without one) and from their own pick stream (motions.ts):
  // pawL / pawR lift a paw clear of the board (desk.ts paws). A negative amplitude on a wave row lifts that paw on the
  // other half-cycle (the channel stops at 0), so the two paws take turns.
  on('intro', 'paws')('paw-wave-hello', 1.6, 'hold', { pawR: 1, pawWave: 1 }),
  on('outro', 'paws')('paw-wave-bye', 1.6, 'hold', { pawR: 1, pawWave: 1 }),
  on('cheer', 'paws')('paws-up-cheer', 1, 'double', { pawL: 1, pawR: 1 }),
  on('angry', 'paws')('keyboard-mash', 1.2, 'wave', { pawR: 0.45, pawL: -0.45 }, { cycles: 5 }),
  on('lullStart', 'paws')('paw-knead', 2.4, 'wave', { pawR: 0.25, pawL: -0.25 }, { cycles: 2 }),
  on('sad', 'paws')('sad-paw-lift', 1.8, 'hold', { pawR: 1 })
]
