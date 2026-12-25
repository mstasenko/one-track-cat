import type { AvatarMotionFrame } from '@shared/types'
import { AVATAR_FLASH_DIFF } from '@shared/avatar-types'
import { elem, min, max, sat, mix, smooth, bell, profile } from './mesh'
import type { ReactionCue, TurnEvent } from './direction'
import type { GameControlPose } from './types'

interface ControlState {
  x: number
  y: number
  phase: number
  focus: number
  activity: number
  click: number
  dx: number
  dy: number
}

export interface MotionTrackInput {
  fps: number
  width?: number
  frames: readonly Pick<AvatarMotionFrame, 'dx' | 'dy' | 'localX' | 'localY' | 'action' | 'diff' | 'confidence' | 'cut'>[]
}

export interface GameController {
  (t: number): GameControlPose
  events: TurnEvent[]
  reactions: ReactionCue[]
}

// The constants below are tuned at 25 motion frames per second, one per 40 ms. Spans over two minutes have fewer
// frames, each the 40 ms pair flow scaled to one motion frame of travel (avatar-motion.ts): read travel per 40 ms and
// integrate on the same 25 Hz clock, holding each frame for its steps.
const CONTROL_RATE = 25

const neutralGamePose: GameControlPose = {
  mouseX: 0, mouseY: 0, bank: 0, click: 0, action: 0, focus: 0,
  key: 0, nextKey: 1, reach: 0, press: 0, lift: 0
}

// Require a sharp onset and a sustained, unambiguous camera match. Measure
// horizontal speed in screen widths per second, independently of local flow.
export function cameraEvents(track: MotionTrackInput): TurnEvent[] {
  const { fps, frames } = track
  const width = track.width ?? 96
  if (fps <= 0 || width <= 0 || frames.length < 3) return []
  const events: TurnEvent[] = []
  const speed = (f: MotionTrackInput['frames'][number]): number => f.dx * fps / width
  const matched = (f: MotionTrackInput['frames'][number], sign: number): boolean =>
    !f.cut && f.confidence >= 0.88 && f.diff >= 8 && speed(f) * sign >= 1.35 && Math.abs(f.dy) < Math.abs(f.dx) * 0.6
  for (let i = 1; i < frames.length - 1; i += 1) {
    const a = frames[i - 1]
    const b = frames[i]
    const c = frames[i + 1]
    if (!a || !b || !c) continue
    if (b.cut) {
      if (b.diff >= 40 && b.confidence < 0.25 && a.confidence > 0.8 && c.confidence > 0.8 && !a.cut && !c.cut) {
        events.push({ time: (i + 1) / fps, kind: 'cut', yaw: 60 * Math.sign(c.dx || a.dx || 1) })
      }
      continue
    }
    if (!(Math.abs(speed(a)) < 0.45 && !a.cut)) continue
    const sign = Math.sign(b.dx)
    if (!sign || !matched(b, sign) || !matched(c, sign)) continue
    const d = frames[i + 2]
    const peak = Math.min(Math.abs(speed(b)), Math.abs(speed(c)))
    const full = Boolean(d && matched(d, sign) && [b, c, d].every((f) => f.confidence >= 0.96 && speed(f) * sign >= 2.05))
    const yaw = full ? 90 : 65 + 20 * smooth(1.35, 2.05, peak)
    events.push({ time: (i + (full ? 2 : 1)) / fps, kind: 'pan', yaw: sign * yaw })
  }
  return events
}

// A flash can startle even if it immediately reverses; keep cues separate from turns.
export function screenReactions(track: MotionTrackInput): ReactionCue[] {
  const { fps, frames } = track
  if (fps <= 0 || frames.length === 0) return []
  const cues: ReactionCue[] = []
  const perStep = fps / CONTROL_RATE
  let calm = 0
  let tracking = 0
  for (const [i, f] of frames.entries()) {
    const time = i / fps
    const side = Math.sign(f.localX || 0)
    const localX = f.localX * perStep
    const still = !f.cut && f.action < 0.25 && Math.abs(f.dx * perStep) < 0.25
    if (calm >= 0.44 * fps) {
      if (f.diff >= AVATAR_FLASH_DIFF || (f.cut && f.diff >= 48)) {
        cues.push({ time, kind: 'startle', source: 'flash' })
      } else if (!f.cut && f.action > 0.54 && Math.abs(localX) > 0.42) {
        cues.push({ time, kind: 'radar', side: side || 1, source: 'motion' })
      }
    }
    if (still && Math.abs(tracking) >= 0.32 * fps) {
      cues.push({ time, kind: 'question', side: Math.sign(tracking), source: 'focus' })
    }
    tracking = !f.cut && f.action > 0.45 && Math.abs(localX) > 0.18
      ? (tracking * side > 0 ? tracking : 0) + side
      : 0
    calm = still ? calm + 1 : 0
  }
  return cues
}

// Integrate once, sample by presentation time. Scrubbing doesn't reset a
// spring, move a tap or make a mouse drift away from its paw.
export function controller(track: MotionTrackInput, reactivity = 1): GameController {
  const { fps, frames } = track
  if (!frames.length || fps <= 0 || reactivity <= 0) {
    return Object.assign((): GameControlPose => neutralGamePose, { events: [] as TurnEvent[], reactions: [] as ReactionCue[] })
  }
  let x = 0
  let y = 0
  let dx = 0
  let dy = 0
  let phase = 0.05
  let focus = 0
  let activity = 0
  let click = 0
  const steps = Math.max(1, Math.round(CONTROL_RATE / fps))
  const perStep = fps / CONTROL_RATE
  const deadband = (v: number, lo: number): number => Math.sign(v) * max(0, Math.abs(v) - lo)
  const states: ControlState[] = []
  for (const [i, f] of frames.entries()) {
    const [mx, my, lx, ly] = [f.dx * perStep, f.dy * perStep, f.localX * perStep, f.localY * perStep]
    // Require real camera or localized spatial flow so menus, UI shimmer, and brightness fades stay calm.
    const camGate = smooth(0.42, 1.35, Math.hypot(mx, my))
    const localGate = smooth(0.45, 1.1, Math.hypot(lx, ly)) * smooth(4.5, 14, f.diff)
    const pawDrive = max(camGate, 0.65 * localGate)
    const action = f.cut ? 0 : sat(f.action * pawDrive * reactivity)
    const tx = f.cut ? 0 : Math.tanh((0.65 * deadband(mx, 0.4) * camGate + 1.1 * deadband(lx, 0.35) * localGate) * reactivity)
    const ty = f.cut ? 0 : Math.tanh((0.65 * deadband(my, 0.4) * camGate + 1.1 * deadband(ly, 0.35) * localGate) * reactivity)
    const prev = frames[i - 1]
    const prevAction = !prev || prev.cut ? 0 : sat(prev.action * reactivity)
    const clicked = !f.cut && action > 0.52 && f.action * reactivity > prevAction + 0.11
    for (let step = 0; step < steps; step += 1) {
      activity += 0.36 * (action - activity)
      focus += 0.16 * (smooth(0.23, 0.78, activity) - focus)
      dx = 0.45 * dx + 0.33 * (tx - x)
      dy = 0.45 * dy + 0.33 * (ty - y)
      x += dx
      y += dy
      // Only advance key-tap phase when genuine gameplay movement is present.
      phase += activity > 0.12 ? (0.4 + 7.2 * activity ** 1.45) / (fps * steps) : 0
      click = clicked && step === 0 ? 1 : click * 0.52
      states.push({ x, y, phase, focus, activity, click, dx, dy })
    }
  }
  const keys = [0, 2, 3, 0, 1, 3, 2, 0, 3, 1, 0, 2, 1]
  const zeroState: ControlState = { x: 0, y: 0, phase: 0, focus: 0, activity: 0, click: 0, dx: 0, dy: 0 }
  return Object.assign((t: number): GameControlPose => {
    const u = min(states.length - 1, max(0, t * fps * steps))
    const frame = frames[Math.floor(t * fps)]
    const a = elem(states, Math.floor(u), zeroState)
    const b = elem(states, Math.ceil(u), a)
    const frac = u % 1
    const get = (k: keyof ControlState): number => mix(a[k], b[k], frac)
    const pVal = get('phase')
    const act = get('activity')
    const i = Math.floor(pVal)
    const p = pVal % 1
    const activeGate = smooth(0.12, 0.32, act)
    const press = activeGate * smooth(0.13, 0.42, p) * smooth(0.76, 0.55, p)
    return {
      mouseX: 85 * get('x'),
      mouseY: 51 * get('y'),
      bank: get('dx') * 0.38,
      click: get('click'),
      cut: Boolean(frame && (frame.cut || frame.diff >= AVATAR_FLASH_DIFF)),
      action: act,
      focus: get('focus'),
      key: elem(keys, i % keys.length, 0),
      nextKey: elem(keys, (i + 1) % keys.length, 0),
      reach: activeGate * smooth(0.68, 1, p),
      press,
      lift: activeGate * (1 - press) * (0.25 + 0.75 * act) * (0.34 + 0.66 * bell((p - 0.85) / 0.29))
    }
  }, { events: cameraEvents(track), reactions: screenReactions(track) })
}

export function demoTrack(intensity = 0.65): {
  fps: number
  width: number
  frames: AvatarMotionFrame[]
} {
  const moves: readonly (readonly number[])[] = [
    [0, 0, 0], [0.6, -0.4, 0.1], [1.8, 0.1, 0.7], [2.2, 0.85, -0.8], [2.55, -0.65, -0.25],
    [3.8, -0.18, 0.15], [4.1, 0.7, 0.8], [5.3, -0.56, 0.38], [6.4, 0.1, -0.2],
    [7.5, 0.24, 0.25], [8.6, -0.8, -0.7], [9, 0.8, 0], [10, 0, 0]
  ]
  return {
    fps: 25,
    width: 96,
    frames: Array.from({ length: 251 }, (_, i) => {
      const [x = 0, y = 0] = profile(moves, i / 25)
      const a = sat(intensity * (0.35 + Math.hypot(x, y)))
      return { dx: x * a * 2.4, dy: y * a * 1.8, localX: 0, localY: 0, diff: a * 12, action: a, confidence: 0.95, cut: false }
    })
  }
}
