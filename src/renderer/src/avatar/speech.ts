import type { AvatarPet, AvatarPresence } from '@shared/avatar-types'
import type { AvatarAiSpeechTrack, AvatarSettings, AvatarSpeechRawFrame, AvatarSwearSpan, AvatarWordCue } from '@shared/types'
import { franticTypingTime, roamMotionGuard, scaleComedyChannels } from './comedy-pose'
import { collectComedyCues } from './comedy-signals'
import { collectExtendedEmotionCues, mergeComedyAndEmotionCues } from './emotion-signals'
import { collectMemeEmotionCues } from './meme-signals'
import { directions, react, selectTurns, type DirectionKey, type ScheduledReaction, type TurnEvent } from './direction'
import {
  applyDroneEvent, DRONE_CATCH_SECONDS, scheduleDroneCatches, scheduleHeadFlybys, scheduleScreenRoam, type DroneBox
} from './drone-event'
import { motionCatalogue } from './motion-cues'
import { motionContext } from './motion-signals'
import { sampleMotions, scheduleMotions, type ScheduledMotion } from './motions'
import { aiVoiceSpans, collectReactionEvidence, mergeSpans, scheduleReactions, type TimeSpan } from './reactions'
import { buildStagePresence, sampleStagePresence, type StagePresencePlan } from './stage-presence'
import { elem, mix, num, sat, smooth, sin, cos, PI, max, min, sqrt } from './mesh'
import {
  collectExclamationTurns,
  detectEvents,
  emptyFrame,
  maxBell,
  type SpeechAnalysis,
  type SpeechFrame
} from './speech-events'
import type { GameController, MotionTrackInput } from './gaming'
import type { AvatarPose, GameControlPose } from './types'

export type { SpeechAnalysis, SpeechFrame }

const sum = (a: readonly number[]): number => a.reduce((s, x) => s + x, 0)
const quantile = (a: readonly number[], q: number): number => a.slice().sort((x, y) => x - y)[Math.floor(q * a.length)] ?? 0

function spectrum(samples: Float32Array | readonly number[], start: number, rate: number): [number, number, number, number, number, number] {
  const n = 512
  const re = new Float64Array(n)
  const im = new Float64Array(n)
  for (let i = 0, j = 0; i < n; i += 1) {
    re[j] = (samples[start + i] ?? 0) * (0.5 - 0.5 * cos(2 * PI * i / n))
    let b = n >> 1
    for (; j & b; b >>= 1) j ^= b
    j |= b
  }
  for (let w = 2; w <= n; w *= 2) {
    for (let k = 0; k < w / 2; k += 1) {
      const a = cos(2 * PI * k / w)
      const b = -sin(2 * PI * k / w)
      for (let i = k; i < n; i += w) {
        const j = i + w / 2
        const r = a * num(re, j) - b * num(im, j)
        const s = b * num(re, j) + a * num(im, j)
        re[j] = num(re, i) - r
        im[j] = num(im, i) - s
        re[i] = num(re, i) + r
        im[i] = num(im, i) + s
      }
    }
  }
  const bands: [number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0]
  for (let i = 2; i < n / 2; i += 1) {
    const hz = i * rate / n
    const bucket = hz < 335 ? 0 : hz < 580 ? 1 : hz < 1040 ? 2 : hz < 1600 ? 3 : hz < 3100 ? 4 : 5
    bands[bucket] = num(bands, bucket) + num(re, i) ** 2 + num(im, i) ** 2
  }
  return [sqrt(bands[0]), sqrt(bands[1]), sqrt(bands[2]), sqrt(bands[3]), sqrt(bands[4]), sqrt(bands[5])]
}

function pitch(samples: Float32Array | readonly number[], center: number, rate: number): number {
  const span = Math.round(rate * 0.03)
  const lo = Math.floor(rate / 475)
  const hi = Math.floor(rate / 73)
  const corr = new Float32Array(hi + 1)
  const start = center - (span >> 1)
  let peak = 0
  let lag = 0
  for (let k = lo; k <= hi; k += 1) {
    let xy = 0
    let xx = 0
    let yy = 0
    for (let i = start; i < start + span; i += 2) {
      const x = samples[i] ?? 0
      const y = samples[i + k] ?? 0
      xy += x * y
      xx += x * x
      yy += y * y
    }
    corr[k] = xy / sqrt(xx * yy + 1e-10)
    const prev = num(corr, k - 1)
    if (k > lo + 1 && prev > num(corr, k) && prev > num(corr, k - 2) && prev - 0.00115 * k > peak) {
      peak = prev - 0.00115 * k
      lag = k - 1
    }
  }
  return peak > 0.29 && lag > 0 ? rate / lag : 0
}

export function extractRawSpeechFrames(samples: Float32Array | readonly number[], rate = 16000): AvatarSpeechRawFrame[] {
  const frames: AvatarSpeechRawFrame[] = []
  const count = Math.max(1, Math.floor((samples.length / Math.max(1, rate)) * 100 - 1e-6) + 1)
  for (let i = 0; i < count; i += 1) {
    const center = Math.round(i * rate / 100)
    const bands = spectrum(samples, center - 256, rate)
    const energy = Math.hypot(...bands)
    const norm = sum(bands) + 0.0001
    // Skip expensive autocorrelation pitch search on silent frames.
    const f0 = energy > 0.005 ? pitch(samples, center, rate) : 0
    frames.push({
      time: i / 100,
      energy,
      f0,
      bands: [bands[0] / norm, bands[1] / norm, bands[2] / norm, bands[3] / norm, bands[4] / norm, bands[5] / norm]
    })
  }
  return frames
}

export function analyzeRawSpeechFrames(rawFrames: readonly AvatarSpeechRawFrame[]): SpeechAnalysis {
  const frames: SpeechFrame[] = rawFrames.length > 0
    ? rawFrames.map((raw) => ({
      ...emptyFrame,
      time: raw.time,
      energy: raw.energy,
      f0: raw.f0,
      bands: [...raw.bands] as [number, number, number, number, number, number]
    }))
    : [{ ...emptyFrame }]
  const ref = quantile(frames.map((f) => f.energy), 0.95)
  const floor = quantile(frames.map((f) => f.energy), 0.07)
  const voiced = frames.filter((f) => f.energy > 0.17 * ref && f.f0 > 0).map((f) => f.f0)
  const median = quantile(voiced, 0.5) || 160
  const high = max(median + 42, quantile(voiced, 0.96))
  const at = (i: number): SpeechFrame => elem(frames, max(0, min(frames.length - 1, i)), emptyFrame)
  const safeRef = max(ref, 0.005)
  // Guarantee strictly increasing speech gate thresholds so continuous audio cannot invert smooth().
  const gateLo = min(0.14, max(floor * 0.96 / safeRef, 0.043))
  const gateHi = max(gateLo + 0.06, 0.19)
  for (const [i, f] of frames.entries()) {
    const [bass, low, mid, back, front, hiss] = f.bands
    f.level = f.energy / safeRef
    f.onset = sat((f.energy - at(i - 5).energy) / safeRef * 1.45)
    f.accent = sat((f.f0 - median) / (high - median))
    const gate = smooth(gateLo, gateHi, f.level)
    const nasal = smooth(0.56, 0.86, bass) * (1 - smooth(0.26, 0.6, f.level))
    const oo = smooth(0.32, 0.68, low + back + 0.32 * bass - 1.38 * front - 0.67 * mid)
    const ee = smooth(0.035, 0.26, front - 0.34 * back + 0.07 * low)
    f.seal = ref < 0.0005 || gate < 0.15 || nasal > 0.88
    f.round = gate * oo
    f.spread = gate * ee * (1 - oo)
    f.open = gate * (1 - nasal) * (0.13 + 0.56 * smooth(0.05, 0.93, f.level) + 0.33 * smooth(0.07, 0.44, mid)) * (1 - 0.71 * hiss) * (1 - 0.22 * ee)
  }
  return { frames, median, high, floor: floor / safeRef, ref }
}

export function analyzeSpeech(samples: Float32Array | readonly number[], rate = 16000): SpeechAnalysis {
  return analyzeRawSpeechFrames(extractRawSpeechFrames(samples, rate))
}

export interface AvatarPerformance {
  frames: SpeechFrame[]
  turns: TurnEvent[]
  reactions: ScheduledReaction[]
  motions: ScheduledMotion[]
  stagePresence: StagePresencePlan
  pose: (t: number, presenceOverride?: AvatarPresence) => Partial<AvatarPose>
}

export interface AvatarPerformanceOptions {
  swearSpans?: readonly AvatarSwearSpan[]
  wordCues?: readonly AvatarWordCue[]
  aiTrack?: AvatarAiSpeechTrack
  motionTrack?: MotionTrackInput
  presence?: AvatarPresence
  pawReactivity?: number
  pet?: AvatarPet
  droneSeed?: number
  spanDuration?: number
  droneBox?: DroneBox
  excludedReactionSpans?: readonly TimeSpan[]
  /** Seed of the random idles; the same seed and inputs give the same frames. */
  motionSeed?: number
  /** False for desk 'none': no mouse is drawn, so the desk-click motion rows stay off. Default true. */
  hasDesk?: boolean
}

function collectDroneExclusions(
  options: AvatarPerformanceOptions, duration: number
): { exclusions: TimeSpan[]; roam: { start: number; duration: number } | null } {
  const span = options.spanDuration ?? duration
  const pet = options.pet ?? 'none'
  const roamPlan = scheduleScreenRoam(span, options.droneSeed, pet, options.droneBox)
  const roam = roamPlan ? { start: roamPlan.start, duration: roamPlan.duration } : null
  const flybys = scheduleHeadFlybys(span, options.droneSeed, pet)
    .map((f) => ({ start: f.start, end: f.start + f.duration }))
  const catches = scheduleDroneCatches(span, options.droneSeed, pet)
    .map((s) => ({ start: s, end: s + DRONE_CATCH_SECONDS }))
  const roamSpan = roam ? [{ start: roam.start - 1, end: roam.start + roam.duration + 1 }] : []
  return {
    exclusions: mergeSpans([...flybys, ...catches, ...roamSpan, ...(options.excludedReactionSpans ?? [])], 0),
    roam
  }
}

const TYPING_KEYS = ['key', 'nextKey', 'reach', 'press', 'lift'] as const

function applySweatTypingWarp(
  game: Partial<GameControlPose>,
  t: number,
  activeReaction: ScheduledReaction | undefined,
  controls: (t: number) => Partial<GameControlPose>,
  options: AvatarPerformanceOptions,
  coverMouth: number
): void {
  if (coverMouth > 0) return
  const tType = franticTypingTime(t, activeReaction, options.hasDesk !== false, options.pawReactivity ?? 1)
  if (tType === t) return
  const fast = controls(tType)
  for (const k of TYPING_KEYS) if (fast[k] !== undefined) game[k] = fast[k]
}

/** Smooth snappy-attack (110 ms), hold (+450 ms), and gentle release (320 ms) envelope for paw-over-mouth. */
export function coverEnvelope(
  swearSpans: readonly TimeSpan[] | undefined = []
): (t: number, game?: Partial<GameControlPose>, controls?: (t: number) => Partial<GameControlPose>) => number {
  const spans: { start: number; end: number }[] = []
  const valid = swearSpans.filter(
    (s) => Number.isFinite(s.start) && Number.isFinite(s.end) && s.start >= 0 && s.end > s.start
  )
  for (const { start, end } of [...valid].sort((a, b) => a.start - b.start)) {
    const last = spans[spans.length - 1]
    if (last && start <= last.end + 0.6) last.end = max(last.end, end)
    else spans.push({ start, end })
  }
  return (t, game, controls): number => {
    let cover = 0
    for (const { start, end } of spans) {
      if (t < start) break
      if (t >= end + 0.97) continue
      const attack = smooth(0, 0.11, t - start)
      const release = smooth(0.45, 0.77, t - end)
      cover += (1 - cover) * attack * (1 - release)
      // Keep the unattended mouse where the paw left it; rejoin smoothly after landing.
      if (game && controls && game.mouseX !== undefined) {
        const anchor = controls(start)
        const resume = smooth(0.77, 0.97, t - end)
        game.mouseX = mix(anchor.mouseX ?? 0, game.mouseX, resume)
        game.mouseY = mix(anchor.mouseY ?? 0, game.mouseY ?? 0, resume)
        game.bank = mix(anchor.bank ?? 0, game.bank ?? 0, resume)
        game.click = (game.click ?? 0) * (1 - attack + resume)
      }
    }
    return cover
  }
}

function blendAiSpeechPose(
  base: { open: number; spread: number; round: number; hype: number; sass: number; brow: number; bounce: number },
  aiTrack: AvatarAiSpeechTrack | undefined,
  t: number
): { open: number; spread: number; round: number; hype: number; sass: number; brow: number; bounce: number } {
  if (!aiTrack || aiTrack.vad.length === 0) return base
  const idx = max(0, min(aiTrack.vad.length - 1, Math.round(t * aiTrack.frameRate)))
  const vad = num(aiTrack.vad, idx)
  const vadGate = smooth(0.22, 0.50, vad)
  const seal = num(aiTrack.seal, idx)
  const aiOpen = num(aiTrack.open, idx)
  const aiSpread = num(aiTrack.spread, idx)
  const aiRound = num(aiTrack.round, idx)
  const hap = num(aiTrack.hap, idx)
  const ang = num(aiTrack.ang, idx)
  const sad = num(aiTrack.sad, idx)
  const calm = 1 - 0.30 * sad * vadGate
  // Hard bilabial seal override beats DSP/hype so /p b m/ closures always meet cleanly.
  const sealed = seal >= 0.55 || vadGate < 0.05
  const open = sealed ? 0 : sat((0.65 * aiOpen + 0.35 * base.open) * vadGate)
  const spread = sealed ? 0 : sat((0.65 * aiSpread + 0.35 * base.spread) * vadGate)
  const round = sealed ? 0 : sat((0.65 * aiRound + 0.35 * base.round) * vadGate)
  return {
    open,
    spread,
    round,
    hype: sat((base.hype + 0.25 * hap * vadGate) * calm),
    sass: sat(base.sass + 0.25 * ang * vadGate),
    brow: base.brow + 0.18 * ang * vadGate - 0.14 * sad * vadGate,
    bounce: base.bounce * calm
  }
}

export function performFromRawFrames(
  rawFrames: readonly AvatarSpeechRawFrame[],
  controls: GameController | ((t: number) => Partial<GameControlPose>) = () => ({}),
  score?: readonly DirectionKey[],
  options: AvatarPerformanceOptions = {}
): AvatarPerformance {
  // Remove other voices before DSP calibration, event detection and reaction scheduling.
  const track = options.aiTrack
  const mainVoice = track?.mainVoice
  const analysis = analyzeRawSpeechFrames(track && mainVoice?.length ? rawFrames.map((frame) => {
    const idx = min(mainVoice.length - 1, max(0, Math.round(frame.time * track.frameRate)))
    const gain = mainVoice[idx] ?? 1
    return gain >= 1 ? frame : { ...frame, energy: frame.energy * gain, f0: gain ? frame.f0 : 0 }
  }) : rawFrames)
  const { frames: f, median, high } = analysis
  const detected = detectEvents(f, median, high)
  const { rests, cheers, blinks, spikes, accents, anchors } = detected
  const at = (i: number): SpeechFrame => elem(f, max(0, min(f.length - 1, i)), emptyFrame)
  const mean = (i: number, r: number, k: 'speech' | 'jaw' | 'spread' | 'round' | 'tone' | 'focus' | 'power'): number => {
    let x = 0
    for (let j = i - r; j <= i + r; j += 1) x += at(j)[k]
    return x / (2 * r + 1)
  }
  const cameraTurns = 'events' in controls ? controls.events : []
  const rawTurns = selectTurns([...cameraTurns, ...collectExclamationTurns(f, cheers, rests, controls)])
  // Neutral in silence — only genuine speech anchors introduce head-pose phrases.
  const keys: readonly DirectionKey[] = score ?? [
    [0, 0, 0, 0, 0, 0],
    ...anchors.map(({ end }): DirectionKey => {
      const tone = mean(end + 10, 10, 'tone')
      const power = mean(end + 10, 10, 'power')
      const mouseX = controls(end / 100).mouseX ?? 0
      const cue = mouseX !== 0 ? mouseX : tone - 0.35
      const side = Math.sign(cue !== 0 ? cue : 1)
      return [end / 100 - 0.09, 0.28 + 0.18 * power, side * (5 + 13 * power), 4 - 10 * tone, side * (2 + 5 * tone), tone]
    })
  ]
  const mergedSwears = mergeSpans(options.swearSpans)
  const coverAt = coverEnvelope(mergedSwears)
  const signals = collectReactionEvidence(f, controls, f.length / 100)
  const cueOpts = { aiTrack: options.aiTrack, motionTrack: options.motionTrack, swearSpans: mergedSwears, wordCues: options.wordCues }
  const comedyCues = mergeComedyAndEmotionCues(
    collectComedyCues(analysis, detected, signals, controls, cueOpts),
    [
      ...collectExtendedEmotionCues(analysis, detected, signals, controls, cueOpts),
      ...collectMemeEmotionCues(analysis, detected, signals, controls, cueOpts)
    ]
  )
  const { exclusions, roam } = collectDroneExclusions(options, f.length / 100)
  const scheduledReactions = scheduleReactions(
    signals, mergedSwears, aiVoiceSpans(options.aiTrack), rawTurns,
    { comedyCues, excludedSpans: exclusions }
  )
  const turns = rawTurns.filter(
    (e) => !(e.kind === 'exclamation' && scheduledReactions.some((r) => Boolean(r.featured) && r.time < e.time + 1.6 && e.time < r.end))
  )
  const direct = directions(keys, turns)
  const stagePresence = buildStagePresence(f, controls, scheduledReactions, {
    aiTrack: options.aiTrack,
    swearSpans: mergedSwears,
    roam
  })
  // Paw gestures need a drawn desk: without one the paws are folded under the chest.
  const rows = options.hasDesk === false ? motionCatalogue.filter((r) => r.target !== 'paws') : motionCatalogue
  // Clicks as the pose draws them: the mouth-cover paw keeps the button up, and without a desk no mouse is drawn,
  // so neither leaves a click to answer.
  const drawnControls = (t: number): Partial<GameControlPose> => {
    const game = { ...controls(t) }
    coverAt(t, game, controls)
    return game
  }
  const motions = scheduleMotions(rows, motionContext({
    duration: f.length / 100, detected, evidence: signals, reactions: scheduledReactions, turns, swears: mergedSwears, aiTrack: options.aiTrack,
    controls: options.hasDesk === false ? undefined : drawnControls
  }), options.motionSeed)
  const longRestEnds = rests.filter((r) => r.end - r.start > 21).map((r) => r.end)
  const anchorEnds = anchors.map((r) => r.end)
  const sortedCheers = [...cheers].sort((a, b) => a - b)
  const sortedBlinks = [...blinks].sort((a, b) => a - b)
  const sortedSpikes = [...spikes].sort((a, b) => a - b)

  function pose(t: number, presenceOverride?: AvatarPresence): Partial<AvatarPose> {
    const i = Math.round(100 * t)
    const v = at(i + 2)
    const pulse = (centers: readonly number[], width: number, lag = 0): number =>
      maxBell(centers, i - lag, width)
    const activeReaction = scheduledReactions.find((e) => e.time <= t && t < e.end)
    const game = { ...controls(t) }
    const coverMouth = coverAt(t, game, controls)
    applySweatTypingWarp(game, t, activeReaction, controls, options, coverMouth)
    const snap = (lag: number, width: number): number =>
      maxBell(sortedSpikes, 100 * t - lag, 5, width)
    const exclaim = snap(-2, 12)
    const hype = max(exclaim, pulse(sortedCheers, 19, -1) * 0.82)
    const wow = pulse(longRestEnds, 16, 3) * (1 - hype)
    const beat = pulse(accents, 9, 8)
    const sass = sat(mean(i, 26, 'focus') * 1.7 + 0.38 * (at(i).rate || 0) - 0.15) * (1 - hype) * (1 - wow)
    const blink = (k: number): number => maxBell(sortedBlinks, i - k, 3.3, 5.1)
    const open = v.jaw < 0.055 || v.seal ? 0 : sat(0.46 * v.jaw + 0.36 * mean(i + 2, 2, 'jaw') + 0.18 * mean(i + 2, 4, 'jaw') + 0.12 * hype)
    const spread = sat(mean(i + 2, 3, 'spread') * 1.64 + 0.36 * hype)
    const round = sat(mean(i + 2, 3, 'round') * 1.88)
    const rawBrow = mean(i, 8, 'tone') * 0.64 + 0.16 * beat + exclaim
    const rawBounce = 0.78 * snap(1, 15) + 0.18 * beat + 0.23 * wow
    const fused = blendAiSpeechPose({ open, spread, round, hype, sass, brow: rawBrow, bounce: rawBounce }, options.aiTrack, t)
    const gesture = direct(t, game, beat, exclaim, fused.sass, coverAt)
    // Let the embarrassed tuck take precedence over automatic nods.
    gesture.pitch *= 1 - 0.8 * coverMouth
    gesture.roll *= 1 - 0.8 * coverMouth
    const q: Partial<AvatarPose> = {
      hype: fused.hype,
      wow,
      sass: fused.sass,
      open: fused.open,
      spread: fused.spread,
      round: fused.round,
      ...game,
      ...gesture,
      coverMouth,
      exclaim,
      pupil: 0.29 * snap(1, 16) - 0.12 * snap(-8, 3),
      blinkL: blink(0) * (1 - exclaim) * (1 - coverMouth),
      blinkR: blink(1.6) * 0.99 * (1 - exclaim) * (1 - coverMouth),
      earL: -0.55 * pulse(sortedBlinks, 6, 12) + 0.71 * snap(-3, 9),
      earR: 0.3 * fused.sass + 0.46 * pulse(sortedBlinks, 8, -4) - 0.12 * beat + 0.84 * snap(-1, 9),
      brow: fused.brow,
      bounce: fused.bounce,
      breath: 0.68 * pulse(anchorEnds, 22, -7) - 0.31 * mean(i, 25, 'power') + 0.12 * sin(t * 1.7)
    }
    const out = sampleMotions(react(q, t, activeReaction), t, motions)
    const activePresence = presenceOverride ?? options.presence
    if (activePresence && activePresence !== 'steady') {
      const sp = sampleStagePresence(stagePresence, t, activePresence)
      if (sp.stageZoom !== 0) out.stageZoom = sp.stageZoom
      if (sp.stageFade !== 0) out.stageFade = sp.stageFade
    }
    return out
  }
  return { frames: f, turns, reactions: scheduledReactions, motions, stagePresence, pose }
}

export function perform(
  samples: Float32Array | readonly number[], rate = 16000,
  controls: GameController | ((t: number) => Partial<GameControlPose>) = () => ({}),
  score?: readonly DirectionKey[], options: AvatarPerformanceOptions = {}
): AvatarPerformance {
  return performFromRawFrames(extractRawSpeechFrames(samples, rate), controls, score, options)
}

export function applyAvatarSettings(
  base: Partial<AvatarPose>, settings: AvatarSettings, time: number, spanDuration = 0, box?: DroneBox
): Partial<AvatarPose> {
  const expr = settings.expressionStrength
  const head = settings.headMotion
  const coverMouth = sat(base.coverMouth ?? 0)
  const rawYaw = (base.yaw ?? 0) * head
  const pawL = (base.pawL ?? 0) * head
  const pawR = (base.pawR ?? 0) * head
  const roam = scheduleScreenRoam(spanDuration, settings.droneSeed, settings.pet, box)
  const comedy = scaleComedyChannels(base, settings, roamMotionGuard(time, roam))
  return applyDroneEvent({
    ...base,
    ...comedy,
    hat: settings.hat,
    glasses: settings.glasses,
    neckwear: settings.neckwear,
    pet: settings.pet,
    desk: settings.desk,
    lighting: settings.lighting,
    time,
    fluffScale: settings.fluffiness,
    coverMouth,
    yawn: sat((base.yawn ?? 0) * expr),
    curious: sat((base.curious ?? 0) * expr),
    expressionStrength: expr,
    headMotion: head,
    open: sat((base.open ?? 0) * Math.min(1.25, 0.4 + 0.6 * expr)),
    spread: sat((base.spread ?? 0) * expr),
    round: sat((base.round ?? 0) * expr),
    hype: sat((base.hype ?? 0) * expr),
    wow: sat((base.wow ?? 0) * expr),
    sass: sat((base.sass ?? 0) * expr),
    exclaim: sat((base.exclaim ?? 0) * expr),
    brow: (base.brow ?? 0) * expr,
    earL: (base.earL ?? 0) * expr,
    earR: (base.earR ?? 0) * expr,
    yaw: max(-90, min(90, rawYaw)),
    pitch: (base.pitch ?? 0) * head,
    roll: (base.roll ?? 0) * head,
    follow: (base.follow ?? 0) * head,
    bounce: (base.bounce ?? 0) * head,
    crane: (base.crane ?? 0) * head,
    // Motion channels (motions.ts) follow the same sliders: the whisker quiver is expression, worn accessories move with the head.
    ripple: (base.ripple ?? 0) * expr,
    hatTilt: (base.hatTilt ?? 0) * head,
    hatBob: (base.hatBob ?? 0) * head,
    clothSway: (base.clothSway ?? 0) * head,
    wingFlap: (base.wingFlap ?? 0) * head,
    pawL,
    pawR,
    // A lifting paw lets go: the key under the keyboard paw (pawR) and the button under the mouse paw spring back.
    press: (base.press ?? 0) * (1 - smooth(0, 0.1, pawR)),
    click: (base.click ?? 0) * (1 - smooth(0, 0.1, pawL))
  }, settings, time, spanDuration, box)
}
