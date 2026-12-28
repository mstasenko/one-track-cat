import { sin, cos, abs, max, PI, tau, rad, mix, blend4, profile, smooth, bell, rotate, add, sub, scale, cross, norm, elem, Mesh } from './mesh'
import { deskStyle, deskStyles } from './desk-styles'
import { boardShadow, dynamicKeys, getStaticDeskSnapshot, handBoard, hotKeys, planeAt, slab, tilt } from './keyboard'
import { mouseFoot, mouseFrame, pointer } from './pointer'
import type { AvatarPose, Transform3, Vec2, Vec3, Vec4 } from './types'

export { getStaticDeskSnapshot } from './keyboard'

export function peripherals(m: Mesh, q: AvatarPose): void {
  const style = deskStyle(q.desk)
  if (!style) return
  const detail = m.detail
  m.detail = 1
  // The mat shader reads the mouse position and the board's shadow box from the flow attribute.
  const [fx, fy] = mouseFoot(q, style.mouse)
  slab(m, planeAt, 468, 192, 43, [[1, -10], [0, -6], [2, 0], [5, 2], [191.9, 2]], style.mat.bed, 80, [fx, fy, ...boardShadow(style.board)])
  // The pad is mat material in its own frame, so its flow is too: the mouse position moves with the pad to keep the
  // contact shadow under the mouse, and the board's shadow box shrinks to nothing (-281, -106) with no underglow
  // (+512); the box sits at the mat's (165, 23), well off the pad. The pad top stays under a rolled shell's low edge.
  const { pad } = style.mat
  // Inner rings and more rim segments keep the per-vertex forearm shadow soft: with only a rim it stretched into a hard
  // triangle across the felt when the mouse was right of centre. The pad sits 313 left so the mouse overhangs evenly.
  const padAt: Transform3 = ([x, y, z]) => planeAt([x - 313, y + 6, z])
  if (pad) slab(m, padAt, 112, 150, 32, [[0, 1], [1, 3], [3, 4], [30, 4], [57, 4], [84, 4], [111.9, 4]], pad, 48, [fx + 313, fy - 6, -281, 406])
  if (m.skipStaticDesk) m.staticDeskSplit = m.count
  else m.appendSnapshot(getStaticDeskSnapshot(style))
  dynamicKeys(m, style, q)
  pointer(m, q, style.mouse)
  m.detail = detail
}

const arms: readonly (readonly number[])[] = [
  [624, 164, 20, 31, -48], [685, 181, 56, 76, -4], [749, 199, 68, 90, 47], [795, 200, 83, 92, 100],
  [835, 182, 113, 90, 153], [874, 154, 137, 86, 175], [896, 136, 127, 67, 177],
  [916, 113, 97, 41, 173], [922, 97, 47, 21, 170], [925, 97, 2, 2, 170]
]

const blend3 = (a: Vec3, b: Vec3, t: number): Vec3 => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)]

type BodyFn = (p: Vec3, mount?: number, hover?: boolean) => Vec3
type FurFn = (p: Vec3, u: number, v: number, len: number, dir: Vec3, shade?: number, tint?: Vec3, material?: number) => void

// Retain the folded portrait silhouette as the starting section of the lift.
function folded(body: BodyFn, s: number, a: number, v: number): [Vec3, number, number, number, Vec3, number] {
  const y = mix(624, 925, v)
  const arm = profile(arms, y)
  const c = arm[0] ?? 0
  const w = arm[1] ?? 0
  const d = arm[2] ?? 0
  const b = arm[3] ?? 0
  const x = c + sin(a) * w
  const toe = bell((y - 888) / 35) * smooth(140, 20, x)
  const z = b + cos(a) * d - toe * 5 * (0.5 + 0.5 * cos(x * 0.143 + y * 0.038)) ** 6
  const Y = y + 3 * sin(a) + toe * 1.3 * cos(0.143 * x)
  return [body([x * s, Y, z]), 512 + s * (x + 6 - 15 * bell((y - 735) / 85)), Y, 6.4, [s * (0.6 * sin(a) - 0.48), 0.74, 0.1], 0.86]
}

function renderArm(
  m: Mesh, fur: FurFn, body: BodyFn, s: number, p: Vec3, t: number, desk: boolean, raise: number, swing = 0
): void {
  const bend = smooth(0, 0.31, t)
  // Tuck the raised elbow into the chest and soften the arch behind the paw. The mouth-covering bend takes over on its own path.
  const lift = smooth(0, 1, raise) * (1 - bend)
  const release = desk ? 1 : smooth(0, 0.38, t)
  const [x, y, z] = p
  const start = body([s * 162, 610, -22])
  // Back off the inward elbow tuck during an inward paw wave so the raised forearm clears a hanging scarf tail.
  const tuckRatio = smooth(-35, 0, s * swing)
  const tuck = lift * tuckRatio
  const mid = body([s * (234 - 22 * tuck), 703, 122 - 36 * lift])
  const path: readonly (readonly number[])[] = [
    [0, ...start, 29], [0.28, ...mid, 70 + 4 * tuck],
    [0.61, x * 0.58 + mid[0] * 0.42, y - 23 + 16 * lift, z - 98, 66],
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
  let shoulder = 0
  m.grid(desk ? 56 : 86, desk ? 35 : 46, (u, v, i) => {
    const a = (u - 0.5) * tau
    const sa = sin(a)
    const ca = cos(a)
    if (!i) {
      section = sectionAt(v)
      shoulder = lift * smooth(0.05, 0.24, v) * smooth(0.92, 0.56, v)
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
    // Let the ring follow the lifted forearm and sweep its underside back into the torso.
    const d = blend3([sa, -ca * w, ca * (1 - w)], add(scale(axis, sa), scale(bisector, ca)), bend + 0.35 * shoulder)
    const lock = shoulder ? sin(10 * a + 13 * v) + 0.5 * sin(17 * a - 22 * v) : 0
    const ring = add([X + s * 25 * shoulder * ca * (ca < 0 ? tuckRatio : 1), Y, Z], scale(d, r + shoulder * lock))
    const flow = blend3([s * 0.36 + 0.46 * sa, 0.77, 0.35], add(scale(d, 0.36), scale(tangent, 0.86)), bend)
    const U = mix(512 + s * (141 + 39 * sa), 748 - 128 * v + 18 * ca, bend)
    const V = mix(660 + 162 * v, 861 + 32 * sa, bend)
    const shade = mix(0.98 + 0.15 * ca, 1.1, bend)
    if (shoulder) {
      // Longer inner locks cross the join. Keep their roots fixed in the coat as the paw waves.
      const inner = smooth(0.35, -0.7, s * sa)
      const len = 8 + shoulder * (4 + 3 * inner + 2 * lock)
      const dir = blend3(flow, [s * (0.3 - 0.8 * inner + 0.24 * lock), 0.78, 0.57], shoulder)
      fur(ring, U, V, len, dir, mix(shade, 1.32 - 0.2 * ca + 0.12 * lock, shoulder))
    } else if (release < 1) {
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
  const [elbow, wrist] = [sectionAt(0.6), sectionAt(0.97)]
  m.occlude([elbow[0], elbow[1], elbow[2]], [wrist[0], wrist[1], wrist[2]], 0.5 * (elbow[3] + wrist[3]))
}

export function paws(
  m: Mesh,
  q: AvatarPose,
  body: BodyFn,
  fur: FurFn,
  head: Transform3
): [number, number] | undefined {
  const style = deskStyle(q.desk)
  const desk = style !== undefined
  // Without a desk only the covering paw moves; it starts from the gaming desk's keys.
  const { board, mouse } = style ?? deskStyles.gaming
  const hot = hotKeys(board)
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
      m.occlude(body([s * 199, 749, 47]), body([s * 120, 905, 170]), 62)
      continue
    }
    const xf = isKeyboard ? handBoard(board) : mouseFrame(q, mouse)
    // Paw gestures (motion rows, desk only): pawL / pawR lift the viewer-left (mouse) or right (keyboard) paw up to
    // 120 units clear of the board, and pawWave swings a lifted paw side to side at 2.5 Hz on the avatar clock.
    const raise = desk ? (viewerLeft ? q.pawL ?? 0 : q.pawR ?? 0) : 0
    const swing = 45 * (q.pawWave ?? 0) * smooth(0.3, 0.9, raise) * sin(tau * 2.5 * q.time)
    const cx = (isKeyboard ? x - 6 : 0) + swing
    const cy = isKeyboard ? y - 53 : mouse.palm[0]
    // The pads rest on the key tops and the palm on the mouse; a press goes down by the key travel.
    const h = (isKeyboard ? board.cap.top + 4 - board.cap.travel * q.press + 32 * q.lift : mouse.palm[1] - 2 * q.click) + 120 * raise
    const rest = desk ? xf([cx, cy, h + 42]) : body([148, 858, 171])
    // The camera is orthographic. Track the projected lip line under yaw,
    // keeping the full thickness of the curled toes in front of the cheek.
    const target = head([6, 545, 224 - 24 * smooth(0, 45, abs(q.yaw))])
    target[2] = max(358 + q.crane * 30, target[2] + 91) + 36 * smooth(-35, -80, q.yaw)
    const arc = 4 * t * (1 - t)
    const center = add(blend3(rest, target, t), scale([42, -16, desk ? 55 : 110], arc))
    const pivot = desk ? add(center, scale(sub(xf([cx, cy, h + 43]), rest), 1 - t)) : center
    renderArm(m, fur, body, s, pivot, t, desk, raise, swing)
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
