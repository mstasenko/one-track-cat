import { sin, cos, abs, sqrt, max, min, PI, tau, rad, mix, profile, smooth, bell, rgb, rotate, add, sub, scale, cross, norm, elem, num, Mesh } from './mesh'
import type { AvatarPose, Transform3, Vec2, Vec3, Vec4 } from './types'

const color = (hex: string, id = 30): Vec4 => [...rgb(hex), id]
const alloy = color('#536278', 31)
const dark = color('#131928')
const rubber = color('#0c101b')
const ice = color('#74f8ff', 32)
const light = color('#d6e3f2', 32)
const bed = color('#20293b', 33)
const board = color('#1b2434')
const keyTop = color('#333c50')
const accent = color('#205364')
const rgbStrip: readonly Vec4[] = [
  color('#9472ff', 32), color('#5197ff', 32), color('#3debf6', 32),
  color('#61f9ac', 32), color('#ffcd77', 32), color('#ff699c', 32), color('#c579ff', 32)
]

const glow = (t: number): Vec4 => {
  const k = min(5.999, max(0, t * 6))
  const i = Math.floor(k)
  const a = elem(rgbStrip, i, ice)
  const b = elem(rgbStrip, i + 1, a)
  const f = k - i
  return [mix(a[0], b[0], f), mix(a[1], b[1], f), mix(a[2], b[2], f), mix(a[3], b[3], f)]
}

// Local coordinates are across the mat, toward the player's screen, and up.
const tilt = 0.615
const depth = sqrt(1 - tilt * tilt)
const plane: Transform3 = ([x, y, z]) => [x, 868 + y * tilt - z * depth, 321 + y * depth + z * tilt]
// Right-handed layout from the cat's perspective (facing viewer): mouse on viewer-left, keyboard on viewer-right.
const keyboard: Transform3 = ([x, y, z]) => plane([677 + x * 0.995 + y * 0.10, 17 - x * 0.10 + y * 0.995, z])
const hot: readonly Vec2[] = [[162, -36], [189, 0], [153, 0], [117, 0]]

const mouse = (q: AvatarPose): Transform3 => {
  const spin = rotate(0.04, 0, 0.21 + q.bank)
  const pivot: Vec3 = [227 + q.mouseX, 4 + q.mouseY, 0]
  return (p) => plane(add(pivot, spin(p)))
}

// Four circular corners linked by straight rails. Shared by the case,
// bevels, inset key wells, pad binding and keycaps.
function rect(a: number, w: number, h: number, r: number): Vec2 {
  const t = a === 1 ? 0 : a
  const i = Math.floor(t * 4)
  const b = (i + min(1, (t * 4 - i) * 1.34)) * PI / 2
  return [(i === 0 || i === 3 ? 1 : -1) * (w - r) + r * cos(b), (i < 2 ? 1 : -1) * (h - r) + r * sin(b)]
}

function slab(
  m: Mesh, xf: Transform3, w: number, h: number, r: number,
  rings: readonly Vec2[], mat: Vec4 | ((x: number, y: number, j: number) => Vec4),
  steps = 20, detail?: Vec4
): void {
  const zeroRing: Vec2 = [0, 0]
  m.grid(steps, rings.length - 1, (u, _v, _i, j) => {
    const [inset, z] = elem(rings, j, zeroRing)
    const s = 1 - inset / min(w, h)
    const [x, y] = rect(u, w - inset, h - inset, max(0.2, r * s))
    m.point(xf([x, y, z]), [x, y], typeof mat === 'function' ? mat(x, y, j) : mat, detail)
  })
}

function outline(m: Mesh, xf: Transform3, w: number, h: number, r: number, z: number, thick: number, mat: Vec4): void {
  m.tube((u) => xf([...rect(u, w, h, r), z]), thick, mat, 64, 5)
}

const glyphs: Record<string, readonly (readonly number[])[]> = {
  W: [[-8, -6, -5, 6, 0, -1, 5, 6, 8, -6]],
  A: [[-6, 6, 0, -6, 6, 6], [-4, 2, 4, 2]],
  S: [[5, -5, -3, -6, -5, -3, -4, -1, 4, 1, 5, 4, 3, 6, -5, 5]],
  D: [[-5, 6, -5, -6, 1, -6, 5, -3, 5, 3, 1, 6, -5, 6]],
  '↑': [[-6, 1, 0, -5, 6, 1], [0, -5, 0, 6]],
  '↓': [[-6, -1, 0, 5, 6, -1], [0, 5, 0, -6]],
  '←': [[1, -5, -5, 0, 1, 5], [-5, 0, 6, 0]],
  '→': [[-1, -5, 5, 0, -1, 5], [5, 0, -6, 0]],
  ' ': [[-32, 0, 32, 0]]
}

function keyCodeFor(row: number, i: number, rowLen: number): string | null {
  if (row === 1 && i === 2) return 'W'
  if (row === 2 && i >= 1 && i <= 3) return 'ASD'[i - 1] ?? null
  if (row === 4 && i === 3) return ' '
  if (row === 3 && i === rowLen - 2) return '↑'
  if (row === 4 && i >= 7) return '→↓←'[i - 7] ?? null
  return null
}

function renderKeycap(m: Mesh, q: AvatarPose, row: number, i: number, rowLen: number, x: number, span: number): void {
  const y = (row - 2) * 36
  const w = span * 18 - 1.7
  const code = keyCodeFor(row, i, rowLen)
  const k = code ? 'WASD'.indexOf(code) : -1
  const down = k >= 0 && q.key === k ? q.press : 0
  const top = 44 + abs(2 - row) * 1.5 - 8 * down
  const led = glow((x + 270) / 540)
  const xf: Transform3 = ([a, b, h]) => keyboard([x + a, y + b, h + 0.07 * b * (row - 2) + 0.009 * b * b])
  const cap: Vec4 = k >= 0
    ? [accent[0] + down * ice[0] * 0.5, accent[1] + down * ice[1] * 0.5, accent[2] + down * ice[2] * 0.5, accent[3]]
    : i === 0 || span > 1 || code ? board : keyTop
  slab(m, xf, w, 16, 4, [[0, 23], [0, 27], [1, 29 - down * 2], [3, top - 3], [5, top], [15.9, top - 0.3]],
    (_a, _b, j) => (j < 2 ? led : j === 2 ? rubber : j === 3 ? dark : cap), 16)
  const glyphLines = code ? glyphs[code] : undefined
  if (code && glyphLines) {
    for (const line of glyphLines) {
      for (let j = 0; j < line.length - 2; j += 2) {
        m.tube((t) => xf([mix(num(line, j), num(line, j + 2), t), mix(num(line, j + 1), num(line, j + 3), t), top + 1]),
          code === ' ' ? 1.1 : 1.6, k >= 0 ? ice : light, 1, 5)
      }
    }
  } else {
    const z = top + 0.58
    m.grid(1, 1, (u, v) => m.point(xf([u * 7 - 5, v * 2.5 - 5, z]), [u, v], led))
  }
}

const KEYBOARD_ROWS: readonly (readonly number[])[] = [
  [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 1],
  [1.5, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1.5, 1],
  [1.75, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2.25, 1],
  [2.25, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1.75, 1, 1],
  [1.25, 1.25, 1.25, 5.25, 1, 1, 1, 1, 1, 1]
]

export interface DeskSnapshot {
  vertices: Float32Array
  indices: Uint32Array
  n: number
  count: number
}

let cachedStaticDesk: DeskSnapshot | null = null

export function getStaticDeskSnapshot(): DeskSnapshot {
  if (cachedStaticDesk) return cachedStaticDesk
  const tmp = new Mesh()
  tmp.detail = 1
  const planeAt: Transform3 = ([x, y, h]) => plane([512 + x, y, h])
  outline(tmp, planeAt, 459, 183, 38, 3, 2.2, color('#0c1322'))
  for (const s of [-1, 1]) {
    tmp.tube((u) => planeAt([825 * u - 412, 182 * s, 5]), 1.55, color('#748097', 34), 4, 5)
    tmp.tube((u) => planeAt([458 * s, 271 * u - 135, 5]), 1.55, color('#748097', 35), 4, 5)
  }
  slab(tmp, keyboard, 284, 105, 17, [[5, 2], [0, 9], [0, 13], [1, 19], [5, 24], [104.9, 24]],
    (x, _y, i) => (i === 2 ? glow((x + 284) / 568) : i === 1 || i === 3 ? alloy : rubber), 48)
  outline(tmp, keyboard, 281, 102, 14, 20, 1.8, alloy)
  const dummyPose = { key: -1, press: 0 } as AvatarPose
  for (const [row, units] of KEYBOARD_ROWS.entries()) {
    let start = -270
    for (const [i, span] of units.entries()) {
      const x = -(start + 18 * span)
      start += 36 * span
      const code = keyCodeFor(row, i, units.length)
      if (!code || !'WASD'.includes(code)) renderKeycap(tmp, dummyPose, row, i, units.length, x, span)
    }
  }
  cachedStaticDesk = tmp.snapshot()
  return cachedStaticDesk
}

function dynamicKeys(m: Mesh, q: AvatarPose): void {
  const detail = m.detail
  m.detail = 1
  for (const [row, units] of KEYBOARD_ROWS.entries()) {
    let start = -270
    for (const [i, span] of units.entries()) {
      const x = -(start + 18 * span)
      start += 36 * span
      const code = keyCodeFor(row, i, units.length)
      if (code && 'WASD'.includes(code)) renderKeycap(m, q, row, i, units.length, x, span)
    }
  }
  m.detail = detail
}

function renderMouse(m: Mesh, q: AvatarPose): void {
  const xf = mouse(q)
  const shape: readonly (readonly number[])[] = [
    [0, -107, 1, 15], [0.065, -101, 41, 36], [0.22, -66, 68, 61],
    [0.4, -22, 70, 72], [0.62, 27, 63, 62], [0.88, 87, 69, 43],
    [0.954, 103, 61, 32], [0.988, 108, 46, 26], [1, 111, 1, 25]
  ]
  const shell = (u: number, v: number, d = 0): Vec3 => {
    const [y = 0, w = 0, h = 0] = profile(shape, v)
    const a = (u - 0.5) * tau
    return [(w + d) * sin(a), y, 5 + (h + d - 5) * (0.5 + 0.5 * cos(a)) ** 0.56]
  }
  m.grid(36, 24, (u, v) => m.point(xf(shell(u, v)), [u * 80, v * 56], u > 0.26 && u < 0.74 ? board : rubber))
  for (const s of [-1, 1]) {
    for (const offset of [0, 0.018]) {
      m.tube((t) => xf(shell(0.5 + s * (0.20 + offset + 0.012 * sin(t * PI)), 0.09 + 0.88 * t, 5)),
        offset ? 1.5 : 3.3, offset ? alloy : s > 0 ? ice : glow(0.87), 24)
    }
    m.grid(16, 16, (u, v) => {
      const p = shell(0.5 + s * (0.009 + 0.178 * u), 0.404 + 0.572 * v, 3)
      p[2] += 4 * (1 - u) + 3 * sin(v * PI) - (s > 0 ? 4 * q.click : 0) - 3 * u ** 6
      m.point(xf(p), [u, v], s > 0 ? color('#3e4d66', 36) : color('#374357', 36))
    }, s < 0)
    for (const side of [0, 1]) m.tube((t) => xf([s * (66 - side * 1.5), -4 + 36 * t, 38 + side * 6 - 6 * t]), 2, alloy, 8, 5)
  }
  m.oval([0, 61, 54], [14, 31, 9], rubber, xf, 8)
  m.grid(24, 8, (u, v) => {
    const a = u * tau
    const r = 20 + 1.1 * cos(18 * a)
    m.point(xf([16 * v - 8, 61 + r * sin(a), 53 + r * cos(a)]), [u, v], v < 0.14 || v > 0.86 ? ice : dark)
  })
  for (let i = 0; i < 9; i += 1) {
    const a = (i - 4) * PI / 9
    m.tube((u) => xf([12 * u - 6, 61 + 21 * sin(a), 53 + 21 * cos(a)]), 1.3, alloy, 1, 5)
  }
  m.tube((t) => xf([-50 + 100 * t, 112 - 5 * (2 * t - 1) ** 2, 17]), 3.3, ice)
}

export function peripherals(m: Mesh, q: AvatarPose): void {
  const detail = m.detail
  m.detail = 1
  const planeAt: Transform3 = ([x, y, h]) => plane([512 + x, y, h])
  slab(m, planeAt, 468, 192, 43, [[1, -10], [0, -6], [2, 0], [5, 2], [191.9, 2]], bed, 80, [-285 + q.mouseX, 4 + q.mouseY, 0, 0])
  if (m.skipStaticDesk) m.staticDeskSplit = m.count
  else m.appendSnapshot(getStaticDeskSnapshot())
  dynamicKeys(m, q)
  renderMouse(m, q)
  m.detail = detail
}

const arms: readonly (readonly number[])[] = [
  [624, 164, 20, 31, -48], [685, 181, 56, 76, -4], [749, 199, 68, 90, 47], [795, 200, 83, 92, 100],
  [835, 182, 113, 90, 153], [874, 154, 137, 86, 175], [896, 136, 127, 67, 177],
  [916, 113, 97, 41, 173], [922, 97, 47, 21, 170], [925, 97, 2, 2, 170]
]

const blend3 = (a: Vec3, b: Vec3, t: number): Vec3 => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)]
const blend4 = (a: Vec4, b: Vec4, t: number): Vec4 => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t), mix(a[3], b[3], t)]

type BodyFn = (p: Vec3, mount?: number, hover?: boolean) => Vec3
type FurFn = (p: Vec3, u: number, v: number, len: number, dir: Vec3, shade?: number, tint?: Vec3, material?: number) => void

// Retain the folded portrait silhouette as the starting section of the lift.
function folded(body: BodyFn, s: number, a: number, v: number): [Vec3, number, number, number, Vec3, number] {
  const y = mix(624, 925, v)
  const [c = 0, w = 0, d = 0, b = 0] = profile(arms, y)
  const x = c + sin(a) * w
  const toe = bell((y - 888) / 35) * smooth(140, 20, x)
  const z = b + cos(a) * d - toe * 5 * (0.5 + 0.5 * cos(x * 0.143 + y * 0.038)) ** 6
  const Y = y + 3 * sin(a) + toe * 1.3 * cos(0.143 * x)
  return [body([x * s, Y, z]), 512 + s * (x + 6 - 15 * bell((y - 735) / 85)), Y, 6.4, [s * (0.6 * sin(a) - 0.48), 0.74, 0.1], 0.86]
}

function renderArm(m: Mesh, fur: FurFn, body: BodyFn, s: number, p: Vec3, t: number, desk: boolean): void {
  const bend = smooth(0, 0.31, t)
  const release = desk ? 1 : smooth(0, 0.38, t)
  const [x, y, z] = p
  const start = body([s * 162, 610, -22])
  const mid = body([s * 234, 703, 122])
  const path: readonly (readonly number[])[] = [
    [0, ...start, 29], [0.28, ...mid, 70],
    [0.61, x * 0.58 + mid[0] * 0.42, y - 23, z - 98, 66],
    [0.84, x - s * 5, y - 12, z - 41, 55], [1, ...p, 44]
  ]
  // The cubic leaves the chest below the scarf and clears the back of
  // the mat. A late dip brings the wrist into the underside of the palm.
  const A = body([151, 682, -37])
  const B = body([350, 714, 72])
  const C: Vec3 = [mid[0] + 43, 580 - (y - 560) * 0.26, z - 91 + 84 * t]
  const sectionAt = (v: number): Vec4 => {
    const rest = profile(path, v)
    const rest4: Vec4 = [rest[0] ?? 0, rest[1] ?? 0, rest[2] ?? 0, rest[3] ?? 0]
    const u = 1 - v
    const u2 = u * u
    const u3 = u2 * u
    const v2 = v * v
    const v3 = v2 * v
    const up: Vec3 = [
      A[0] * u3 + 3 * B[0] * u2 * v + 3 * C[0] * u * v2 + p[0] * v3,
      A[1] * u3 + 3 * B[1] * u2 * v + 3 * C[1] * u * v2 + p[1] * v3 + 550 * v3 * v2 * u * smooth(0.5, 1, t),
      A[2] * u3 + 3 * B[2] * u2 * v + 3 * C[2] * u * v2 + p[2] * v3
    ]
    const r = rest4[3] - 6 - 15 * bell((v - 0.25) / 0.18) - 12 * smooth(0.87, 1, v)
    return blend4(rest4, [up[0], up[1], up[2], r], bend)
  }
  let axis: Vec3 = [1, 0, 0]
  let bisector: Vec3 = [0, 1, 0]
  let section: Vec4 = [0, 0, 0, 0]
  let tangent: Vec3 = [0, 0, 1]
  m.grid(desk ? 56 : 86, desk ? 35 : 46, (u, v, i) => {
    const a = (u - 0.5) * tau
    const sa = sin(a)
    const ca = cos(a)
    if (!i) {
      section = sectionAt(v)
      // Transport the cross section around the bend, including when the
      // wrist swings through vertical. Rebuild the frame from the shoulder.
      const plus = sectionAt(v + 0.001)
      const minus = sectionAt(v - 0.001)
      tangent = norm(sub([plus[0], plus[1], plus[2]], [minus[0], minus[1], minus[2]]))
      bisector = norm(cross(axis, tangent))
      axis = cross(tangent, bisector)
    }
    const [X, Y, Z, r] = section
    const w = smooth(0.05, 0.62, v)
    const d = blend3([sa, -ca * w, ca * (1 - w)], add(scale(axis, sa), scale(bisector, ca)), bend)
    const ring = add([X, Y, Z], scale(d, r))
    const flow = blend3([s * 0.36 + 0.46 * sa, 0.77, 0.35], add(scale(d, 0.36), scale(tangent, 0.86)), bend)
    const U = mix(512 + s * (141 + 39 * sa), 748 - 128 * v + 18 * ca, bend)
    const V = mix(660 + 162 * v, 861 + 32 * sa, bend)
    const shade = mix(0.98 + 0.15 * ca, 1.1, bend)
    if (release < 1) {
      const [pos, oldU, oldV, len, hair, tone] = folded(body, s, a, v)
      // Unfold forward past the loose end of the scarf before lifting.
      const liftArc = sin(PI * v) ** 2
      pos[0] += 190 * release * liftArc
      pos[1] += 110 * release * liftArc
      pos[2] += 210 * release * smooth(0.38, 0.79, v)
      fur(blend3(pos, ring, release), mix(oldU, U, release), mix(oldV, V, release),
        mix(len, 8, release), blend3(hair, flow, release), mix(tone, shade, release))
    } else {
      fur(ring, U, V, 8, flow, shade)
    }
  })
}

export function paws(
  m: Mesh,
  q: AvatarPose,
  body: BodyFn,
  fur: FurFn,
  head: Transform3
): [number, number] | undefined {
  const desk = q.desk === 'gaming'
  const fallbackHot: Vec2 = [162, -36]
  const currentHot = elem(hot, q.key % hot.length, fallbackHot)
  const nextHot = elem(hot, q.nextKey % hot.length, fallbackHot)
  const x = mix(currentHot[0], nextHot[0], q.reach)
  const y = mix(currentHot[1], nextHot[1], q.reach)
  const cover = q.coverMouth ?? 0
  for (const s of [-1, 1]) {
    const viewerLeft = s < 0
    const isKeyboard = !viewerLeft
    const t = viewerLeft ? 0 : cover
    if (!desk && !t) {
      m.grid(86, 46, (u, v) => fur(...folded(body, s, (u - 0.5) * tau, v)), viewerLeft)
      continue
    }
    const xf = isKeyboard ? keyboard : mouse(q)
    const cx = isKeyboard ? x - 6 : 0
    const cy = isKeyboard ? y - 53 : -32
    const h = isKeyboard ? 48 - 8 * q.press + 32 * q.lift : 74 - 2 * q.click
    const rest = desk ? xf([cx, cy, h + 42]) : body([148, 858, 171])
    // The camera is orthographic. Track the projected lip line under yaw,
    // keeping the full thickness of the curled toes in front of the cheek.
    const target = head([6, 545, 224 - 24 * smooth(0, 45, abs(q.yaw))])
    target[2] = max(358 + q.crane * 30, target[2] + 91) + 36 * smooth(-35, -80, q.yaw)
    const arc = 4 * t * (1 - t)
    const center = add(blend3(rest, target, t), scale([42, -16, desk ? 55 : 110], arc))
    const pivot = desk ? add(center, scale(sub(xf([cx, cy, h + 43]), rest), 1 - t)) : center
    renderArm(m, fur, body, s, pivot, t, desk)
    const first = m.count
    const roll = isKeyboard ? -(q.key - 1.5) * 0.029 : q.bank
    const spin = rotate(roll * (1 - t), (isKeyboard ? -0.16 * q.lift : 0.035 * q.click) * (1 - t), 0)
    const bank = rotate(0, 0, -0.10 * (1 - t))
    const liftRot = rotate(0, mix(-Math.acos(tilt), 0.12, t), 0)
    // Turn the toes inward, then up. Pitch and yaw together cant the lips.
    const curl = rotate(0, 0, (PI - 0.09 + q.roll * rad - sin(q.pitch * rad) * sin(q.yaw * rad)) * t)
    const size = desk ? 1 : mix(0.46, 1, smooth(0, 0.38, t))
    const paw: Transform3 = (p) => t
      ? add(center, scale(curl(liftRot(bank(spin(p)))), size))
      : xf(add([cx, cy, h + 42], spin(p)))
    m.grid(72, 36, (u, v) => {
      const a = tau * (u - 0.5)
      const b = PI * (v - 0.5)
      const px = 70 * sin(a) * cos(b)
      const py = 61 * sin(b)
      const pz = 44 * cos(a) * cos(b)
      const groove = bell((abs(px) - 20) / 4) * smooth(20, 48, py)
      fur(paw([px, py - 7 * groove, pz - 6 * groove]), 512 + s * 167 + px, 852 + py * 0.67, 7, curl([px * 0.009, 0.7, 0.36]), 1.13)
    })
    // Three lobes share the palm, with short, separately curled tips.
    for (let i = -1; i <= 1; i += 1) {
      m.grid(32, 18, (u, v) => {
        const a = (u - 0.5) * tau
        const b = PI * (v - 0.5)
        const px = 41 * i + 25 * sin(a) * cos(b)
        const py = 46 - (8 - 5 * t) * abs(i) + 34 * sin(b)
        const pz = 37 * cos(a) * cos(b) - 4 - (isKeyboard ? q.press * (3 - 6 * abs(i)) : q.click * (1 - t) * (i > 0 ? 6 : 1))
        fur(paw([px, py, pz]), 512 + s * 170 + px, 842 + py * 0.75, 5.6, curl([0.26 * i + 0.22 * sin(a), 0.68, 0.46]), 1.37 + 0.24 * cos(a))
      })
    }
    if (!desk) return [first, m.count] // Preserve the face's guard-hair seed across the extra grids.
  }
  return undefined
}
