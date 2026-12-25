import { bell, cell, max, mix, PI, profile, sat, sin, smooth, sqrt } from './mesh'
import { lip, lipScallop, muzzle, pad, sagittal } from './profiles'
import type { mandible } from './articulation'
import type { Transform3, Vec3 } from './types'

export const eyeX = 82
export const eyeW = 36

// The eyeball's depth is eyeRest + turn * eyeTurn (character.ts eyeZ).
export const eyeRest = (x: number, y: number): number =>
  117 - 0.29 * (x - eyeX) - 0.12 * (y - 365) + sqrt(max(36, 53 ** 2 - (x - eyeX) ** 2 - (y - 365) ** 2))
export const eyeTurn = (x: number, y: number): number => -7 - 0.20 * (x - eyeX) + 0.085 * (y - 365)

/** What face() takes from the frame: the pose, the cat's head shape and the worn hat and glasses. */
export interface FacePose {
  turn: number
  sass: number
  wow: number
  hype: number
  browLift: number
  open: number
  spread: number
  round: number
  yawn: number
  lift: number
  width: number
  padSpan: number
  bare: number
  breadth: number
  cheekLift: number
  jowl: number
  mh: number
  hatOn: boolean
  bareBrow: boolean
  jaw: ReturnType<typeof mandible>
  head: Transform3
}

// Slots of one vertex's face terms. Those after TURN_NECK are written in front of the ear (cs > 0) only.
const RX = 0, RY = 1, RL = 2, RCS = 3, SOCKET = 4, REAR = 5, NAPE = 6, INFLUENCE = 7, LOWER_FACE = 8, LATERAL = 9, ARCH = 10,
  CHEEK = 11, CHIN = 12, JOWL_Y = 13, JOWL_X = 14, LIFT_Y = 15, BROW = 16, SASS_X = 17, BROW_X = 18, NECK = 19,
  TURN_NECK = 20, Z0 = 21, RELIEF = 22, RELIEF_MIX = 23, CUSHION = 24, UNDER_PAD = 25, PAD_FOLD = 26, RECESS = 27,
  CORNER = 28, LIP_LINE = 29, EYE = 30, EYE_TURN = 31, EYE_RIM = 32, EYE_MIX = 33, SOCKET_RIM = 34, UP = 35, BOW = 36,
  BOW_YAWN = 37, BOW_L0 = 38, BOW_L1 = 39, PAD_ROLL = 40, DOME = 41, SCALLOP = 42, DROP_L = 43, ROLL_L = 44, SWELL = 45,
  TAPER = 46, TAPER_TURN = 47, TAPER_X = 48, TAPER_CS = 49, CHIN_L = 50
export const FACE_TERMS = 51

/** Writes the terms of face() that depend on the rest vertex alone into t[o..o + FACE_TERMS): its height y on the
 * skull, the sine and cosine of its angle, its offset l from the lip line, its distance from the eye socket and the skull
 * section at y. No pose and no look enters them, so the cached skin patches keep them for every frame and cat
 * (SkinInvariant.face), and facePoint() finishes face() from them with the original operations in their original
 * order: the mesh stays bit-identical. Every other face() call writes them to a scratch first. */
export function faceRest(y: number, l: number, socket: number, section: readonly number[], sn: number, cs: number, t: Float64Array, o: number): void {
  const w = section[0] ?? 0
  const x = w * sn + (cs > 0 ? (180 - w) * sn * smooth(0.92, 0.66, sn) * smooth(258, 307, y) * smooth(549, 513, y) : 0)
  const lowerFace = smooth(370, 490, y)
  const chin = smooth(395, 505, y) * smooth(45, 135, x) * max(0, cs)
  t[o + RX] = x
  t[o + RY] = y
  t[o + RL] = l
  t[o + RCS] = cs
  t[o + SOCKET] = socket
  t[o + REAR] = section[2] ?? 0
  t[o + NAPE] = section[3] ?? 0
  t[o + INFLUENCE] = smooth(0, 18, socket) * smooth(98, 45, x) * bell((y - 480) / 42) * max(0, cs)
  t[o + LOWER_FACE] = lowerFace
  t[o + LATERAL] = smooth(116 - 70 * lowerFace, 189 - 30 * lowerFace, x)
  t[o + ARCH] = bell((y - 385) / 38)
  t[o + CHEEK] = bell((y - 415) / 66)
  t[o + CHIN] = chin
  t[o + JOWL_Y] = bell((y - 439) / 51)
  t[o + JOWL_X] = smooth(72, 131, x)
  t[o + LIFT_Y] = smooth(506, 481, y)
  t[o + BROW] = bell((y - 322) / 22) * bell((x - 87) / 54) * smooth(0, 22, socket)
  t[o + SASS_X] = (x - 86) * 0.24
  t[o + BROW_X] = 11 + 6 * smooth(110, 60, x)
  t[o + NECK] = smooth(465, 555, y)
  t[o + TURN_NECK] = smooth(468, 555, y)
  if (cs > 0) frontRest(x, y, l, socket, cs, (section[1] ?? 0) * cs, t, o)
}

function frontRest(x: number, y: number, l: number, socket: number, cs: number, z: number, t: Float64Array, o: number): void {
  const cushion = pad(x, y)
  t[o + Z0] = z
  // The relief that no pose moves: brow, cheeks, pads and muzzle.
  const line = lip(x)
  const brow = bell((x - 83) / 63) * bell((y - 321) / 27)
  z += 31 * brow + 23 * bell((x - 106) / 59) * bell((y - 412) / 33)
  z += 31 * bell(x / 50) * bell((y - 340) / 48) + 31 * bell(x / 45) * bell((y - 401) / 55)
  z += 44 * cushion + 22 * bell(x / 89) * bell((y - 480) / 46)
  if (y > 376 && x < 105) {
    const muzzleSection = profile(muzzle, y)
    const depth = muzzleSection[0] ?? 0
    const curve = muzzleSection[1] ?? 0
    const front = depth - curve * x * x / (1 + 0.00022 * x * x) + 14 * cushion - 8 * bell(x / 9) * bell((y - 471) / 19) - 6 * bell((y - line) / 5)
    z = mix(z, front, smooth(376, 412, y) * smooth(105, 47, x))
  }
  t[o + RELIEF] = z
  t[o + RELIEF_MIX] = smooth(0.02, 0.35, cs)
  t[o + CUSHION] = cushion
  t[o + UNDER_PAD] = smooth(468, 485, y)
  t[o + PAD_FOLD] = smooth(111, 60, x)
  t[o + RECESS] = 10 * smooth(26, 52, x)
  t[o + CORNER] = smooth(121, 61, x)
  t[o + LIP_LINE] = bell((y - line - 2) / 23)
  if (socket < 22) {
    t[o + EYE] = eyeRest(x, y)
    t[o + EYE_TURN] = eyeTurn(x, y)
    t[o + EYE_RIM] = 4.3 * sin(PI * sat(socket / 16))
    t[o + EYE_MIX] = smooth(22, 3, socket)
  }
  t[o + SOCKET_RIM] = smooth(0, 22, socket)
  t[o + UP] = 0.95 * cushion + 0.48 * bell((x - 77) / 46) * bell((y - 442) / 39)
  t[o + BOW] = 4 * smooth(15, 32, x) * smooth(71, 35, x)
  t[o + BOW_YAWN] = bell((x - 16) / 12)
  t[o + BOW_L0] = smooth(-20, 0, l)
  t[o + BOW_L1] = smooth(28, 0, l)
  // Round the whisker beds forward, rolling their outer halves past the corners.
  const padRoll = smooth(-59, -17, l) * smooth(86, 42, x)
  const dome = smooth(4, 34, x) * padRoll
  t[o + PAD_ROLL] = padRoll
  t[o + DOME] = dome
  t[o + SCALLOP] = lipScallop(x)
  t[o + DROP_L] = smooth(26, 0, l)
  t[o + ROLL_L] = smooth(0, -22, l)
  t[o + SWELL] = dome * smooth(0, -14, l)
  // Contract across the jaw, keeping the sagittal curve and hinge depth.
  t[o + TAPER] = 0.10 * smooth(-18, 0, l) + 0.31 * smooth(0, 33, l)
  t[o + TAPER_TURN] = 0.12 * smooth(0, 42, l)
  t[o + TAPER_X] = smooth(151, 58, x)
  t[o + TAPER_CS] = smooth(0.1, 0.52, cs)
  t[o + CHIN_L] = smooth(15, 0, l)
}

// The relief's depth at the vertex: the rest relief, the bridge of the turned nose, the lips drawn back by the open
// jaw, and the eye socket.
function relief(f: FacePose, t: Float64Array, o: number): number {
  const { turn, open } = f
  const x = cell(t, o + RX)
  const y = cell(t, o + RY)
  let z = cell(t, o + RELIEF)
  if (turn && x < 118) {
    const sagittalSection = profile(sagittal, y)
    const depth = sagittalSection[0] ?? 0
    const curve = sagittalSection[1] ?? 0
    const bridge = depth - curve * x * x / (1 + 0.00012 * x * x) + 9 * cell(t, o + CUSHION) - 3 * bell(x / 10) * bell((y - 470) / 14)
    z = mix(z, bridge, turn * smooth(118, 42, x) * smooth(232, 268, y))
  }
  const padFold = (38 + turn * 42) * smooth(0.25, 1, x / f.padSpan) * cell(t, o + PAD_FOLD)
  // Draw the corner back along the mandible independently of the lip span.
  const recess = 18 + turn * (97 - 26 * open + cell(t, o + RECESS))
  // Keep the arch forward around the canines, with the same endpoint at the corner.
  const fold = x / f.width
  const corner = recess * smooth(0.42, 1.05, fold - 0.55 * turn * fold * max(0, 1 - fold)) * cell(t, o + CORNER)
  z -= open * mix(padFold, corner, cell(t, o + UNDER_PAD)) * cell(t, o + LIP_LINE)
  if (cell(t, o + SOCKET) >= 22) return z
  return mix(z, cell(t, o + EYE) + turn * cell(t, o + EYE_TURN) + 1.4 + cell(t, o + EYE_RIM), cell(t, o + EYE_MIX))
}

/** face() of the vertex whose faceRest() terms are at t[o]: the posed point on side s (lower: the lower lip and jaw). */
export function facePoint(f: FacePose, s: number, lower: boolean, t: Float64Array, o: number): Vec3 {
  const { turn, open, width, jowl } = f
  const x = cell(t, o + RX)
  const y = cell(t, o + RY)
  const c = cell(t, o + RCS)
  let z = c > 0 ? mix(cell(t, o + Z0), relief(f, t, o), cell(t, o + RELIEF_MIX)) : mix(cell(t, o + REAR), cell(t, o + NAPE), turn) * c
  const influence = cell(t, o + INFLUENCE)
  // Hold the sockets and nasal bridge still. Fade to the fitted crown and
  // the lower jaw before joining the neck. Work in head space before yaw.
  const lowerFace = cell(t, o + LOWER_FACE)
  const crown = smooth(f.hatOn ? 300 : 236, 373, y)
  const temple = f.bareBrow ? 1 : 1 - 0.86 * bell((y - 354) / 51)
  const arch = 8 * f.bare * cell(t, o + ARCH)
  const fullness = f.breadth + arch + f.cheekLift * cell(t, o + CHEEK) + jowl * lowerFace
  const contour = cell(t, o + LATERAL) * crown * temple
  const chin = cell(t, o + CHIN)
  let X = x * (1 + influence * (f.mh - 1 + 0.028 * f.spread - 0.066 * f.round)) + contour * fullness
  z -= chin * (5 * f.bare + max(0, -jowl))
  z += (0.36 * f.cheekLift + 0.23 * jowl) * cell(t, o + JOWL_Y) * cell(t, o + JOWL_X) * max(0, c)
  z += influence * (f.round * 8 + open * 2) * cell(t, o + LIFT_Y)
  let Y = y + cell(t, o + BROW) * (f.sass * (s * 8 - cell(t, o + SASS_X)) - f.wow * 10 - f.hype * 5 - f.browLift * cell(t, o + BROW_X))
  Y += (contour * lowerFace * 0.5 + 0.64 * chin) * jowl
  Y -= cell(t, o + NECK) * smooth(183, -21, z) * 16
  Y += turn * cell(t, o + TURN_NECK) * (27 * smooth(106, -109, z) - 13 * bell((z - 83) / 68) - 10 * smooth(25, 145, z))
  if (c > 0) {
    const up = f.lift * cell(t, o + SOCKET_RIM) * cell(t, o + LIFT_Y) * cell(t, o + UP)
    Y -= up
    z += up * 0.57
    const bow = cell(t, o + BOW) + 2 * f.yawn * cell(t, o + BOW_YAWN)
    Y -= bow * cell(t, o + BOW_L0) * cell(t, o + BOW_L1)
    // Leave the tooth row clear as the jaw opens or turns.
    const flank = 17 * smooth(width * (0.72 + 0.28 * turn), width + 12, x)
    const drop = mix(cell(t, o + SCALLOP), flank, open + turn * (1 - open)) * cell(t, o + DROP_L)
    Y += mix(drop * cell(t, o + PAD_ROLL), (16 - 6 * turn) * cell(t, o + DOME), cell(t, o + ROLL_L))
    const swell = cell(t, o + SWELL)
    X += 6 * swell
    z += (20 - 12 * turn) * swell
    X *= 1 - mix(cell(t, o + TAPER), cell(t, o + TAPER_TURN), turn) * cell(t, o + TAPER_X) * cell(t, o + TAPER_CS)
    const l = cell(t, o + RL)
    if (lower) z -= 10 * turn * open * smooth(width, 15, x) * cell(t, o + CHIN_L)
    if (open && l > -62) [Y, z] = f.jaw(x, Y, z, l, lower)
  }
  return f.head([s * X, Y, z])
}

const scratch = new Float64Array(FACE_TERMS)

/** face() of any vertex: its terms into a scratch (facePoint() reads them all before anything can call face() again),
 * then the pose. */
export function faceAt(
  f: FacePose, s: number, y: number, lower: boolean, l: number, socket: number, section: readonly number[], sn: number, cs: number
): Vec3 {
  faceRest(y, l, socket, section, sn, cs, scratch, 0)
  return facePoint(f, s, lower, scratch, 0)
}
