import { sin, cos, abs, sqrt, max, min, PI, mix, elem, num, Mesh } from './mesh'
import { deskStyles, type DeskStyle, type KeyboardStyle, type Lamp } from './desk-styles'
import type { AvatarPose, Transform3, Vec2, Vec4 } from './types'

// Local coordinates are across the mat, toward the player's screen, and up.
export const tilt = 0.615
const depth = sqrt(1 - tilt * tilt)
export const plane: Transform3 = ([x, y, z]) => [x, 868 + y * tilt - z * depth, 321 + y * depth + z * tilt]
export const planeAt: Transform3 = ([x, y, h]) => plane([512 + x, y, h])
// Right-handed layout from the cat's perspective (facing viewer): mouse on viewer-left, keyboard on viewer-right.
const keyboard: Transform3 = ([x, y, z]) => plane([677 + x * 0.995 + y * 0.10, 17 - x * 0.10 + y * 0.995, z])

// Four circular corners linked by straight rails. Shared by the case,
// bevels, inset key wells, pad binding and keycaps.
function rect(a: number, w: number, h: number, r: number): Vec2 {
  const t = a === 1 ? 0 : a
  const i = Math.floor(t * 4)
  const b = (i + min(1, (t * 4 - i) * 1.34)) * PI / 2
  return [(i === 0 || i === 3 ? 1 : -1) * (w - r) + r * cos(b), (i < 2 ? 1 : -1) * (h - r) + r * sin(b)]
}

export function slab(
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

export function outline(m: Mesh, xf: Transform3, w: number, h: number, r: number, z: number, thick: number, mat: Vec4, segments = 64): void {
  m.tube((u) => xf([...rect(u, w, h, r), z]), thick, mat, segments, 5)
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

function keyCodeFor(b: KeyboardStyle, row: number, i: number, rowLen: number): string | null {
  if (row === 1 && i === 2) return 'W'
  if (row === 2 && i >= 1 && i <= 3) return 'ASD'[i - 1] ?? null
  if (row === 4 && i === 3) return ' '
  if (!b.arrows) return null
  if (row === 3 && i === rowLen - 2) return '↑'
  if (row === 4 && i >= 7) return '→↓←'[i - 7] ?? null
  return null
}

/** Half the layout width: every row has the same number of units. */
const reachOf = (b: KeyboardStyle): number => b.pitch / 2 * (b.rows[0] ?? []).reduce((a, s) => a + s, 0)

/** The board half on side s (+1 holds W, A, S and D) in the frame of its own centre; one board when not split. */
function half(b: KeyboardStyle, s: number): Transform3 {
  if (!b.split) return keyboard
  const { gap, turn } = b.split
  const at = s * (reachOf(b) / 2 + gap)
  const c = cos(s * turn)
  const n = sin(s * turn)
  return ([x, y, z]) => keyboard([at + x * c - y * n, x * n + y * c, z])
}

/** x and y are in the frame of the key's board half; `across` is x over the whole layout, -reach to reach. */
interface Key { row: number; i: number; x: number; y: number; across: number; span: number; code: string | null; xf: Transform3 }

function eachKey(b: KeyboardStyle, fn: (key: Key) => void): void {
  const halfPitch = b.pitch / 2
  const mid = (b.rows.length - 1) / 2
  const reach = reachOf(b)
  for (const [row, units] of b.rows.entries()) {
    let start = -reach
    for (const [i, span] of units.entries()) {
      const x = -(start + halfPitch * span)
      start += b.pitch * span
      const s = Math.sign(x)
      // A split board's keys sit in their half's frame: the half's centre is the origin.
      const local = b.split ? x - s * reach / 2 : x
      fn({ row, i, x: local, y: (row - mid) * b.pitch, across: x, span, code: keyCodeFor(b, row, i, units.length), xf: half(b, s) })
    }
  }
}

const isWasd = (code: string | null): boolean => code !== null && 'WASD'.includes(code)

function renderKeycap(m: Mesh, b: KeyboardStyle, q: AvatarPose, key: Key, lamp: Lamp, stripAt: number): void {
  const { row, i, x, y, span, code } = key
  const mid = (b.rows.length - 1) / 2
  const halfH = b.pitch / 2 - 2
  const w = span * b.pitch / 2 - 1.7
  const k = code ? 'WASD'.indexOf(code) : -1
  const down = k >= 0 && q.key === k ? q.press : 0
  const top = b.cap.top + abs(mid - row) * b.cap.sculpt - b.cap.travel * down
  const led = lamp(stripAt)
  const [tiltY, dish] = b.cap.dish
  const xf: Transform3 = ([a, c, h]) => key.xf([x + a, y + c, h + tiltY * c * (row - mid) + dish * c * c])
  const { accent, press } = b
  const cap: Vec4 = k >= 0
    ? [accent[0] + down * press[0] * 0.5, accent[1] + down * press[1] * 0.5, accent[2] + down * press[2] * 0.5, accent[3]]
    : i === 0 || span > 1 || code ? b.mod : b.key
  const plate = (b.case.rings.at(-1)?.[1] ?? 24) - 1
  slab(m, xf, w, halfH, b.cap.r, b.cap.rings(plate, top, down, halfH),
    (_a, _b, j) => (j < 2 ? led : j === 2 ? b.stem : j === 3 ? b.side ?? led : cap), 16)
  const glyphLines = code ? glyphs[code] : undefined
  if (code && glyphLines) {
    for (const line of glyphLines) {
      for (let j = 0; j < line.length - 2; j += 2) {
        m.tube((t) => xf([mix(num(line, j), num(line, j + 2), t), mix(num(line, j + 1), num(line, j + 3), t), top + 1]),
          code === ' ' ? 1.1 : 1.6, k >= 0 ? b.glyph[0] : b.glyph[1], 1, 5)
      }
    }
  } else {
    const z = top + 0.58
    const mark = b.legend(stripAt)
    m.grid(1, 1, (u, v) => m.point(xf([u * 7 - 5, v * 2.5 - 5, z]), [u, v], mark))
  }
}

function keys(m: Mesh, b: KeyboardStyle, q: AvatarPose, wasd: boolean): void {
  const reach = reachOf(b)
  eachKey(b, (key) => {
    if (isWasd(key.code) !== wasd) return
    // The LED gradient runs across the whole layout, split or not.
    renderKeycap(m, b, q, key, b.skirt, (key.across + reach) / (2 * reach))
  })
}

/** Where the paw rests on W, A, S and D, in the frame of the hand's board half. */
export function hotKeys(b: KeyboardStyle): readonly Vec2[] {
  const cached = hotCache.get(b)
  if (cached) return cached
  const hot: Vec2[] = []
  eachKey(b, ({ code, x, y }) => {
    const k = code ? 'WASD'.indexOf(code) : -1
    if (k >= 0) hot[k] = [x, y]
  })
  hotCache.set(b, hot)
  return hot
}
const hotCache = new Map<KeyboardStyle, readonly Vec2[]>()

export const handBoard = (b: KeyboardStyle): Transform3 => half(b, 1)

export interface DeskSnapshot {
  vertices: Float32Array
  indices: Uint32Array
  n: number
  count: number
}

const cachedStaticDesk = new Map<DeskStyle, DeskSnapshot>()

/** The parts of a desk style that never move: mat border, case and every key but W, A, S and D. */
export function getStaticDeskSnapshot(style: DeskStyle = deskStyles.gaming): DeskSnapshot {
  const cached = cachedStaticDesk.get(style)
  if (cached) return cached
  const tmp = new Mesh()
  tmp.detail = 1
  const { board: b, mat } = style
  outline(tmp, planeAt, 459, 183, 38, 3, 2.2, mat.edge)
  for (const s of [-1, 1]) {
    tmp.tube((u) => planeAt([825 * u - 412, 182 * s, 5]), 1.55, mat.stitch[0], 4, 5)
    tmp.tube((u) => planeAt([458 * s, 271 * u - 135, 5]), 1.55, mat.stitch[1], 4, 5)
  }
  const { w, h, r, rings } = b.case
  const top = rings.at(-1)?.[1] ?? 24
  // Two halves share the one board's triangle budget.
  const halves = b.split ? [1, -1] : [0]
  for (const s of halves) {
    const xf = half(b, s)
    slab(tmp, xf, w, h, r, rings, (x, _y, i) => (i === 2 ? b.strip((x + w) / (2 * w)) : i === 1 || i === 3 ? b.rim : b.base), 48 / halves.length)
    outline(tmp, xf, w - 3, h - 3, r - 3, top - 4, 1.8, b.outline, 64 / halves.length)
  }
  keys(tmp, b, { key: -1, press: 0 } as AvatarPose, false)
  const snap = tmp.snapshot()
  cachedStaticDesk.set(style, snap)
  return snap
}

export function dynamicKeys(m: Mesh, style: DeskStyle, q: AvatarPose): void {
  const detail = m.detail
  m.detail = 1
  keys(m, style.board, q, true)
  m.detail = detail
}

/** The board's shadow box on the mat as the mat shader reads it: the change of its half size from the gaming
 * board's (281 x 106, built into the shader, so the gaming mat's vertices stay as they were), plus 512 on the
 * height when the board has no light underneath. */
export function boardShadow(b: KeyboardStyle): Vec2 {
  const reach = reachOf(b)
  const w = b.split ? reach / 2 + b.split.gap + b.case.w : b.case.w - 3
  const h = b.case.h + 1 + (b.split ? b.case.w * abs(sin(b.split.turn)) : 0)
  return [w - 281, h - 106 + (b.underglow ? 0 : 512)]
}
