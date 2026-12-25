import { runnerTransitions, type RunnerTransition } from './catalog'

export type { RunnerTransition, TransitionFamily } from './catalog'

/**
 * Effects that keep their own FFmpeg filter graph in export (src/*-transitions.ts, xfade, the native fades).
 * Their ids are stored in project files, so they stay valid even when an effect moves to the runner.
 */
const legacyTransitionIds = [
  'fade', 'dissolve', 'fadewhite', 'fadeblack',
  'glitch', 'cyberglitch', 'cyberscan', 'holowipe', 'datamosh',
  'pixeldigitize', 'uvburst', 'alleyneon', 'scansweep',
  'coderain', 'pullout', 'vortex', 'ripple', 'shockwave', 'hexshatter',
  'rainbowtrail', 'catlaser', 'catclaw', 'cateye', 'catpaw', 'cathead', 'catpounce',
  'wipeleft', 'wiperight', 'slideleft', 'slideright', 'slideup',
  'diagtl', 'radial', 'circleopen', 'vertopen', 'horzopen',
  'zoomin', 'squeezeh', 'squeezev', 'pixelize', 'hblur', 'spin'
] as const

export type LegacyTransitionEffect = typeof legacyTransitionIds[number]

/** Picker order of the legacy effects. */
const legacyLabels: Record<LegacyTransitionEffect, string> = {
  fade: 'Fade',
  dissolve: 'Soft dissolve',
  fadewhite: 'Flash white',
  fadeblack: 'Dip to black',
  glitch: 'RGB Glitch',
  cyberglitch: 'Cyberpunk glitch',
  cyberscan: 'Cyber laser scan',
  holowipe: 'Hologram dissolve',
  datamosh: 'Neon warp',
  pixeldigitize: 'Pixel digitize',
  uvburst: 'UV burst',
  alleyneon: 'Alley neon',
  scansweep: 'Scan sweep',
  coderain: 'Code rain',
  pullout: 'Pull out',
  zoomin: 'Zoom in',
  vortex: 'Vortex swirl',
  ripple: 'Liquid ripple',
  shockwave: 'Shockwave ring',
  hexshatter: 'Block shatter',
  rainbowtrail: 'Rainbow trail',
  catlaser: 'Cat laser eyes',
  catclaw: 'Cat claw swipe',
  cateye: 'Cat eye',
  catpaw: 'Cat paw stamp',
  cathead: 'Neon cat',
  catpounce: 'Cat pounce',
  wipeleft: 'Wipe left',
  wiperight: 'Wipe right',
  slideleft: 'Slide left',
  slideright: 'Slide right',
  slideup: 'Slide up',
  diagtl: 'Diagonal slash',
  radial: 'Clock wipe',
  circleopen: 'Circle reveal',
  vertopen: 'Curtain open',
  horzopen: 'Cinema open',
  squeezeh: 'Squeeze horizontal',
  squeezev: 'Squeeze vertical',
  pixelize: 'Pixelate',
  spin: 'Spin',
  hblur: 'Blur'
}

export type RunnerTransitionEffect = typeof runnerTransitions[number]['id']
export type TransitionEffect = LegacyTransitionEffect | RunnerTransitionEffect

/** Effects that Intro and Outro accept: they are drawn against black by the legacy range graph. */
export const legacyTransitionEffects: readonly LegacyTransitionEffect[] = legacyTransitionIds
export const transitionEffects: readonly TransitionEffect[] = [...legacyTransitionIds, ...runnerTransitions.map((entry) => entry.id)]

/** Intro and Outro picker rows: the legacy effects in their familiar order. */
export const legacyTransitionChoices: readonly { value: LegacyTransitionEffect; label: string }[] =
  Object.entries(legacyLabels).map(([value, label]) => ({ value: value as LegacyTransitionEffect, label }))

/** Join picker rows: the legacy effects, then the runner catalog by family. */
export const transitionChoices: readonly { value: TransitionEffect; label: string }[] = [
  ...legacyTransitionChoices,
  ...runnerTransitions.map((entry) => ({ value: entry.id, label: entry.label }))
]

const labels = new Map<string, string>(transitionChoices.map((choice) => [choice.value, choice.label]))
const runners = new Map<string, RunnerTransition>(runnerTransitions.map((entry) => [entry.id, entry]))

export function transitionLabel(effect: TransitionEffect | 'none'): string {
  return effect === 'none' ? 'None' : labels.get(effect) ?? effect
}

/** True for effects drawn by the shared WebGL2 runner, in preview and export alike. */
export function isRunnerTransition(effect: string | undefined): effect is RunnerTransitionEffect {
  return effect !== undefined && runners.has(effect)
}

export function runnerTransition(effect: RunnerTransitionEffect): RunnerTransition {
  const entry = runners.get(effect)
  if (!entry) throw new Error(`Unknown transition ${effect}`)
  return entry
}

/**
 * Progress of the exported frame on screen at `progress` of a join. Export draws frame k of the join's n frames at k / n,
 * n = round(duration * fps), so a paused preview quantised this way shows exactly an exported frame.
 */
export function frameProgress(progress: number, duration: number, fps: number | undefined): number {
  if (!fps || !(duration > 0)) return progress
  // As the export graph snaps a join: joinHandleFrames in segment-time.ts.
  const frames = Math.max(1, Math.round(duration * fps))
  return Math.min(1, Math.floor(progress * frames + 1e-6) / frames)
}
