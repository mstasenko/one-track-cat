import { cat } from './cat'
import { game } from './game'
import { geometric } from './geometric'
import { glitch } from './glitch'
import { light } from './light'
import { liquid } from './liquid'
import { optical } from './optical'
import { paper } from './paper'

export type TransitionFamily = 'optical' | 'light' | 'geometric' | 'liquid' | 'glitch' | 'paper' | 'game' | 'cat'

/** One transition of the shared WebGL2 runner. `glsl` defines `vec4 transition(vec2 uv)` (contract in glsl.ts). */
export interface RunnerTransition {
  readonly id: string
  readonly label: string
  readonly family: TransitionFamily
  readonly glsl: string
}

export const runnerTransitions = [...optical, ...light, ...geometric, ...liquid, ...glitch, ...paper, ...game, ...cat] as const
