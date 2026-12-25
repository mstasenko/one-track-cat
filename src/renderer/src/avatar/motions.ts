import { max, min, sat, smooth, sin, PI } from './mesh'
import type { TimeSpan } from './reactions'
import type { AvatarPose } from './types'

// Mouth channels are absent on purpose: visemes own the mouth.
export type MotionChannel =
  | 'earL' | 'earR' | 'blinkL' | 'blinkR' | 'gazeX' | 'gazeY' | 'pupil' | 'brow'
  | 'yaw' | 'pitch' | 'roll' | 'crane' | 'follow' | 'breath' | 'bounce' | 'ripple'
  | 'sass' | 'wow' | 'hype' | 'curious' | 'droneX' | 'droneY' | 'droneZ' | 'hatTilt' | 'hatBob' | 'clothSway' | 'wingFlap'
  | 'pawL' | 'pawR' | 'pawWave' | 'glint'

export type MotionTarget =
  | 'ears' | 'lids' | 'gaze' | 'brow' | 'head' | 'body' | 'whiskers' | 'mood' | 'companion' | 'hat' | 'neckwear' | 'wings' | 'paws' | 'glasses'
export type MotionShape = 'bell' | 'flick' | 'hold' | 'wave' | 'double' | 'pop'
export type MotionSignal =
  | 'random' | 'accent' | 'phraseEnd' | 'cheer' | 'spike' | 'restEnd' | 'lullStart' | 'question'
  | 'cut' | 'pan' | 'flash' | 'motion' | 'happy' | 'angry' | 'sad' | 'swear' | 'intro' | 'outro' | 'click'

export interface MotionRow {
  id: string
  target: MotionTarget
  trigger: MotionSignal
  weight: number
  duration: number
  shape: MotionShape
  cycles?: number
  moves: Partial<Record<MotionChannel, number>>
  cooldown?: number
}

export interface MotionEvent {
  time: number
  side?: number
}

export interface MotionContext {
  duration: number
  /** Quiet audio and screen: the only place for idles that move the head, body, lids, brow or mood. */
  lulls: readonly TimeSpan[]
  /** Scheduled reactions own the whole face (accessory rows may still run). */
  busy: readonly TimeSpan[]
  /** Turns own the head and gaze. */
  headBusy: readonly TimeSpan[]
  events: Partial<Record<MotionSignal, readonly MotionEvent[]>>
}

export interface ScheduledMotion {
  row: MotionRow
  time: number
  end: number
  side: number
}

export const IDLE_SLOT_SECONDS = 2.4
const IDLE_CHANCE = 0.55
// Share of a signal's events that start a motion. The rest keep the base performance alone,
// so the same signal does not look mechanical. Measured on the 10 s bench talk clip: accents come about every 0.6 s,
// and at 0.35 a hat bobbed six times in ten seconds.
const signalChance: Partial<Record<MotionSignal, number>> = {
  accent: 0.2, phraseEnd: 0.5, restEnd: 0.4, cheer: 0.8, spike: 0.6, lullStart: 0.7, intro: 0.9, outro: 0.9, click: 0.3
}
// Gated by the channels a row moves, not its target: a body wobble rolls the head, a side-eye closes the lids.
const quietChannels = new Set<MotionChannel>([
  'yaw', 'pitch', 'roll', 'crane', 'follow', 'breath', 'bounce', 'blinkL', 'blinkR', 'brow', 'sass', 'wow', 'hype', 'curious'
])
const headChannels = new Set<MotionChannel>(['yaw', 'pitch', 'roll', 'gazeX', 'gazeY'])
const movesAny = (row: MotionRow, channels: ReadonlySet<MotionChannel>): boolean =>
  Object.keys(row.moves).some((c) => channels.has(c as MotionChannel))

// 32-bit FNV-1a over the key, then a murmur finaliser: integer-only, so every platform agrees.
export function motionHash(seed: number, key: string, n: number): number {
  let h = (2166136261 ^ seed) >>> 0
  for (let i = 0; i < key.length; i += 1) h = Math.imul(h ^ key.charCodeAt(i), 16777619)
  h = Math.imul(h ^ n, 2654435761)
  h ^= h >>> 15
  h = Math.imul(h, 2246822519)
  h ^= h >>> 13
  return (h >>> 0) / 4294967296
}

function pick(rows: readonly MotionRow[], u: number): MotionRow | undefined {
  const total = rows.reduce((s, r) => s + r.weight, 0)
  let x = u * total
  for (const r of rows) {
    x -= r.weight
    if (x < 0) return r
  }
  return rows.at(-1)
}

const inside = (spans: readonly TimeSpan[], a: number, b: number): boolean => spans.some((s) => s.start <= a && b <= s.end)
const overlaps = (spans: readonly TimeSpan[], a: number, b: number): boolean => spans.some((s) => a < s.end && s.start < b)

interface Candidate { row: MotionRow; time: number; side: number }

// Accessory rows (hat, neckwear, companion) draw from their own pick stream, so an event or idle slot spent on a hat
// the overlay does not wear never takes a movement away from the cat itself. They leave the face alone, so they may
// also run during a scheduled reaction.
const accessoryTargets = new Set<MotionTarget>(['hat', 'companion', 'neckwear', 'wings', 'glasses'])

interface Pool { signal: MotionSignal; key: string; share: number; rows: MotionRow[] }

// Accessories answer half as often as the cat, so a worn hat or tie does not bob on every beat. Paw gestures (the
// largest moves the cat makes), lens glints and wing beats pick from streams of their own at the same share, so adding
// them did not change which face, body or accessory row any other event picks, and they answer as often as a hat does.
const ACCESSORY_SHARE = 0.5
const ownStreams: Partial<Record<MotionTarget, string>> = { paws: 'paw', glasses: 'glasses', wings: 'wings' }

function pools(rows: readonly MotionRow[]): Pool[] {
  const byKey = new Map<string, Pool>()
  for (const r of rows) {
    const acc = accessoryTargets.has(r.target)
    const own = ownStreams[r.target]
    const key = own ? `${r.trigger}+${own}` : acc ? `${r.trigger}+acc` : r.trigger
    const pool = byKey.get(key) ?? { signal: r.trigger, key, share: acc || own ? ACCESSORY_SHARE : 1, rows: [] }
    pool.rows.push(r)
    byKey.set(key, pool)
  }
  return [...byKey.values()]
}

function signalCandidates({ signal, key, share, rows }: Pool, ctx: MotionContext, seed: number): Candidate[] {
  const out: Candidate[] = []
  for (const e of ctx.events[signal] ?? []) {
    const ms = Math.round(e.time * 1000)
    if (motionHash(seed, key, ms) >= share * (signalChance[signal] ?? 1)) continue
    const row = pick(rows, motionHash(seed, `${key}:pick`, ms))
    const side = e.side ?? (motionHash(seed, `${key}:side`, ms) < 0.5 ? -1 : 1)
    if (row) out.push({ row, time: e.time, side })
  }
  return out
}

function idleCandidates({ key, share, rows }: Pool, ctx: MotionContext, seed: number): Candidate[] {
  const out: Candidate[] = []
  for (let k = 0; k * IDLE_SLOT_SECONDS < ctx.duration; k += 1) {
    if (motionHash(seed, key, k) >= share * IDLE_CHANCE) continue
    const row = pick(rows, motionHash(seed, `${key}:pick`, k))
    const time = (k + motionHash(seed, `${key}:at`, k)) * IDLE_SLOT_SECONDS
    const side = motionHash(seed, `${key}:side`, k) < 0.5 ? -1 : 1
    if (row) out.push({ row, time, side })
  }
  return out
}

function admissible(c: Candidate, end: number, ctx: MotionContext): boolean {
  const { row, time } = c
  if (time < 0 || end > ctx.duration) return false
  if (!accessoryTargets.has(row.target) && overlaps(ctx.busy, time, end)) return false
  if (movesAny(row, headChannels) && overlaps(ctx.headBusy, time, end)) return false
  return !(row.trigger === 'random' && movesAny(row, quietChannels) && !inside(ctx.lulls, time, end))
}

/**
 * Build the whole schedule once per performance. The result depends only on the rows, the context and the seed,
 * so preview, export and any seek order give the same frames.
 */
export function scheduleMotions(rows: readonly MotionRow[], ctx: MotionContext, seed = 0): ScheduledMotion[] {
  const candidates = pools(rows)
    .flatMap((p) => (p.signal === 'random' ? idleCandidates(p, ctx, seed) : signalCandidates(p, ctx, seed)))
    // Plain code-unit order for ties: localeCompare could depend on the host locale.
    .sort((a, b) => a.time - b.time || (a.row.id < b.row.id ? -1 : a.row.id > b.row.id ? 1 : 0))
  const out: ScheduledMotion[] = []
  const targetEnd = new Map<MotionTarget, number>()
  const lastStart = new Map<string, number>()
  for (const c of candidates) {
    const end = c.time + c.row.duration
    const cooldown = c.row.cooldown ?? 4 * c.row.duration
    if (c.time < (targetEnd.get(c.row.target) ?? -Infinity) + 0.15) continue
    if (c.time < (lastStart.get(c.row.id) ?? -Infinity) + cooldown) continue
    if (!admissible(c, end, ctx)) continue
    out.push({ row: c.row, time: c.time, end, side: c.side })
    targetEnd.set(c.row.target, end)
    lastStart.set(c.row.id, c.time)
  }
  return out
}

const pulse = (v: number): number => smooth(0, 0.25, v) - smooth(0.25, 1, v)

export function motionEnvelope(shape: MotionShape, u: number, cycles = 2): number {
  if (u <= 0 || u >= 1) return 0
  if (shape === 'bell') return u < 0.4 ? smooth(0, 0.4, u) : 1 - smooth(0.4, 1, u)
  if (shape === 'hold') return smooth(0, 0.2, u) - smooth(0.75, 1, u)
  if (shape === 'wave') return sin(2 * PI * cycles * u) * sin(PI * u)
  if (shape === 'double') return u < 0.5 ? pulse(2 * u) : 0.8 * pulse(2 * u - 1)
  // A startle: a small move the other way first (two frames of a 0.5 s row at 30 fps), a snap 15 % past the pose,
  // a settle onto it, then the release.
  if (shape === 'pop') {
    if (u < 0.12) return -0.2 * sin(PI * u / 0.12)
    if (u < 0.3) return 1.15 * smooth(0.12, 0.3, u)
    return u < 0.5 ? 1.15 - 0.15 * smooth(0.3, 0.5, u) : 1 - smooth(0.5, 1, u)
  }
  const settle = u > 0.45 ? 0.15 * sin(PI * (u - 0.45) / 0.55) : 0
  return u < 0.12 ? smooth(0, 0.12, u) : 1 - smooth(0.12, 0.55, u) - settle
}

const mirrored: Partial<Record<MotionChannel, MotionChannel>> = {
  earL: 'earR', earR: 'earL', blinkL: 'blinkR', blinkR: 'blinkL', pawL: 'pawR', pawR: 'pawL'
}
const signed = new Set<MotionChannel>(['yaw', 'roll', 'gazeX', 'follow', 'droneX', 'hatTilt', 'clothSway'])
const limits: Partial<Record<MotionChannel, readonly [number, number]>> = {
  earL: [-1, 1], earR: [-1, 1], gazeX: [-0.4, 0.4], gazeY: [-0.3, 0.3], pupil: [-0.5, 0.6],
  sass: [0, 1], wow: [0, 1], hype: [0, 1], curious: [0, 1], ripple: [0, 1.5], wingFlap: [-1, 1.5],
  pawL: [0, 1.2], pawR: [0, 1.2], pawWave: [0, 1], glint: [0, 1]
}
// Longest row in any catalogue; bounds the backwards scan in sampleMotions.
export const MAX_MOTION_SECONDS = 4

function firstActive(schedule: readonly ScheduledMotion[], t: number): number {
  let lo = 0
  let hi = schedule.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if ((schedule[mid]?.time ?? 0) < t - MAX_MOTION_SECONDS) lo = mid + 1
    else hi = mid
  }
  return lo
}

function addChannel(q: Partial<AvatarPose>, channel: MotionChannel, value: number): void {
  if (channel === 'blinkL' || channel === 'blinkR') {
    q[channel] = max(q[channel] ?? 0, sat(value))
    return
  }
  const lim = limits[channel]
  const sum = (q[channel] ?? 0) + value
  q[channel] = lim ? max(lim[0], min(lim[1], sum)) : sum
}

/** Add every motion active at t to the pose. Pure in (q, t, schedule). */
export function sampleMotions(q: Partial<AvatarPose>, t: number, schedule: readonly ScheduledMotion[]): Partial<AvatarPose> {
  for (let i = firstActive(schedule, t); i < schedule.length; i += 1) {
    const m = schedule[i]
    if (!m || m.time > t) break
    if (t >= m.end) continue
    const e = motionEnvelope(m.row.shape, (t - m.time) / m.row.duration, m.row.cycles)
    for (const [key, amp] of Object.entries(m.row.moves) as [MotionChannel, number][]) {
      const channel = m.side < 0 ? (mirrored[key] ?? key) : key
      addChannel(q, channel, amp * e * (m.side < 0 && signed.has(key) ? -1 : 1))
    }
  }
  return q
}
