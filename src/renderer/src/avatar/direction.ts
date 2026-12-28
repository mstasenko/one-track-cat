import { applyComedyReaction, isComedyKind } from './comedy-pose'
import { elem, min, max, mix, sat, smooth, profile } from './mesh'
import type { AvatarPose, GameControlPose } from './types'

const limit = (x: number, n: number): number => min(n, max(-n, x))

export type ReactionKind =
  | 'yawn' | 'question' | 'startle' | 'slowBlink' | 'radar'
  | 'rage' | 'sweat' | 'cheer' | 'laugh' | 'defeat' | 'sneak'
  | 'smug' | 'panic' | 'cry' | 'deadpan' | 'love' | 'scheme' | 'dizzy' | 'sleepy'
  | 'sixSeven' | 'cinema' | 'sus' | 'cook' | 'aura' | 'skull'
  | 'sarcasm' | 'thinking' | 'salty' | 'nervous' | 'disgust' | 'mindblown' | 'vibing'

export interface ReactionCue {
  time: number
  kind: ReactionKind
  side?: number
  source: string
  featured?: boolean
  strength?: number
}

export interface ScheduledReaction extends ReactionCue {
  peak: number
  end: number
}

// These bounds also make a manually supplied yawn pose self-contained.
function yawnFace(q: Partial<AvatarPose>, y: number): void {
  const jaw = y * smooth(0.08, 0.24, y)
  q.yawn = y
  q.open = max(q.open ?? 0, 0.94 * jaw)
  q.round = max(q.round ?? 0, 0.4 * jaw)
  q.blinkL = max(q.blinkL ?? 0, 0.95 * y)
  q.blinkR = max(q.blinkR ?? 0, 0.95 * y)
  q.earL = min(q.earL ?? 0, -0.5 * y)
  q.earR = min(q.earR ?? 0, -0.5 * y)
}

function applyYawnCue(q: Partial<AvatarPose>, ease: (a: number, b: number) => number): void {
  const stretch = ease(0, 1.13) - ease(1.86, 3)
  const squint = 0.95 * (ease(0.14, 1.35) - ease(2.11, 2.94))
  q.breath = mix(q.breath ?? 0, 0.91, stretch)
  q.pitch = mix(q.pitch ?? 0, -8.4, stretch) + 1.6 * (ease(2.05, 2.48) - ease(2.48, 3))
  q.earL = mix(q.earL ?? 0, -0.5, stretch)
  q.earR = mix(q.earR ?? 0, -0.52, stretch)
  q.blinkL = max(q.blinkL ?? 0, squint)
  q.blinkR = max(q.blinkR ?? 0, squint)
  yawnFace(q, 0.08 * stretch + 0.92 * (ease(0.4, 1.5) - ease(1.85, 2.35)))
}

function applyStartleCue(q: Partial<AvatarPose>, w: number, ease: (a: number, b: number) => number): void {
  const jump = w - ease(0.13, 0.44)
  const alert = w - ease(0.23, 0.79)
  q.bounce = mix(q.bounce ?? 0, 1.35, jump)
  q.crane = mix(q.crane ?? 0, -0.68, w - ease(0.15, 0.68))
  q.pupil = mix(q.pupil ?? 0, 0.5, alert)
  q.wow = mix(q.wow ?? 0, 0.7, alert)
  q.exclaim = mix(q.exclaim ?? 0, 0.95, alert)
  q.blinkL = (q.blinkL ?? 0) * (1 - alert)
  q.blinkR = (q.blinkR ?? 0) * (1 - alert)
  q.earL = mix(q.earL ?? 0, -0.84, jump)
  q.earR = mix(q.earR ?? 0, -0.78, jump)
}

// The scheduler reserves the entire movement, including recovery.
// Only a silent yawn may move the mouth; the other cues leave visemes alone.
export function react(q: Partial<AvatarPose>, t: number, cue: ScheduledReaction | undefined): Partial<AvatarPose> {
  q.yawn = 0
  q.curious = 0
  if (!cue || q.coverMouth) return q
  if (cue.featured || isComedyKind(cue.kind)) return applyComedyReaction(q, t, cue)
  const { time, kind } = cue
  const side = cue.side ?? 1
  const d = t - time
  const ease = (a: number, b: number): number => smooth(a, b, d)
  const w = ease(0, cue.peak - time)
  if (kind === 'yawn') applyYawnCue(q, ease)
  else if (kind === 'startle') applyStartleCue(q, w, ease)
  else if (kind === 'question') {
    const look = w - ease(0.62, 1.14)
    q.curious = look
    q.roll = mix(q.roll ?? 0, side * 14, look)
    q.crane = mix(q.crane ?? 0, 0.55, look)
    q.earL = mix(q.earL ?? 0, 0.1 - 0.49 * side, look)
    q.earR = mix(q.earR ?? 0, 0.1 + 0.49 * side, look)
    q.brow = mix(q.brow ?? 0, 0.69, look)
  } else if (kind === 'slowBlink') {
    const shut = w - ease(0.41, 0.78)
    q.blinkL = max(q.blinkL ?? 0, 0.98 * shut)
    q.blinkR = max(q.blinkR ?? 0, 0.97 * shut)
    q.earL = mix(q.earL ?? 0, -0.19, shut)
    q.earR = mix(q.earR ?? 0, -0.16, shut)
  } else {
    const flick = w - ease(0.11, 0.25)
    const settle = 0.14 * (ease(0.19, 0.29) - ease(0.29, 0.42))
    if (side < 0) q.earL = mix(q.earL ?? 0, 0.78, flick) - settle
    else q.earR = mix(q.earR ?? 0, 0.78, flick) - settle
  }
  return q
}

// Compose once on sculpt's private pose, after manual and speech cues.
// Articulation and paw contact remain active even with expression turned off.
export function coverReaction(q: AvatarPose): void {
  const c = sat(q.coverMouth ?? 0)
  q.coverMouth = c
  q.shy = 0
  if (!c) {
    if ((q.yawn ?? 0) > 0) yawnFace(q, sat(q.yawn ?? 0))
    else q.yawn = 0
    return
  }
  q.yawn = 0
  q.curious = 0
  const shy = c * sat(q.expressionStrength ?? 1)
  const tilt = c * sat(q.headMotion ?? 1)
  q.open *= 1 - smooth(0.12, 0.92, c)
  q.pitch += 4 * tilt
  q.roll -= 6 * tilt
  q.hype *= 1 - 0.85 * shy
  q.sass *= 1 - shy
  q.wow *= 1 - 0.8 * shy
  q.exclaim *= 1 - 0.85 * shy
  q.pupil = mix(q.pupil, 0.23, shy)
  q.brow = mix(q.brow, 0.68, shy)
  q.gazeX = mix(q.gazeX, -0.23, shy)
  q.gazeY = mix(q.gazeY, 0.06, shy)
  q.earL *= 1 - shy
  q.earR *= 1 - shy
  q.shy = shy
}

export type DirectionKey = readonly [number, number, number, number, number, number]

export interface TurnEvent {
  time: number
  kind: 'pan' | 'cut' | 'exclamation'
  yaw: number
}

export interface DirectionPose {
  yaw: number
  pitch: number
  roll: number
  follow: number
  crane: number
  gazeX: number
  gazeY: number
  droneX: number
  droneY: number
  droneZ: number
}

const hover: readonly (readonly number[])[] = [
  [0, -3, 5], [0.87, 8, -8], [2, 6, 3], [2.8, -4, 1], [3.69, 0, -9], [4.3, 9, 5],
  [5.34, 3, -8], [6.01, -3, -1], [7.25, 4, -11], [8.36, 10, 6], [9.46, -2, -5], [10, 2, 1]
]

// Schedule once per take. Scrubbing, frame skips and repeated pose calls
// must not rearm a gesture. All sources share the same refractory period.
export function selectTurns(events: readonly TurnEvent[]): TurnEvent[] {
  const turns: TurnEvent[] = []
  let last = -Infinity
  let lastProfile = -Infinity
  for (const event of [...events].sort((a, b) => a.time - b.time)) {
    if (event.time - last < 30) continue
    if (Math.abs(event.yaw) > 85) {
      if (event.time - lastProfile < 90) continue
      lastProfile = event.time
    }
    turns.push(event)
    last = event.time
  }
  return turns
}

export function directions(keys: readonly DirectionKey[], turns: readonly TurnEvent[] = []): (
  t: number,
  game: Partial<GameControlPose>,
  beat: number,
  exclaim: number,
  sass: number,
  coverAt?: (t: number) => number
) => DirectionPose {
  const zeroKey: DirectionKey = [0, 1, 0, 0, 0, 0]
  function at(t: number): [number, number, number, number] {
    let lo = 0
    let hi = Math.max(0, keys.length - 1)
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (elem(keys, mid, zeroKey)[0] <= t) lo = mid
      else hi = mid - 1
    }
    const key = elem(keys, lo, zeroKey)
    const next: [number, number, number, number] = [key[2], key[3], key[4], key[5]]
    if (lo === 0) return next
    const prev = elem(keys, lo - 1, key)
    const p = smooth(0, 1, (t - key[0]) / Math.max(0.001, key[1]))
    const w = p + p ** 3 * (1 - p) * 1.64
    return [
      mix(prev[2], next[0], w),
      mix(prev[3], next[1], w),
      mix(prev[4], next[2], w),
      mix(prev[5], next[3], w)
    ]
  }

  // Integrate a damped spring at a fixed tick so offline playback and
  // seeking agree. Only its offset is added to the body.
  const lag: [number, number][] = []
  const tick = 1 / 120
  let [x, y] = at(0)
  let vx = 0
  let vy = 0
  const lastTime = keys.at(-1)?.[0] ?? 0
  const totalTicks = Math.min(216_000, Math.ceil((lastTime + 1.5) / tick))
  for (let i = 0; i <= totalTicks; i += 1) {
    const [a, b] = at(i * tick)
    vx += tick * ((a - x) * 158 - 19 * vx)
    vy += tick * ((b - y) * 175 - 20 * vy)
    x += tick * vx
    y += tick * vy
    lag.push([x - a, y - b])
  }

  return (t, game, beat, exclaim, sass, coverAt): DirectionPose => {
    const [jx, jy] = gazeJump(t)
    const [a, b, c, camera] = at(t)
    const [lx] = at(t - 0.105)
    const [gx, gy] = at(t + 0.083)
    const focus = game.focus ?? 0
    const mouseX = game.mouseX ?? 0
    const mouseY = game.mouseY ?? 0
    const screen = (1 - limit(camera, 1)) * focus
    const tracking = screen * mouseX
    const base = limit(0.88 * a + 0.09 * tracking + 0.055 * (gx - a), 23)
    const pitch = limit(b + screen * (4 + mouseY * 0.06) + beat * 2.4 - exclaim * 3, 15)
    const roll = limit(c + sass * 2.25 + screen * mouseX * 0.024, 12)
    const hoverTime = ((t % 10) + 10) % 10
    const [hx = 0, hy = 0] = profile(hover, hoverTime)
    const [sx, sy] = lag[min(lag.length - 1, max(0, Math.round(t / tick)))] ?? [0, 0]
    const cue = turns.find((e) => e.time <= t && t < e.time + 1.6 && !(e.kind === 'exclamation' && coverAt?.(e.time)))
    const dt = cue ? t - cue.time : 0
    const target = cue?.yaw ?? 0
    // Eyes acquire the target first. Keep a short hold and let the neck
    // follow the head before easing back to the current phrase and screen.
    const glance = smooth(0, 0.13, dt) - smooth(0.28, 0.62, dt)
    const weight = smooth(0.07, 0.73, dt) - smooth(0.86, 1.6, dt)
    const yaw = mix(base, target, weight)
    const follow = mix(lx, target * 0.18, smooth(0.18, 0.87, dt) - smooth(1, 1.6, dt))
    return {
      yaw,
      pitch: pitch * (1 - 0.7 * weight),
      roll: roll * (1 - 0.82 * weight),
      follow,
      crane: focus * 0.72 + exclaim * 0.53 + 0.19 * beat,
      gazeX: limit(((gx - a) * 0.022 + 0.0026 * tracking - 0.005 * a * camera + jx) * (1 - weight) + Math.sign(target) * 0.32 * glance, 0.36),
      gazeY: limit((gy - pitch) * 0.017 + 0.09 * screen - 0.11 * exclaim + jy * (1 - weight), 0.23),
      droneX: hx + 1.16 * sx,
      droneY: hy + 0.94 * sy,
      droneZ: sx * 1.7
    }
  }
}

const jumpHash = (k: number, salt: number): number => {
  const x = Math.sin(k * 127.1 + salt * 311.7) * 43758.5453
  return x - Math.floor(x)
}
const jumpAt = (k: number): number => 1.55 * k + 0.95 * (jumpHash(k, 0) - 0.5)

/** Idle gaze jumps: a small fixation offset that changes every 0.6 to 2.5 s (slots of 1.55 s, each jump moved by
 * at most +-0.475 s) with a 40 ms saccade, read from the time alone so seeking and the workers agree. */
export function gazeJump(t: number): [number, number] {
  let k = Math.floor(t / 1.55 + 0.5)
  if (jumpAt(k) > t) k -= 1
  const offset = (j: number): [number, number] => [0.07 * (jumpHash(j, 1) - 0.5) * 2, 0.04 * (jumpHash(j, 2) - 0.5) * 2]
  const [ax, ay] = offset(k - 1), [bx, by] = offset(k), w = smooth(0, 0.04, t - jumpAt(k))
  return [mix(ax, bx, w), mix(ay, by, w)]
}
