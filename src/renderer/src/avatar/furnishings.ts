import { abs, add, bell, cos, elem, max, mix, num, PI, profile, sat, sin, smooth, tau, type Mesh } from './mesh'
import { ear, exposedEar, skull } from './profiles'
import { isFittedHat } from './fit'
import type { RigContext } from './character'
import type { CatProfile, Transform3, Vec3 } from './types'

export const earFilletStart = (side: number, c: number): number => 0.37 + 0.13 * side - 0.035 * c

export function coatX(a: number, v: number, section = profile(skull, v)): number {
  const [w = 0] = section
  const sn = sin(a)
  return sn * (w + (a > PI / 2 ? 0 : (180 - w) * smooth(0.92, 0.66, sn) * smooth(258, 307, v) * smooth(549, 513, v)))
}

export function earCollar(a: number, h: number, temple: number): number {
  return smooth(1.48, 0.74, Math.hypot((a - temple) / 0.96, (h - 284) / 69)) * smooth(0.36, 0.96, a) * smooth(234, 270, h) * smooth(332, 301, h)
}

export function earTuft(spin: Transform3, s: number, a: number): Vec3 {
  return spin([s * (0.39 + 0.1 * cos(a)), -0.76, -0.24 - 0.2 * sin(a)])
}

export function sampleMarking(cat: CatProfile, s: number, u: number, v: number): number[] {
  const fallbackRow: number[][] = []
  const fallbackMark: number[] = [0, 0, 0]
  const row = elem(cat.markings, Math.round(sat(((v - 365) / 164 + 0.5) / 1.4) * 14), fallbackRow)
  return elem(row, Math.round(sat(0.5 + s * u / 328) * 20), fallbackMark)
}

export function sculptEars(ctx: RigContext): number {
  const { m, cat, q, head, face, fur, spin, coat, earTint, turn, eh, es, hatOn } = ctx
  // Bend only the free pinna, retaining the fitted root and hat clearance.
  const fold = hatOn ? 0 : cat.shape.fold ?? smooth(0.24, 0.09, cat.shape.earHeight)
  const flare = hatOn ? 0 : (cat.shape.earWidth ?? 1) - 1
  const brim = q.hat === 'wizard-sorting' || q.hat === 'witch'
  const pinch = brim ? 11 : isFittedHat(q.hat) ? 16 : 8
  // The uncovered-root flag controls portrait transfer on ear shells and guard hairs.
  m.frame[19] = hatOn ? 0 : 1
  const earStart = m.n
  const temple = 1.5 + 0.28 * turn
  for (const s of [-1, 1]) {
    const flick = s < 0 ? q.earL : q.earR
    const templeDye = sampleMarking(cat, s, 99, 299)
    const patch = smooth(0.3, 0.75, cat.chest.coverage) * smooth(0.27, 0.08, num(templeDye, 0) / 255)
    m.grid(74, 46, (u, rawV) => {
      const a = tau * (u - 0.5)
      const side = sin(a)
      const c = cos(a)
      const start = earFilletStart(side, c)
      const t = hatOn ? 0 : sat((rawV - start) / (1 - start))
      let v = rawV - (1 - start) * t * t * (0.74 - 0.19 * side)
      const [center = 0, w = 0, depth = 0] = profile(hatOn ? ear : exposedEar, v)
      // Round the tip after sizing the rings. Keep height and pose weights in sync (v14).
      if (!hatOn) v *= 1 - 0.55 * bell(v / 0.043)
      const tuck = hatOn ? smooth(0.93, 0.55, v) : 0
      const x = center + w * side + tuck * (11 - 0.28 * w * side + pinch * smooth(0, -0.95, side) * smooth(0, 47, w))
      const y = 145 + 194 * v
      const front = max(c, 0)
      const bowl = front ** 3 * smooth(0.9, 0.47, v)
      const sweep = turn * (1 - 0.8 * tuck)
      const wall = hatOn ? 1.12 * c - 1.32 * bowl - 0.61 * side : 0.88 * c - 1.09 * bowl - 0.55 * side
      const z = depth + w * wall - tuck * (brim ? 69 : 54)
        + sweep * (-44 + 18 * v + w * (0.12 * c - 0.10 * bowl))
      const k = (1 - v) ** 1.15 * (1 - 0.32 * tuck)
      const shy = q.shy ?? 0
      const yawn = q.yawn ?? 0
      const xx = x + w * side * flare * smooth(0.85, 0.43, v) + k * (166 * (es - 1) + 27 * q.wow + 14 * q.sass - 16 * q.hype + 38 * flick + 34 * shy + (hatOn ? 0 : 18 * yawn))
      const yy = y - 21 * sweep * k + k * (103 * (1 - eh) + 24 * q.wow + 6 * q.sass - 21 * q.hype + 33 * abs(flick) + 47 * shy)
      const velvet = smooth(0.38, 0.79, front) * smooth(0.82, 0.49, v)
      const mixFactor = velvet * (1 - 0.54 * bowl) * (1 - 0.87 * fold)
      const tint: Vec3 = [
        mix(coat[0], earTint[0] * 1.58, mixFactor),
        mix(coat[1], earTint[1] * 1.37, mixFactor),
        mix(coat[2], earTint[2] * 1.32, mixFactor)
      ]
      for (let i = 0; i < 3; i += 1) tint[i] = mix(num(tint, i), num(templeDye, i) / 255, patch * 0.8)
      const bend = fold * smooth(0.86, 0.48, v)
      const foldedY = 211 + 92 * v + 88 * (1 - v) ** 5 + (17 * side - 12 * c) * sin(PI * v)
      const point = head([s * (xx + bend * (2 - 29 * k)), mix(yy, foldedY, bend),
        z + bend * (51 + 36 * k) + 51 * flick * k + 25 * q.hype * k - 40 * shy * k])
      const dir = spin([s * 0.35, -0.9, 0.28])
      const length = 4.6 * mix(smooth(0.52, 0.29, front), 1, fold)
      const shade = 0.92 + 0.31 * velvet * (1 - fold) + fold * 0.19
      if (!t) {
        fur(point, 512 + s * x, y, length, dir, shade, tint, 28)
        return
      }
      // Spread the root rings onto the skull contour with upward temple fur blending.
      const radius = 0.3 + 0.77 * t
      const blend = smooth(0.025, 0.8, t)
      const A = temple + radius * ((0.39 - 0.12 * turn) * side - (0.72 + 0.08 * turn) * c)
      const h = 284 + radius * (49 * side - (3 + 14 * turn) * c)
      const root = face(s, A, h, false)
      const sink = spin([-s * sin(A), 0.69, -cos(A)])
      const ruff = earCollar(A, h, temple)
      const flow = earTuft(spin, s, A)
      const base = smooth(0.16, 0.68, t)
      const plume = front * front * bell((t - 0.52) / 0.22)
      const U = coatX(A, h)
      const rear = smooth(0.74, -0.58, cos(A))
      const mark = sampleMarking(cat, s, U, h)
      for (let i = 0; i < 3; i += 1) {
        point[i] = mix(num(point, i), num(root, i), blend) + num(sink, i) * (t - 0.88) * 6 * blend
        dir[i] = mix(num(dir, i), num(flow, i), smooth(0, 0.59, t))
        tint[i] = mix(num(tint, i), mix(num(coat, i), num(mark, i) / 255, 0.67 * (1 - rear)), base)
      }
      fur(point, mix(512 + s * x, 512 + s * U + 3 * bell(U / 130), blend), mix(y, h, blend),
        mix(length, 6 + 4 * ruff, base) + 7 * plume, dir,
        mix(shade - 0.16 * plume, mix(1, 0.86, rear) + 0.14 * ruff, base), tint, 28)
    }, s < 0)
  }
  return earStart
}

function sculptInnerEarHair(m: Mesh, spin: Transform3, earStart: number, lengthScale: number, cat: CatProfile): void {
  const shag = cat.coat?.shagginess ?? 0
  const fold = cat.shape.fold ?? 0
  const plume = shag * smooth(0.23, 0.86, cat.shape.earHeight) * (1 - fold)
  // Helix fans, a lower tragus plume and short down in the bowl (v15, 112 hairs/ear).
  const rows = (n: number): number => Math.max(3, Math.ceil(n * Math.min(m.detail, 1)))
  const earCols = rows(74)
  const earRows = rows(46)
  for (const s of [-1, 1]) {
    const start = earStart + (s > 0 ? (earCols + 1) * (earRows + 1) : 0)
    const rootAt = (u: number, v: number): Vec3 => {
      const index = 16 * (start + Math.round(u * earCols) + (earCols + 1) * Math.round(v * earRows))
      return [num(m.vertices, index), num(m.vertices, index + 1), num(m.vertices, index + 2)]
    }
    // Anchor the tapered tips to the animated helix.
    const tint = sampleMarking(cat, s, 119, 290)
    for (let i = 0; i < Math.round(31 * plume); i++) {
      const fan = sin(i * 12.18 + s)
      const root = rootAt(0.5 + 0.24 * fan, 0.02 + 0.019 * cos(4 * i))
      const len = (13 + 8 * cos(i * 3.37)) * lengthScale * plume
      const k = (0.84 + 0.29 * sin(i * 2.8)) / 255
      m.tube((u) => add(root, spin([
        s * u * len * (0.26 + 0.11 * fan + 0.12 * u), -u * len, u * (9 * fan - 7 * u)
      ])), u => 0.96 - 0.89 * u, [num(tint, 0) * k, num(tint, 1) * k, num(tint, 2) * k, 4], 4, 3)
    }
    for (let i = 0; i < 112; i += 1) {
      const rim = i < 52
      const down = i >= 88
      const t = rim ? i / 52 : (i - 52) / 36
      const wave = sin(17 * i + s)
      const wisp = cos(23 * i + s)
      const tuft = sin(2.4 * Math.floor(i / 6))
      const a = rim ? -0.96 + 0.19 * wave : down ? 0.74 * wave : -0.31 + 0.88 * t + 0.18 * wave
      const v = rim ? 0.14 + 0.4 * t + 0.048 * wisp : down ? 0.36 + 0.18 * wisp : 0.57 + 0.05 * wisp + 0.042 * tuft
      const root = rootAt(0.5 + a / tau, v)
      const len = (rim ? 20 + 23 * t : down ? 10 : 33) * (1 + 0.26 * wave + 0.19 * tuft) * lengthScale
      const bend = (rim ? 0.82 : down ? 0.35 : -0.36 - 0.43 * t) + 0.24 * wisp
      const rise = (rim ? 0.26 : 0.86) + 0.24 * tuft + 0.18 * wave
      const lit = (down ? 0.4 : 0.61) + 0.18 * cos(i * 19 + s)
      m.tube((u) => add(root, spin([
        s * len * u * (bend + 0.28 * sin(i * 7) * u),
        -len * u * (rise + 0.24 - 0.38 * u + 0.13 * wisp * u),
        len * u * ((rim ? 0.38 : 0.75) - (rim ? 0.66 : 0.46) * u + 0.15 * wisp)
      ])), (u) => (0.39 + 0.18 * shag + 0.12 * sin(i * 15)) * (0.24 + 0.76 * smooth(0, 0.2, u)) * (1 - 0.85 * u), [lit, lit * 0.96, lit * 0.94, 4], 5, 3)
    }
  }
}

export function sculptWhiskersAndFurnishings(ctx: RigContext, earStart: number, lengthScale: number): void {
  const { m, q, lift, turn, spin, face, hatOn, cat } = ctx
  const dressed = q.neckwear !== 'none'
  const bare = cat.coat?.bare ?? 0
  const shy = q.shy ?? 0
  const yawn = q.yawn ?? 0
  // Rotate the muzzle fan as a group; staggered tips respond to speech, emotion, and active paw side (v15).
  const alert = sat(0.7 * q.hype + 0.84 * q.wow + 0.75 * q.exclaim + 0.62 * (q.curious ?? 0))
  const ease = sat(0.58 * q.sass + 0.74 * shy + yawn)
  const tap = q.click + (0.68 * q.press + 0.34 * q.lift) * smooth(0, 0.25, q.action ?? 1)
  const aim = Math.tanh(q.mouseX / 85 + 2 * q.bank)
  const free = 1 - smooth(0, 0.3, q.coverMouth ?? 0)
  for (const s of [-1, 1]) {
    for (let i = 0; i < Math.round(9 - 6 * bare); i += 1) {
      const x = 38 + 7 * (i % 3) + 3 * sin(i * 37 + s) + i * 1.2
      const y = 448 + 3.65 * i + 3 * cos(9 * i + s)
      const root = face(s, Math.asin(x / 180), y, false)
      const spring = sin(i * 1.8 + q.bounce * 3 + s)
      const focus = tap * (1 + 0.19 * s * aim)
      const reach = free * (52 * q.round - 39 * q.spread + 54 * alert - 68 * ease + 18 * focus + 5 * s * aim)
      const quiver = (q.ripple ?? 0) * (8 + 4 * spring) + focus * (4 + 3 * spring) + 3 * q.bounce * spring
      const twitch = lift * (0.7 + 0.42 * spring) + free * (quiver + 2.6 * q.breath + 4 * s * aim)
      const trail = turn * smooth(1, 8, i) * (0.93 + 0.17 * sin(i * 2.31))
      const nearArm = s > 0 ? 0.72 : 0.2 + 0.7 * smooth(0, 30, q.yaw)
      const fan = smooth(0, 0.3, q.coverMouth ?? 0) * (nearArm * (0.29 + 0.71 * i / 8) + 0.62 * smooth(4, 18, q.pitch))
      const fanY = free * ((i - 4) * 4 * alert - 9 * alert + (17 - 2 * i) * ease)
      m.tube((t) => {
        const u = t * (1 - 0.74 * bare)
        return add(root, spin([
          s * ((132 + 68 * abs(sin(i * 7 + s))) * u + free * (14 * q.spread - 16 * q.round - 8 * focus) * u * u),
          (i * 10 - 48 + 9 * sin(i * 37) + trail * (6 + 30 * cos(i * 5)) - 105 * fan) * u + u * u * (31 + i * 4 + (dressed ? -34 : 54) * trail + fanY) - twitch * u * (0.36 + 0.64 * u),
          (133 - 7 * i + 23 * sin(i * 17) - trail * (dressed ? 112 : 208) - 58 * fan) * u - (40 + 20 * cos(i * 9)) * u * u + reach * u * (0.46 + 0.54 * u)
        ]))
      }, (u) => (0.66 - 0.54 * u) * (1 - 0.6 * bare), [0.68, 0.71, 0.77, 4], 22, 3)
    }
  }
  if (q.glasses === 'none' && !hatOn && bare < 0.6) {
    const perk = 0.58 * q.brow + alert - ease + 0.26 * tap
    for (const s of [-1, 1]) {
      const slope = 8 * s * q.sass + 3 * s * aim
      for (let i = 0; i < 3; i += 1) {
        const root = face(s, Math.asin((76 + i * 14) / 180), 313 + i * 2, false)
        m.tube((u) => add(root, spin([
          s * u * (64 + 18 * i - u * (8 * perk - slope)),
          (-118 + 14 * i) * u + u * u * (32 + i * 11 - 14 * perk + slope),
          u * (37 + i * 24) + u * u * (13 + 22 * perk)
        ])), (u) => 0.51 - 0.39 * u, [0.68, 0.69, 0.75, 4], 16, 3)
      }
    }
  }
  const down = lengthScale * (1 - 0.8 * (cat.shape.fold ?? 0))
  if (!hatOn && down > 0 && bare < 0.6) sculptInnerEarHair(m, spin, earStart, down, cat)
}
