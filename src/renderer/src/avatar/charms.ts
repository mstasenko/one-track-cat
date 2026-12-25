import { glowOf } from './pets/kit'
import { add, cos, mix, PI, rotate, scale, sin, sub, tau, type Mesh } from './mesh'
import { materials, paint } from './finishes'
import { hangingP, knotFrame, neckFit } from './fit'
import { palettes } from './palettes'
import { cushion, dye, polyFan } from './tailoring'
import type { AvatarPose, ItemContext, ItemDrawers, Transform3, Vec3, Vec4 } from './types'

// Neck items of the alley, neon and school themes: cords and bands that follow the neck surface, charms that hang
// from the throat, and wrapped scarves. Every swing closes on the 10 s avatar clock.

/** Swing of a hanging charm about its loop: head roll plus a slow sway that closes in 10 s (2 cycles). */
export function charmSwing(q: AvatarPose, amount: number): Transform3 {
  return rotate(0, 0, amount * (0.012 * q.roll + 0.12 * sin(tau * q.time * 0.2)))
}

/**
 * Returns a way to tie the cord to a swinging charm, which sits farther forward in the knot frame. The ring starts
 * and ends at angle `start` (0 is the throat), where a noisy finish shows its uv seam: PI hides it at the nape.
 */
export function neckCord(c: ItemContext, radius: number, mat: Vec4, drop = 19, start = 0): (to: Vec3, angle?: number) => void {
  const { W } = neckFit(c.q, c.head, c.body)
  const at = (a: number): Vec3 => W(a, 562 + drop * cos(a), 7 + radius)
  c.m.tube((u) => at(start + tau * u), radius, mat, 64, radius >= 2 ? 6 : 4)
  return (to, angle = 0) => {
    const from = at(angle)
    const span = sub(to, from)
    c.m.tube((t) => add(from, scale(span, t)), radius, mat, 2, 5)
  }
}

/** neckCord as a ribbed band whose uv runs `periods` two-ink pattern periods round the neck (tubes carry no
 * pattern: their uv spans one unit). */
export function neckBand(c: ItemContext, radius: number, ink: { mat: Vec4; flow: Vec4 }, drop = 19, periods = 16): void {
  const { W } = neckFit(c.q, c.head, c.body)
  c.m.grid(96, 6, (u, v) => {
    const a = tau * u
    const b = tau * v
    c.m.point(W(a, 562 + drop * cos(a) + radius * sin(b), 7 + radius + radius * cos(b)), [8 * periods * u, 2 * v], ink.mat, ink.flow)
  })
}

/** Frame of a charm hanging from the throat knot, `down` units below it, scaled and swinging. */
export function hanging(c: ItemContext, down: number, size: number, amount = 1): Transform3 {
  const knot = knotFrame(c)
  const swing = charmSwing(c.q, amount)
  return (p) => knot(add([0, down, 10], swing(scale(p, size))))
}

/** Bridge the depth between the fitted cord and the moving charm, even at the top of its swing. */
export function tether(c: ItemContext, end: Vec3, mat: Vec4, radius: number, drop = 19): void {
  const { W } = neckFit(c.q, c.head, c.body)
  const start = W(0, 562 + drop, 7 + radius)
  c.m.tube((t) => add(scale(start, 1 - t), scale(end, t)), 2.8, mat, 3, 6)
}

function fishbonePendant(c: ItemContext): void {
  const { m } = c
  const [, oat, ink] = palettes.A6
  const cord = dye(oat, 'canvas')
  neckCord(c, 2.8, cord)
  const fish = hanging(c, 4, 1.6)
  const bone = dye('#ece5d3', 'enamel')
  tether(c, fish([0, 16, 0]), cord, 2.8)
  m.tube((t) => fish([mix(-22, 22, t), 16, 0]), 2.2, bone, 10, 6)
  m.oval([-26, 16, 0], [9, 7, 3.5], bone, fish, 6)
  m.oval([-29, 14, 3], [1.6, 1.6, 1], dye(ink, 'enamel'), fish, 4)
  polyFan(m, fish, [[20, 16], [33, 5], [30, 16], [33, 27]], bone, 0)
  for (const x of [-14, -6, 2, 10]) {
    for (const s of [-1, 1]) m.tube((t) => fish([x + 3 * t, 16 + s * 10 * t, 0]), 2.3, bone, 3, 5)
  }
}

function key(m: Mesh, xf: Transform3, mat: Vec4): void {
  m.tube((t) => xf([6 * cos(tau * t), 8 + 6 * sin(tau * t), 0]), 2.4, mat, 24, 6)
  m.tube((t) => xf([0, 14 + 26 * t, 0]), 2.6, mat, 4, 6)
  for (const [y, w] of [[31, 7], [38, 10]] as const) cushion(m, xf, [w / 2, y, 0], [w / 2, 2.2, 2], mat, 0.3, 4)
}

function keyRing(c: ItemContext): void {
  const { m, q } = c
  const [, denim, , thread] = palettes.A5
  neckCord(c, 4, dye(denim, 'canvas'))
  const ring = hanging(c, 6, 1.45)
  const steel = dye('#c9ccd2', 'metal')
  tether(c, ring([0, -8, 0]), steel, 4)
  m.tube((t) => ring([8 * cos(tau * t), 8 * sin(tau * t), 0]), 2.6, steel, 32, 6)
  const inks = [dye('#b08a4a', 'metal'), dye('#42637b', 'brushed'), dye(thread, 'brushed')]
  for (let i = 0; i < 3; i += 1) {
    // Each key sways on the ring with its own phase (2 cycles per 10 s) and a fanned rest angle.
    const turn = rotate(0, 0, (i - 1) * 0.42 + 0.1 * sin(tau * (q.time * 0.2 + i / 3)))
    key(m, (p) => ring(add([0, 5, 1.5 * (i - 1)], turn(p))), inks[i] ?? dye(thread, 'metal'))
  }
}

function tickerCollar(c: ItemContext): void {
  const { m, q } = c
  const [, , graphite, signal] = palettes.N2
  neckCord(c, 6.5, dye(graphite, 'rubber'), 21)
  const { W } = neckFit(q, c.head, c.body)
  for (let i = 0; i < 13; i += 1) {
    const a = mix(-1.15, 1.15, i / 12)
    // A bright run scrolls along the dots, 5 passes per 10 s.
    const k = Math.max(0, cos(tau * (q.time * 0.5 - i / 13))) ** 3
    const dot: Vec4 = [mix(0.25, 1, k), mix(0.05, 0.58, k), mix(0.05, 0.21, k), materials.glow]
    m.oval(W(a, 562 + 21 * cos(a), 20), [7, 5, 4], i % 4 ? dot : dye(signal, 'glow'), (p) => p, 8)
  }
  // Its amber light rides the run across the throat and fades out where the run wraps from the last dot to the first.
  const run = (q.time * 6.5 + 0.5) % 13
  const a = mix(-1.15, 1.15, (run - 0.5) / 12)
  c.light((p) => p, W(a, 562 + 21 * cos(a), 32), 12, [1, 0.58, 0.21], 2.4 * sin(PI * run / 13))
}

function libraryKey(c: ItemContext): void {
  const { m } = c
  const [, plum, , , agedBrass] = palettes.W1
  const ribbon = dye(plum, 'velvet')
  const attach = neckCord(c, 2.6, ribbon)
  const big = hanging(c, 10, 1.7, 0.8)
  for (const s of [-1, 1]) attach(big([2 * s, -2.5, 0]), 0.07 * s)
  const iron = dye('#5a5f66', 'brushed')
  // A trefoil bow, a collared shaft and a stepped bit.
  for (let i = 0; i < 3; i += 1) {
    const a = -PI / 2 + (i - 1) * 2.1
    m.tube((t) => big([6 * cos(a) + 5.5 * cos(tau * t), 8 + 6 * sin(a) + 5.5 * sin(tau * t), 0]), 1.6, iron, 14, 4)
  }
  m.tube((t) => big([0, 11 + 45 * t, 0]), 2.4, iron, 4, 6)
  for (const y of [20, 26]) m.tube((t) => big([1.7 * cos(tau * t), y, 1.7 * sin(tau * t)]), 1.5, dye(agedBrass, 'brushed'), 12, 5)
  for (const [w, y] of [[6, 46], [4, 54]] as const) cushion(m, big, [w, y, 0], [w, 2.3, 1.8], iron, 0.3, 5)
}

/** Wrapped scarf from the neck band plus one hanging tail on `side` (+1 viewer right); returns the tail sampler. */
function wrapScarf(c: ItemContext, knit: { mat: Vec4; flow: Vec4 }, side: number, fringe: Vec4): (u: number, t: number, lift?: number) => Vec3 {
  const { m, q } = c
  const { J, P: chest, band } = neckFit(q, c.head, c.body)
  const P = hangingP(q, chest, side * 78, J, 706 - J)
  m.grid(96, 14, (u, f) => m.point(band(tau * (u - 0.5), f, false), [150 * u, 16 * f], knit.mat, knit.flow))
  // The tail lags the roll and sways, 2 cycles per 10 s; clothSway swings it about its root (P).
  const sway = -0.8 * q.roll + 4 * sin(tau * q.time * 0.2)
  const tail = (u: number, t: number, lift = 0): Vec3 => {
    const x = 2 * u - 1
    return P(side * (78 + 31 * x + 13 * t) + sway * t * t, J + (706 - J) * t + 5 * x, 38 + 7 * sin(PI * t) + lift)
  }
  m.grid(22, 24, (u, t) => m.point(tail(u, t), [30 * t, 10 * u], knit.mat, knit.flow), side < 0)
  for (let i = 0; i < 8; i += 1) {
    const root = tail((i + 0.5) / 8, 1)
    m.tube((t) => add(root, [sway * 0.2 * t, 16 * t, 1]), (t) => mix(2.2, 1.4, t), fringe, 3, 4)
  }
  return tail
}

function darnedScarf(c: ItemContext): void {
  const [, brick, oat, ochre] = palettes.A1
  const tail = wrapScarf(c, paint('knit', brick, { second: oat, kind: 'bars' }), 1, dye(oat, 'knit'))
  // Map the patch and its cross-stitch to the scarf so both bend and swing with the tail.
  const patch: Transform3 = ([x, y, z]) => tail(0.46 + x / 62, 0.55 + y / 86, 2 + z)
  cushion(c.m, patch, [0, 0, 0], [19, 16, 2.5], dye(ochre, 'knit'), 0.35, 8)
  for (const s of [-1, 1]) {
    c.m.tube((t) => patch([mix(-12, 12, t), s * mix(-10, 10, t), 3 + 0.8 * s * sin(PI * t)]), 2.45, dye('#502d28', 'silk'), 10, 6)
  }
}

function studyHallScarf(c: ItemContext): void {
  const [, plum, pewter] = palettes.W1
  const knit = paint('knit', plum, { second: pewter, kind: 'double' })
  const tail = wrapScarf(c, knit, -1, dye(pewter, 'knit'))
  // Tuck the loose end through the wrap. Match the tail's top row stitch for stitch.
  const { W, Y } = neckFit(c.q, c.head, c.body)
  c.m.grid(22, 1, (u, v) => {
    const a = mix(-0.21, -0.5, u)
    const p = v ? tail(u, 0) : W(a, Y(a, 0.3, false), 20)
    c.m.point(p, [v - 1, 10 * u], knit.mat, knit.flow)
  }, true)
}

function stringLightsScarf(c: ItemContext): void {
  const { m, q } = c
  const pine = '#095548'
  wrapScarf(c, paint('knit', '#c2223d', { second: pine, kind: 'double' }), -1, dye('#ffedbf', 'knit'))
  const { W, Y } = neckFit(q, c.head, c.body)
  // The strand dips between the shoulders and clears the folded tail on the left.
  const cord = (a: number): Vec3 => W(a, Y(a, 0.36 + 0.17 * cos(7 * a), false), 39 + 5 * cos(a) - 22 * Math.abs(a / 1.45) ** 16)
  m.tube((t) => cord(2.9 * t - 1.45), 2.4, dye(pine, 'rubber'), 80, 5)
  const brass = dye('#cb9041', 'metal')
  const glint = dye('#fff7cc', 'glow')
  for (let i = -4; i <= 4; i += 1) {
    const a = i * 0.32
    const socket = cord(a)
    const at: Transform3 = ([x, y, z]) => add(socket, [x + 0.22 * y * sin(7 * a), y, z + 0.14 * y])
    const k = (0.5 + 0.5 * cos(3 * tau * q.time / 10 - i * 1.4)) ** 2
    const amber = glowOf(i % 2 ? '#ffb739' : '#fff3a4', 0.38 + 0.62 * k)
    m.oval([0, 2, 0], [5, 6, 5], brass, at, 5)
    m.oval([0, 12, 0], [8, 10, 8], amber, at, 9)
    m.oval([-2, 9, 6], [2.5, 3.5, 2.5], glint, at, 4)
    if (i === 0) c.light(at, [0, 12, 0], 28, amber, 0.3 + 0.18 * k)
  }
}

export const charmItems = {
  'christmas-string-lights-scarf': { draw: stringLightsScarf },
  'alley-fishbone-pendant': { draw: fishbonePendant },
  'alley-key-ring': { draw: keyRing },
  'alley-darned-scarf': { draw: darnedScarf },
  'neon-ticker-collar': { draw: tickerCollar },
  'school-knit-scarf': { draw: studyHallScarf },
  'school-library-key': { draw: libraryKey }
} satisfies ItemDrawers
