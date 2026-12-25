import { blend4, cos, mix, PI, samplePath3, sin, smooth, tau, type Mesh } from './mesh'
import { materials } from './finishes'
import { neckFit, packFrame } from './fit'
import { collectibleOrder, drawUnitLabel, drawPin } from './insignia'
import { buckle, cushion, dye, effectiveSegs, ruledRibbon } from './tailoring'
import type { AvatarPose, BodyTransform, ItemContext, ItemDrawers, Transform3, Vec3, Vec4 } from './types'

const mainTextile = dye('#303633', 19)
const oliveGusset = dye('#626344', 19)
const leather = dye('#ad8053', 16)
const piping = dye('#c8c5af', 19)
const tabDark = dye('#272d2e', 1)
const buckleMetal = dye('#807868', 27)
const bedMat = dye('#242c30', 19)
const padMat = dye('#323832', 19)
const greyShoulder = dye('#616966', 23)
const lipPale = dye('#d2d4c9', 23)
const insertBlack = dye('#152530', 1)
const displayField = dye('#0d4558', 23)
const displayInk = dye('#a2f0f4', 22)
const cyanDot = dye('#31d8db', 22)
const lampArm = dye('#384047', 27)
const lampYellow = dye('#d8a039', 23)
const lampQuartz = dye('#9764fa', 20)
const lampStrip = dye('#d9beff', 22)
const lampCopper = dye('#c87948', 7)
const apLow = dye('#743bd9', 'glow')
const apHigh = dye('#ceacff', 'glow')

const strapRows: readonly (readonly [number, number, number])[] = [
  [2.45, 563, 29], [1.99, 571, 29], [1.56, 585, 30], [0.97, 596, 35],
  [0.53, 627, 35], [0.39, 662, 30], [0.22, 688, 30], [0, 704, 30]
]
const strapDScale: readonly number[] = [0, 0, 0.27, 0.31, 0.51, 0.35, 0.15, 0]

function strapStation(
  s: number, b: number, idx: number, D: number,
  K: Transform3, W: (a: number, y: number, d: number) => Vec3
): Vec3 {
  if (idx === 0) return K([s * (88 + 14 * b), -32, 31])
  const [a, baseY, d] = strapRows[idx - 1] ?? [0, 704, 30]
  const y = baseY + (strapDScale[idx - 1] ?? 0) * D
  const k = smooth(1.56, 0, a)
  const angle = s * (a - 0.072 * b * (1 - k) + 0.055 * b * k * smooth(0, 0.48, a))
  return W(angle, y + b * (17 - 7 * k), d)
}

/** A point of the shoulder strap on side s, across it at b (-1..1) and along it at v (0 back, 1 chest). */
export function strapPoint(s: number, b: number, v: number, D: number, K: Transform3, W: (a: number, y: number, d: number) => Vec3): Vec3 {
  const pos = v * 8
  const i = Math.min(7, Math.floor(pos))
  const p0 = strapStation(s, b, i, D, K, W)
  const p1 = strapStation(s, b, i + 1, D, K, W)
  const k = pos - i
  return [mix(p0[0], p1[0], k), mix(p0[1], p1[1], k), mix(p0[2], p1[2], k)]
}

function drawStrapRibbon(
  m: Mesh, s: number, D: number, K: Transform3, W: (a: number, y: number, d: number) => Vec3, panelled: boolean
): void {
  const bSample = (b: number, v: number): Vec3 => strapPoint(s, b, v, D, K, W)
  const rows = panelled ? 32 : 28
  if (panelled) {
    // Cut the leather and gusset into the same 32 rows as the piping, with no overlapping fabric.
    const panel = (start: number, end: number, mat: Vec4): void => {
      ruledRibbon(m, 6, end - start, (u, v) => bSample(mix(-0.88, 0.88, u), mix(start, end, v) / rows),
        (u, v) => [u * 6, (end - start) * v], mat, s < 0)
    }
    panel(0, 4, bedMat)
    panel(4, 17, oliveGusset)
    panel(17, 20, leather)
    panel(20, rows, dye('#4d554c', 'canvas'))
  } else {
    ruledRibbon(m, 6, rows, (u, v) => bSample(mix(-0.88, 0.88, u), v), (u, v) => [u * 6, v * 28], mainTextile, s < 0)
  }
  for (const edge of [-1, 1]) {
    const b0 = edge < 0 ? -1 : 0.88
    const b1 = edge < 0 ? -0.88 : 1
    ruledRibbon(m, 1, rows, (u, v) => bSample(mix(b0, b1, u), v), (u, v) => [u, v * 20], piping, s < 0)
  }
  if (panelled) return
  // Subdued olive canvas gusset and tan leather keeper around station 5.
  ruledRibbon(m, 2, 6, (u, v) => bSample(mix(-0.34, 0.34, u), mix(0.22, 0.58, v)), (u, v) => [u * 2, v * 8], oliveGusset, s < 0)
  ruledRibbon(m, 4, 3, (u, v) => bSample(mix(-0.92, 0.92, u), mix(0.55, 0.64, v)), (u, v) => [u * 2, v * 2], leather, s < 0)
  // Dark fabric yoke closing rear strap root into the bed.
  ruledRibbon(m, 2, 3, (u, v) => {
    const a = K([s * mix(74, 102, u), -32, 31])
    const b = strapStation(s, mix(-0.9, 0.9, u), 1, D, K, W)
    return [mix(a[0], b[0], v), mix(a[1], b[1], v), mix(a[2], b[2], v)]
  }, (u, v) => [u, v], bedMat, s < 0)
}

function drawDockStack(m: Mesh, K: Transform3): void {
  cushion(m, K, [0, 4, 35], [83, 66, 10], padMat, 0.5, 5)
  cushion(m, K, [0, 0, 0], [104, 84, 38], bedMat, 0.53, 8)
  cushion(m, K, [0, -3, -26], [93, 72, 17], greyShoulder, 0.58, 6)
  cushion(m, K, [0, -4, -40], [80, 61, 8], lipPale, 0.48, 6)
  cushion(m, K, [0, -4, -47], [71, 53, 4], insertBlack, 0.46, 5)
  cushion(m, K, [0, -11, -51], [46, 34, 2], displayField, 0.36, 5)
  // Rear display reads upright from behind: K([-x, y - 11, -54]).
  drawUnitLabel(m, ([x, y, z]) => K([-x, y - 11, z - 54]), 65, 23, displayInk, m.detail >= 0.5)
  for (const s of [-1, 1]) {
    cushion(m, K, [s * 52, -11, -54], [2.5, 26, 2], greyShoulder, 0.4, 4)
  }
  for (const x of [-18, 0, 18]) {
    cushion(m, K, [x, 34, -52], [6, 2, 1.5], cyanDot, 0.4, 4)
  }
  cushion(m, K, [0, -82, -12], [28, 4, 9], bedMat, 0.4, 4)
  cushion(m, K, [0, -86.5, -12], [15.5, 1.2, 1.5], cyanDot, 0.4, 4)
  // Lateral leather keepers & all 6 collectible badges.
  for (const s of [-1, 1]) {
    cushion(m, K, [s * 99, 0, -9], [6, 62, 19], leather, 0.38, 5)
    const baseIdx = s < 0 ? 0 : 3
    const ys = [-39, 0, 39]
    ys.forEach((py, row) => {
      const badgeId = collectibleOrder[baseIdx + row]
      if (!badgeId) return
      const pinXf: Transform3 = ([x, y, z]) => K([s * (106 + z), py + y, -9 - s * x])
      drawPin(m, pinXf, 13, badgeId)
    })
  }
}

/** Close dark charcoal vest, olive gussets, dorsal drone dock, and 6 collectible badges. */
export function harnessPack(m: Mesh, q: AvatarPose, head: Transform3, body: BodyTransform, light?: ItemContext['light']): void {
  const { D, W, P } = neckFit(q, head, body)
  const K = packFrame(body)
  for (const s of [-1, 1]) drawStrapRibbon(m, s, D, K, W, q.neckwear === 'alley-harness-pack')
  const tabPos = P(0, 704, 34)
  const tabXf: Transform3 = ([x, y, z]) => [tabPos[0] + x, tabPos[1] + y, tabPos[2] + z]
  cushion(m, tabXf, [0, 0, 0], [20, 11, 4], tabDark, 0.42, 4)
  buckle(m, tabXf, [0, 0, 4], 13, 6, 2, buckleMetal)
  if (light) {
    // Repeat the dock's charge indicator on the chest buckle, five pulses per loop.
    const pulse = (0.5 + 0.5 * cos(tau * q.time * 0.5)) ** 2
    const led: Vec4 = [0.12, mix(0.36, 0.95, pulse), mix(0.4, 1, pulse), materials.led]
    cushion(m, tabXf, [0, 0, 7], [10, 4.5, 2], led, 0.4, 5)
    light(tabXf, [0, 0, 8], 16, led, 2.8 * pulse)
  }
  drawDockStack(m, K)
}

const armWaypoints: readonly Vec3[] = [
  [-86, -44, 0], [-152, -62, -10], [-206, -94, -5], [-222, -143, 12]
]

const sampleArm = (t: number): Vec3 => samplePath3(armWaypoints, t, [0, 0, 0])

/** Harness plus viewer-left mounted UV lamp, lavender quartz core, and copper helix. */
export function lampPack(c: ItemContext): void {
  const { m, q, head, body } = c
  harnessPack(m, q, head, body)
  const K = packFrame(body)
  m.tube((t) => K(sampleArm(t)), 8, lampArm, 16, 8)
  for (const t of [0.33, 0.67]) m.oval(sampleArm(t), [11, 11, 11], lampArm, K, 5)
  const lamp: Transform3 = ([x, y, z]) => K([-222 + x, -143 + y, z])
  const segs = effectiveSegs(m, 32, 16)
  // Yellow rear barrel z=-8..13.
  m.grid(segs, 4, (u, v) => {
    const a = u * tau
    m.point(lamp([23 * cos(a), 23 * sin(a), mix(-8, 13, v)]), [u, v], lampYellow)
  })
  m.grid(segs, 2, (u, v) => {
    const a = u * tau
    m.point(lamp([mix(0.1, 23, v) * cos(a), mix(0.1, 23, v) * sin(a), -8]), [u, v], lampYellow)
  })
  // Gaskets at z=14 and z=51.
  for (const gz of [14, 51]) {
    m.tube((u) => lamp([20 * cos(u * tau), 20 * sin(u * tau), gz]), 3.5, tabDark, Math.min(segs, 24), 5)
  }
  // Opaque lavender quartz core z=14..51 + white-violet highlight strip + copper helix.
  m.grid(Math.min(segs, 20), 4, (u, v) => {
    const a = u * tau
    m.point(lamp([11 * cos(a), 11 * sin(a), mix(14, 51, v)]), [u, v], lampQuartz)
  })
  ruledRibbon(m, 1, 4, (u, v) => lamp([mix(-1.8, 1.8, u), 11.4, mix(15, 50, v)]), (u, v) => [u, v], lampStrip)
  m.tube((t) => lamp([16 * cos(8 * PI * t), 16 * sin(8 * PI * t), 16 + 33 * t]), 1.9, lampCopper, 48, 5)
  // Polished reflector tapering 24 -> 19 over z=56..68.
  m.grid(segs, 4, (u, v) => {
    const a = u * tau
    const r = mix(24, 19, v)
    m.point(lamp([r * cos(a), r * sin(a), mix(56, 68, v)]), [u, v], buckleMetal)
  })
  // The UV aperture breathes three times per 10 s. It sits behind the shoulders, so it casts no light on the cat.
  const pulse = 0.52 + 0.14 * cos(tau * q.time * 0.3)
  m.grid(Math.min(segs, 24), 3, (u, v) => {
    const a = u * tau
    const r = mix(0.1, 16, v)
    const glow = blend4(apLow, apHigh, pulse + 0.18 * sin(5 * a))
    m.point(lamp([r * cos(a), r * sin(a), mix(68, 67, v)]), [u, v], glow)
  }, true)
}

export const harnessPackItems = {
  'alley-harness-pack': { draw: (c) => { harnessPack(c.m, c.q, c.head, c.body, c.light) } },
  'neon-lamp-pack': { draw: lampPack }
} satisfies ItemDrawers
