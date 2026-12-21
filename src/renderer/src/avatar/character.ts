import { paws, peripherals } from './desk'
import { sin, cos, sqrt, abs, max, min, pow, PI, tau, rad, mix, sat, smooth, bell, rgb, add, sub, scale, rotate, profile, num, type Mesh } from './mesh'
import { coverReaction } from './direction'
import { mandible } from './articulation'
import { comb } from './groom'
import { outfit } from './outfit'
import { coatX, earCollar, earTuft, sampleMarking, sculptEars, sculptWhiskersAndFurnishings } from './furnishings'
import { chest, lip, muzzle, neutralPose, pad, sagittal, skull } from './profiles'
import type { AvatarPose, CatProfile, Transform3, Vec2, Vec3, Vec4 } from './types'

export { neutralPose } from './profiles'

const col = (s: string, type = 1): Vec4 => [...rgb(s), type]

type FurFn = (p: Vec3, u: number, v: number, len: number, dir: Vec3, shade?: number, tint?: Vec3, material?: number) => void
type BodyFn = (p: Vec3, mount?: number, hover?: boolean) => Vec3
type LidFn = (s: number, t: number, lower: boolean, rest?: boolean) => number
type FaceFn = (s: number, a: number, y: number, lower: boolean, l?: number, socket?: number, section?: number[]) => Vec3
type BreastSample = [Vec3, number, number, number, Vec3, number, Vec3]
type BreastFn = (a: number, y: number, inset?: number) => BreastSample

export interface RigContext {
  m: Mesh
  cat: CatProfile
  q: AvatarPose
  width: number
  lift: number
  turn: number
  yaw: number
  shoulderYaw: number
  pitch: number
  spin: Transform3
  head: Transform3
  body: BodyFn
  fur: FurFn
  breast: BreastFn
  jaw: (x: number, y: number, z: number, l: number, lower: boolean) => Vec2
  lid: LidFn
  eyeZ: (x: number, y: number) => number
  face: FaceFn
  coat: Vec3
  cheek: Vec3
  earTint: Vec3
  white: Vec3
  eh: number
  es: number
  hatOn: boolean
}

const eyeX = 82
const eyeW = 36
const oralSteps = 18

function createBreastSampler(
  cat: CatProfile,
  q: AvatarPose,
  body: BodyFn,
  jaw: RigContext['jaw'],
  spin: Transform3,
  coat: Vec3,
  white: Vec3
): BreastFn {
  const patchSize = min(1.5, sqrt(cat.chest.coverage / 0.106))
  const patchX = cat.chest.offset[0] * 140 + 15
  const patchY = 670 + (cat.chest.offset[1] - 2) * 84
  let previous = Number.NaN
  let chestSection: number[] = []
  // Continue the shoulder section up into the nape without pinching its width.
  return (a, y, inset = 0) => {
    const sample = y < 562 ? 514 + max(0, y - 466) ** 2 / 192 : y
    if (sample !== previous) {
      chestSection = profile(chest, sample)
      previous = sample
    }
    const [w = 0, d = 0, c = 0] = chestSection
    const x = sin(a) * (w - inset)
    const z = c + (d - inset) * cos(a)
    let X = x + 512
    let Y = y
    if (patchSize > 0.23 && abs(x - patchX) < 125 && abs(y - patchY) < 130) {
      const f = smooth(127, 83, Math.hypot(x - patchX, y - patchY))
      X = mix(X, 544 + (x - patchX) / max(0.42, patchSize), f)
      Y = mix(y, 671 + (y - patchY) / max(0.42, patchSize), f)
    }
    const patch = cos(a) > 0 && patchSize > 0.23 ? smooth(1.57, 0.58, abs((x - patchX) / 65) + abs((y - patchY) / 67)) : 0
    const shade = (0.58 + 0.42 * smooth(480, 589, y)) * (1 - 0.2 * smooth(780, 885, y))
    const throat = body([x, y, z])
    if (q.open && y < 660 && cos(a) > 0.15) {
      const weight = smooth(660, 504, y) * smooth(0.15, 0.95, cos(a))
      const [jy, jz] = jaw(abs(x), y, z - 53, 50, true)
      const offset = spin([0, jy - y, jz - z + 53])
      throat[0] += weight * offset[0]
      throat[1] += weight * offset[1]
      throat[2] += weight * offset[2]
    }
    const tint: Vec3 = [mix(coat[0], white[0], patch), mix(coat[1], white[1], patch), mix(coat[2], white[2], patch)]
    return [throat, X, 560 + abs(Y - 560), 9, [sin(a) * 0.48, 1, 0.05], shade, tint]
  }
}

function sculptTorsoAndArms(ctx: RigContext): [number, number][] {
  const { m, q, body, fur, head, breast } = ctx
  // Both grids sample the same shoulder below the ruff; cross radii gradually to prevent gaps.
  m.grid(112, 60, (u, v) => {
    const y = mix(588, 909, v)
    fur(...breast((u - 0.5) * tau, y, 1.1 * smooth(624, 588, y)))
  })
  const palm = paws(m, q, body, fur, head)
  return palm ? [palm] : []
}

function sculptFaceSkin(ctx: RigContext, extra: [number, number][]): void {
  const { m, cat, q, width, turn, yaw, shoulderYaw, spin, lid, face, fur, breast, coat, cheek, hatOn } = ctx
  const dressed = q.neckwear !== 'none'
  const straps = q.neckwear === 'stray-harness'
  const temple = 1.5 + 0.28 * turn
  const cuts = [0, Math.asin(46 / 180), Math.asin(118 / 180), PI / 2, PI]
  const steps = [oralSteps, 40, 26, 40]
  const regionRows = [38, 40, 48]
  const rows = (n: number): number => max(3, Math.ceil(n * min(m.detail, 1)))
  const jawRows = rows(25)
  const neckRows = rows(48)
  const mouthX = (u: number): number => width * sin(u * PI / 2)
  for (const s of [-1, 1]) {
    for (let part = 0; part < 4; part += 1) {
      for (let region = 0; region < 3; region += 1) {
        const lower = region === 2
        const first = m.count
        const skinCoordinates = (u: number, rawV: number, j: number) => {
          const v = lower ? j / jawRows : rawV
          const a = mix(num(cuts, part), num(cuts, part + 1), u)
          const back = a > PI / 2
          const eyeT = part === 1 ? -cos(PI * u) : 0
          let A = part === 1 ? Math.asin((eyeX + eyeW * eyeT) / 180) : a
          if (part < 2 && region > 0) {
            const x = 180 * sin(A)
            const edgeX = part === 0 ? mouthX(u) : x + (width - 46) * smooth(98, 46, x)
            A = Math.asin(mix(x, edgeX, lower ? smooth(0.59, 0, v) : smooth(0.65, 1, v)) / 180)
          }
          const xx = 180 * sin(A)
          const edge = part === 1 ? lid(s, eyeT, region > 0) : part === 0 ? 370.6 : 359.4
          const base = part === 1 ? lid(s, eyeT, region > 0, true) : edge
          const seam = back ? mix(lip(180), 479, smooth(0, -0.75, cos(A))) : lip(xx)
          // Extend occiput from behind ears, cheeks from lower jowls, throat below chin.
          const side = smooth(0.42, 1.26, A)
          const nape = smooth(1.03, 2.55, A)
          const start = 541 - 106 * side - 103 * nape
          const span = 12 + 59 * side
          const end = mix(dressed ? 589 : 613, dressed ? 574 : 604, side)
          const h = region === 0 ? mix(232, edge, v) : !lower ? mix(edge, seam, v)
            : j <= jawRows ? mix(seam, 555, v) : mix(555, 624, (j - jawRows) / (neckRows - jawRows))
          const t = sat((h - start) / (end - start))
          const blend = smooth(0, 1, t + t * (1 - t) * (1 - side))
          const y = h <= start ? h : start + span * 0.5 * (1 - (1 - sat((h - start) / span)) ** 2)
          const V = region === 0 ? y + v * (base - edge) : lower ? y : y + mix(base - edge, 0, v)
          return { A, back, xx, edge, seam, side, start, h, t, blend, y, V }
        }
        m.grid(num(steps, part), num(regionRows, region), (u, rawV, _i, j) => {
          const { A, back, xx, edge, seam, side, start, h, t, blend, y, V } = skinCoordinates(u, rawV, j)
          // Texture coordinates use the resting lid. Reuse that section only
          // when the animated skin is at the same height.
          const section = profile(skull, V)
          const U = coatX(A, V, section)
          const socket = back ? 100 : Math.hypot(max(0, abs(xx - eyeX) - eyeW), y - edge)
          const nose = bell(xx / 38) * bell((V - 440) / 27)
          const lipFade = back ? 1 : 1 - (0.92 - 0.82 * turn * (1 - q.open)) * bell((y - seam) / 9) * smooth(95, 54, xx)
          const length = (5.2 + 1.1 * bell((V - 426) / 50) + 1.95 * smooth(0.68, 0.26, cos(A))) * mix(0.11, 1, smooth(1, 13, socket)) * (1 - 0.98 * nose) * lipFade
          const sweep = 0.32 + 0.67 * bell((V - 409) / 72)
          const dir: Vec3 = spin([s * sweep * cos(A), 0.69 * Math.tanh((V - 350) / 48) + 0.34 * smooth(0.6, -0.7, cos(A)), -0.24 - sweep * sin(A)])
          const mark = sampleMarking(cat, s, U, V)
          const rear = smooth(0.74, -0.58, cos(A))
          const cheekMix = bell((V - 413) / 59)
          const tint: Vec3 = [
            mix(mix(coat[0], cheek[0], cheekMix), num(mark, 0) / 255, 0.67 * (1 - rear)),
            mix(mix(coat[1], cheek[1], cheekMix), num(mark, 1) / 255, 0.67 * (1 - rear)),
            mix(mix(coat[2], cheek[2], cheekMix), num(mark, 2) / 255, 0.67 * (1 - rear))
          ]
          if (cat.side && coat[0] > coat[2] * 1.5) {
            const fall = smooth(0.54, 0.93, A) * smooth(1.95, 1.06, A)
            const dy = V - 386 + 50 * (A - 1)
            const bar = bell(dy / 11) + 0.82 * bell((dy - 41 - 8 * sin(5 * A)) / 12)
            const bib = smooth(410, 506, V) * smooth(1.37, 0.27, A)
            const bibRgb: Vec3 = [0.89, 0.76, 0.66]
            for (let i = 0; i < 3; i += 1) tint[i] = mix(num(tint, i) * (1 - 0.38 * fall * bar), num(bibRgb, i), bib)
          }
          const point = face(s, A, y, lower, h - seam, socket, y === V ? section : undefined)
          const X = 512 + s * U + 3 * bell(U / 130)
          const shade = mix(1 + 0.45 * pad(U, V) + 0.54 * bell(U / 55) * bell((V - 516) / 22), 0.86, rear)
          if (!hatOn && h < 332) {
            const cuff = earCollar(A, h, temple)
            if (cuff) {
              const flow = earTuft(spin, s, A)
              for (let k = 0; k < 3; k += 1) dir[k] = mix(num(dir, k), num(flow, k), cuff)
              fur(point, X, V, length + 3.5 * cuff, dir, shade + 0.14 * cuff, tint)
              return
            }
          }
          if (h <= start) {
            fur(point, X, V, length, dir, shade, tint)
            return
          }
          const angle = s * A + yaw - shoulderYaw
          const [root, bx, by, len, grow, tone, baseCoat] = breast(angle, h, 1.1 * smooth(588, 624, h) + (straps ? 15 * bell((h - 493) / 47) : 0))
          const loose = 4 * blend * (1 - blend)
          const transition = smooth(0, 1, t)
          const waist = (21 - 17 * turn) * sin(A) * bell((h - 525) / 46) * smooth(0, 0.52, t) * (1 - transition)
          const droop = spin([-s * waist, (h - y) * side * (1 - blend), -(24 - 17 * q.open) * loose * (1 - side)])
          const ruff = smooth(0, 0.44, t) * (dressed ? smooth(561, straps ? 439 : 494, h) : smooth(609, 526, h))
          const flow = spin([s * 0.12 * sin(A), 1, -0.22 - 0.43 * sin(A)])
          for (let k = 0; k < 3; k += 1) {
            point[k] = mix(point[k] ?? 0, root[k] ?? 0, blend) + (droop[k] ?? 0)
            dir[k] = mix(mix(dir[k] ?? 0, grow[k] ?? 0, transition), flow[k] ?? 0, ruff)
            tint[k] = mix(tint[k] ?? 0, baseCoat[k] ?? 0, transition)
          }
          fur(point, mix(X, bx, transition), mix(V, h, transition) + transition * (by - h) * smooth(560, 594, h),
            mix(length, len, transition) + ruff * 8, dir, mix(shade, tone, transition) + loose * 0.09, tint)
        }, s < 0)
        if (lower) extra.push([first + 6 * rows(num(steps, part)) * jawRows, m.count])
      }
    }
  }
}

function sculptEyes(ctx: RigContext): void {
  const { m, cat, q, head, lid, eyeZ, turn, yaw, pitch } = ctx
  const iris = rgb(cat.iris)
  for (const s of [-1, 1]) {
    const cornea = (t: number, v: number): Vec3 => {
      const x = eyeX + eyeW * t
      const y = mix(lid(s, t, false), lid(s, t, true), v)
      const rise = 7 * turn * (1 - t * t) * 4 * v * (1 - v) * (1 - sat(q.blink + (s < 0 ? q.blinkL : q.blinkR)))
      return [s * x, y, eyeZ(x, y) + 1.4 + rise]
    }
    if (q.blink + (s < 0 ? q.blinkL : q.blinkR) < 0.997) {
      m.grid(40, 24, (u, v) => {
        const [x, y, z] = cornea(-cos(PI * u), v)
        m.point(head([x, y, z]), [(x - s * eyeX + 4 * s) / 35, (y - 365) / 30], [...iris, 2],
          [q.gazeX - 0.31 * sin(yaw), q.gazeY - 0.28 * sin(pitch), 0.98 + q.pupil + 0.26 * q.hype + 0.15 * q.wow - 0.1 * q.sass, v])
      }, s < 0)
    }
    for (const low of [0, 1]) {
      m.tube((u) => {
        const [x, y, z] = cornea(-cos(PI * u), low)
        return head([x, y, z + 1])
      }, (u) => (low ? 1.65 : 3.45) * (0.45 + 0.55 * sin(PI * u)), col(low ? '#241e22' : '#0c0a10'), 40, 7)
    }
  }
}

function sculptTooth(
  m: Mesh,
  spin: Transform3,
  anchor: Vec3,
  s: number,
  low: boolean,
  radius: number,
  length: number,
  depth: number,
  sharp: boolean,
  tiltX: number,
  segsU: number,
  segsV: number
): void {
  const tint: Vec4 = low ? [0.87, 0.84, 0.78, 12] : [0.95, 0.93, 0.87, 12]
  const dirY = low ? -1 : 1
  m.grid(segsU, segsV, (u, v) => {
    const profileR = sharp ? pow(1 - v, 0.58) : pow(1 - 0.78 * v * v, 0.52)
    const rx = radius * profileR
    const rz = radius * (sharp ? 0.92 : 0.76) * profileR
    const a = u * tau
    // Slight lingual curve keeps canines tucked neatly behind the opposing lip.
    const dx = rx * cos(a) + tiltX * v * v - s * (sharp ? 0.55 : 0) * v * v
    const dy = dirY * v * length
    const dz = rz * sin(a) - (sharp ? 1.8 : 0.7) * v * v - depth
    m.point(add(anchor, spin([dx, dy, dz])), [u, v], tint)
  }, !low)
}

function sculptTeeth(
  m: Mesh,
  q: AvatarPose,
  turn: number,
  spin: Transform3,
  lipEdge: (t: number, low: boolean) => Vec3
): void {
  const yawn = q.yawn ?? 0
  const reveal = smooth(0.16, 0.44, q.open) * (1 - 0.32 * q.round)
  if (reveal <= 0) return
  const spanScale = 0.62 + 0.38 * smooth(0.22, 0.76, q.open) + 0.16 * yawn
  const zBack = 2.0 + 1.6 * turn
  // Upper and lower canine fangs (lower sit slightly medial to interlock behind uppers).
  for (const s of [-1, 1]) {
    const upLen = 9.4 * reveal * spanScale
    const loLen = 8.1 * reveal * spanScale
    sculptTooth(m, spin, lipEdge(s * 0.46, false), s, false, 2.55 * reveal, upLen, zBack + 0.8, true, -s * 0.45, 8, 5)
    sculptTooth(m, spin, lipEdge(s * 0.35, true), s, true, 2.15 * reveal, loLen, zBack + 1.3, true, -s * 0.3, 8, 5)
  }
  // Six tiny upper and six tiny lower feline incisors between the canines.
  const incisorScale = smooth(0.26, 0.62, q.open) * (1 - 0.35 * q.round) * (0.78 + 0.22 * smooth(0.45, 0.85, q.open))
  if (incisorScale > 0) {
    for (let i = 0; i < 6; i += 1) {
      const slot = (i - 2.5) / 2.5
      const s = slot < 0 ? -1 : 1
      sculptTooth(m, spin, lipEdge(slot * 0.25, false), s, false, 1.38 * incisorScale, 4.1 * incisorScale, zBack + 0.7, false, 0, 6, 3)
      sculptTooth(m, spin, lipEdge(slot * 0.20, true), s, true, 1.18 * incisorScale, 3.4 * incisorScale, zBack + 1.3, false, 0, 6, 3)
    }
  }
  // Small side premolars visible during wide shouts and yawns.
  const premolar = smooth(0.38, 0.78, q.open) * (1 - 0.4 * q.round)
  if (premolar > 0) {
    for (const s of [-1, 1]) {
      for (const [idx, t] of [0.64, 0.78].entries()) {
        const upLen = (idx === 0 ? 4.0 : 4.5) * premolar * (1 + 0.14 * yawn)
        const loLen = (idx === 0 ? 3.5 : 3.9) * premolar * (1 + 0.14 * yawn)
        sculptTooth(m, spin, lipEdge(s * t, false), s, false, 1.65 * premolar, upLen, zBack + 3.4 + idx * 1.4, true, 0, 6, 3)
        sculptTooth(m, spin, lipEdge(s * (t - 0.08), true), s, true, 1.45 * premolar, loLen, zBack + 4.1 + idx * 1.4, true, 0, 6, 3)
      }
    }
  }
}

function sculptMouthAndNose(ctx: RigContext): (x: number, y: number, dz?: number) => Vec3 {
  const { m, cat, q, width, turn, spin, face } = ctx
  const yawn = q.yawn ?? 0
  const mouthX = (u: number): number => width * sin(u * PI / 2)
  const lipEdge = (t: number, low: boolean): Vec3 => {
    const x = abs(t) * width
    return face(Math.sign(t) || 1, Math.asin(x / 180), lip(x), low, 0)
  }
  const inside = (t: number, v: number, depth: number): Vec3 => {
    const p = lipEdge(t, false)
    const b = lipEdge(t, true)
    return sub(add(scale(p, 1 - v), scale(b, v)), spin([0, 0, depth]))
  }
  if (q.open > 0) {
    m.grid(2 * oralSteps, 18, (u, v) => {
      const t = mouthX(2 * u - 1) / width
      const d = sin(PI * v) ** 0.64 * (1 - t * t) * (5 + 10 * q.open + turn * 17 * q.open + yawn * (12 + 9 * v))
      m.point(inside(t, v, d), [t, v], [0, 0, 0, 3])
    })
    m.grid(36, 12, (u, v) => {
      const t = 2 * u - 1
      const x = 0.75 * t * (1 - 0.12 * v)
      const arch = sin(PI * v) ** 0.68 * (1 - t * t)
      const curl = yawn * (1 - t * t) * bell((v - 0.36) / 0.25)
      const h = 1 + 0.055 * q.open * smooth(0.28, 0, v) - (0.16 + (0.23 - 0.17 * turn) * q.open - 0.023 * bell(t / 0.16)) * arch
        - curl * (0.14 + 0.15 * turn - 0.046 * bell(t / 0.18))
      const depth = 1.5 + v * (18 + turn * 21) - turn * q.open * 6 * arch
        + yawn * (5 + 10 * smooth(0.22, 0.49, abs(t)) + (12 * turn - 3) * arch) + turn * 3.5 * smooth(0.4, 0, q.open)
      m.point(inside(x, h, depth), [t, v], [0.62 + 0.13 * yawn, 0.36 + 0.055 * yawn, 0.40 + 0.05 * yawn, 10])
    })
    sculptTeeth(m, q, turn, spin, lipEdge)
  }
  const inset = 2.5 * turn * smooth(0.43, 0, q.open)
  for (const low of [false, true]) {
    m.tube((u) => add(lipEdge(u * 2 - 1, low), spin([0, 0, (low ? -2.4 * q.open : 0) - inset])),
      (u) => 0.2 + sin(PI * u) ** 0.48 * (low ? 0.91 + 0.25 * q.open : 1.19), col(low ? '#221e23' : '#19161b', 11), 56, 8)
  }
  const noseRgb = rgb(cat.nose)
  const nose: Vec3 = [0.043 + noseRgb[0] * 1.16, 0.043 + noseRgb[1] * 1.16, 0.043 + noseRgb[2] * 1.16]
  const surface = (x: number, y: number, dz = 0): Vec3 => add(face(Math.sign(x) || 1, Math.asin(abs(x) / 180), y, false), spin([0, 0, dz]))
  m.grid(40, 20, (u, v) => {
    const t = u * 2 - 1
    const x = t * (30 - 5 * v)
    const y = mix(426 + 7 * t * t, 466 - 25 * abs(t) ** 1.45, v)
    const arch = sin(v * PI)
    const z = 1.1 + 9 * mix(arch, 0.83 * arch ** 0.55, turn) * (1 - t * t) - 3 * bell((abs(x) - 18) / 6) * bell((y - 443) / 5)
    m.point(surface(x, y, z), [u, v], [...nose, 9])
  })
  for (const s of [-1, 1]) m.tube((u) => surface(s * (11 + 15 * u), 447 - 5 * sin(u * 2.1), 6 - 2.5 * u), (u) => 0.5 + 3 * sin(u * PI), col('#09070c'), 16, 6)
  m.tube((u) => surface(0, 458 + u * (lip(0) - 458), 3), 1.45, col('#100b11'), 16)
  for (const s of [-1, 1]) {
    for (let row = 0; row < 3; row += 1) {
      for (let i = 0; i < 4; i += 1) {
        const x = 24 + row * 4 + i * 9
        const y = 459 + row * 7 - 1.2 * i + 1.3 * sin(i * 2 + row + s)
        const root = surface(s * x, y, 1.3)
        m.oval([0, 0, 0], [1.6, 1.2, 1.2], col('#100f13'), (p) => add(root, spin(p)), 4)
      }
    }
  }
  return surface
}

export function sculpt(m: Mesh, cat: CatProfile, pose: Partial<AvatarPose>): Mesh {
  m.clear()
  const q: AvatarPose = { ...neutralPose, ...pose }
  coverReaction(q)
  const { hype, wow, sass, open, round, spread } = q
  const shy = q.shy ?? 0
  const yawn = q.yawn ?? 0
  const fluffScale = min(1.5, max(0, q.fluffScale ?? 1))
  const S = cat.shape
  const width = 43 + 5 * spread - 12 * round
  const jaw = mandible(open, width)
  const lift = 4.4 * open + 4 * hype + 1.2 * spread
  const aspect = min(1.12, max(0.89, S.aspect / 1.23))
  const mh = min(1.15, max(0.84, S.muzzleWidth / 1.055))
  const eh = min(1.24, max(0.76, S.earHeight / 0.61))
  const es = min(1.15, max(0.85, S.earSpread / 2.075))
  const yaw = q.yaw * rad
  const pitch = q.pitch * rad
  const roll = q.roll * rad
  const turn = smooth(0, 45, abs(q.yaw))
  const spin = rotate(yaw, pitch, roll)
  const move: Vec3 = [512 + q.follow * 1.45 + sin(yaw) * (35 + 57 * sin(yaw) ** 2), 392 - 33 * yawn - 14 * q.bounce - 6 * q.breath + 14 * wow - 8 * hype, 53 + 24 * hype + 32 * q.crane]
  const zoom = 1 + 0.042 * q.crane + 0.055 * hype - 0.035 * wow
  m.frame = new Float32Array([...spin([1, 0, 0]), 0, ...spin([0, 1, 0]), 0, ...spin([0, 0, 1]), 0, ...move, zoom, 512, 512, 1, 0])
  const head: Transform3 = ([x, y, z]) => add(move, scale(spin([x * aspect, y - 392, z]), zoom))
  const shoulderYaw = q.turn === undefined ? yaw * 0.23 + q.follow * rad * (q.neckwear === 'stray-harness' ? 0.62 : 0) : q.turn * rad
  const body: BodyFn = ([x, y, z], mount = y, hover = false) => {
    const w = smooth(863, 462, mount)
    const k = w * (1 + 0.25 * q.breath)
    const hollow = turn * bell((mount - 537) / 78) * smooth(680, 605, mount)
    const v = rotate((hover ? yaw * 0.23 : shoulderYaw) * w, pitch * w * 0.23, roll * w * 0.24)([x * (1 - 0.12 * hollow), y - 616, z])
    return [512 + v[0] * (1 + k * 0.021 * q.breath) + k * (q.follow * 1.25 + sin(yaw) * 48) - sin(yaw) * hollow * 32,
      616 + v[1] - k * (14 * q.bounce + 8 * q.breath + 5 * hype + 12 * q.exclaim), v[2] + k * (hype * 26 + 7 * q.breath + q.crane * 31)]
  }
  const coat = rgb(cat.fur)
  const cheek = rgb(cat.cheek)
  const earTint = rgb(cat.innerEar)
  const white = rgb(cat.chest.color)
  const fur: FurFn = (p, u, v, len, dir, shade = 1, tint = coat, material = 0) => {
    const length = len * cat.lengthScale * fluffScale
    m.point(p, [u, v], [tint[0], tint[1], tint[2], material], [dir[0] * length, dir[1] * length, dir[2] * length, shade])
  }
  const lid: LidFn = (s, t, lower, rest = false) => {
    const curve = pow(max(0, 1 - t * t), 0.58)
    const mid = 365 - 5.6 * t
    const blink = rest ? 0 : sat(q.blink + (s < 0 ? q.blinkL : q.blinkR))
    const extent = rest ? 1 : 1 + 0.29 * q.exclaim + 0.08 * hype + 0.3 * wow - 0.46 * sass + (s < 0 ? 0.07 : -0.06) * sass
    const angle = rest ? 0 : 4.5 * sass * (s + t) - q.brow * 4 - (lower ? 0 : 3.6 * shy)
    return mid + curve * mix((lower ? 28 : -28) * extent + angle - (lower ? lift * (0.42 + 0.82 * hype) : 0), 6, blink)
  }
  const eyeZ = (x: number, y: number): number =>
    117 - 0.29 * (x - eyeX) - 0.12 * (y - 365) + sqrt(max(36, 53 ** 2 - (x - eyeX) ** 2 - (y - 365) ** 2)) + turn * (-7 - 0.20 * (x - eyeX) + 0.085 * (y - 365))
  const relief = (x: number, y: number, z: number, socket: number): number => {
    const cushion = pad(x, y)
    const line = lip(x)
    const brow = bell((x - 83) / 63) * bell((y - 321) / 27)
    z += 31 * brow + 23 * bell((x - 106) / 59) * bell((y - 412) / 33)
    z += 31 * bell(x / 50) * bell((y - 340) / 48) + 31 * bell(x / 45) * bell((y - 401) / 55)
    z += 44 * cushion + 22 * bell(x / 89) * bell((y - 480) / 46)
    if (y > 376 && x < 105) {
      const [depth = 0, curve = 0] = profile(muzzle, y)
      const front = depth - curve * x * x / (1 + 0.00022 * x * x) + 14 * cushion - 8 * bell(x / 9) * bell((y - 471) / 19) - 6 * bell((y - line) / 5)
      z = mix(z, front, smooth(376, 412, y) * smooth(105, 47, x))
    }
    if (turn && x < 118) {
      const [depth = 0, curve = 0] = profile(sagittal, y)
      const bridge = depth - curve * x * x / (1 + 0.00012 * x * x) + 9 * cushion - 3 * bell(x / 10) * bell((y - 470) / 14)
      z = mix(z, bridge, turn * smooth(118, 42, x) * smooth(232, 268, y))
    }
    z -= open * (38 + turn * 42) * smooth(0.25, 1, x / width) * smooth(111, 60, x) * bell((y - line - 3) / 20)
    if (socket >= 22) return z
    return mix(z, eyeZ(x, y) + 1.4 + 4.3 * sin(PI * sat(socket / 16)), smooth(22, 3, socket))
  }
  const face: FaceFn = (s, a, y, lower, l = y - lip(180 * sin(a)), socket = 100, section = profile(skull, y)) => {
    const [w = 0, d = 0, rear = 0, nape = 0] = section
    const sn = sin(a)
    const cs = cos(a)
    const x = w * sn + (cs > 0 ? (180 - w) * sn * smooth(0.92, 0.66, sn) * smooth(258, 307, y) * smooth(549, 513, y) : 0)
    let z = (cs > 0 ? d : mix(rear, nape, turn)) * cs
    if (cs > 0) z = mix(z, relief(x, y, z, socket), smooth(0.02, 0.35, cs))
    const influence = smooth(0, 18, socket) * smooth(98, 45, x) * bell((y - 480) / 42) * max(0, cs)
    const X = x * (1 + influence * (mh - 1 + 0.028 * spread - 0.066 * round))
    z += influence * (round * 8 + open * 2) * smooth(506, 481, y)
    const by = bell((y - 322) / 22) * bell((x - 87) / 54) * smooth(0, 22, socket)
    let Y = y + by * (sass * (s * 8 - (x - 86) * 0.24) - wow * 10 - hype * 5 - q.brow * 7)
    Y -= smooth(465, 555, y) * smooth(183, -21, z) * 16
    Y += turn * smooth(468, 555, y) * (27 * smooth(106, -109, z) - 13 * bell((z - 83) / 68) - (12 + 7 * open) * smooth(25, 145, z))
    if (cs > 0) {
      const up = lift * smooth(0, 22, socket) * smooth(506, 481, y) * (0.95 * pad(x, y) + 0.48 * bell((x - 77) / 46) * bell((y - 416) / 39))
      Y -= up
      z += up * 0.57
      if (lower) z -= turn * open * 12 * smooth(width, 16, x) * smooth(18, 0, l)
      if (open && l > -62) [Y, z] = jaw(x, Y, z, l, lower)
    }
    return head([s * X, Y, z])
  }
  const breast = createBreastSampler(cat, q, body, jaw, spin, coat, white)
  const ctx: RigContext = {
    m, cat, q, width, lift, turn, yaw, shoulderYaw, pitch, spin, head, body, fur, breast, jaw, lid, eyeZ, face,
    coat, cheek, earTint, white, eh, es, hatOn: q.hat !== 'none' && q.hat !== 'stray-b12'
  }
  const extra = sculptTorsoAndArms(ctx)
  const earStart = sculptEars(ctx)
  sculptFaceSkin(ctx, extra)
  m.fur = m.count
  if (q.desk === 'gaming') peripherals(m, q)
  sculptEyes(ctx)
  const surface = sculptMouthAndNose(ctx)
  outfit(m, q, head, body, surface, false)
  m.opaque = m.count
  comb(m, cat.density * fluffScale, extra)
  outfit(m, q, head, body, surface, true)
  sculptWhiskersAndFurnishings(m, q, lift, turn, spin, face, ctx.hatOn, earStart, cat.lengthScale * fluffScale)
  return m
}
