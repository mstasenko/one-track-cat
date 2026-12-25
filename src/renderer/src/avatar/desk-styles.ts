import type { AvatarDesk } from '@shared/types'
import { min, max, blend4, elem, rgb, sat } from './mesh'
import type { Vec2, Vec3, Vec4 } from './types'

// Material ids 30-36 are the desk block of the fragment shader: 31 brushed metal, 32 emissive, 33 the mat
// weave, 34/35 stitching, 36 mouse buttons; everything else is 30 (satin plastic).
export const color = (hex: string, id = 30): Vec4 => [...rgb(hex), id]

const rgbStrip: readonly Vec4[] = [
  color('#9472ff', 32), color('#5197ff', 32), color('#3debf6', 32),
  color('#61f9ac', 32), color('#ffcd77', 32), color('#ff699c', 32), color('#c579ff', 32)
]
const ice = color('#74f8ff', 32)

/** The rainbow LED gradient across a board, t from 0 to 1. */
export const glow = (t: number): Vec4 => {
  const k = min(5.999, max(0, t * 6))
  const i = Math.floor(k)
  const a = elem(rgbStrip, i, ice)
  return blend4(a, elem(rgbStrip, i + 1, a), k - i)
}
const magenta = color('#ff4fd8', 32)
const cyan = color('#3debf6', 32)
/** The glow board's only two colours, magenta to cyan across it. */
const duo = (t: number): Vec4 => blend4(magenta, cyan, sat(t))
const solid = (c: Vec4) => (): Vec4 => c

export type Lamp = (t: number) => Vec4
/** Keycap rings (inset, height) from the switch plate `b` to the top `top`; `down` is the press, 0-1. */
type CapRings = (b: number, top: number, down: number, half: number) => readonly Vec2[]

export interface KeyboardStyle {
  /** Key widths in units per row, as the cat sees the board; every row has the same total. */
  rows: readonly (readonly number[])[]
  pitch: number
  arrows: boolean
  /** Two halves turned apart, split where every row has a key edge at its middle. */
  split?: { gap: number; turn: number }
  /** Case half size, corner radius and the (inset, height) rings of its profile. */
  case: { w: number; h: number; r: number; rings: readonly Vec2[] }
  cap: { r: number; top: number; sculpt: number; travel: number; dish: Vec2; rings: CapRings }
  base: Vec4
  rim: Vec4
  outline: Vec4
  strip: Lamp
  skirt: Lamp
  legend: Lamp
  stem: Vec4
  /** Cap walls; without it they glow in the skirt's lamp round a dark top. */
  side?: Vec4
  key: Vec4
  mod: Vec4
  accent: Vec4
  press: Vec4
  glyph: readonly [Vec4, Vec4]
  /** The mat's light from under the board (rainbow boards only). */
  underglow: boolean
}

export interface MouseStyle {
  kind: 'mouse' | 'trackball'
  /** Shell plan along its length: v, y, half width, height. */
  plan: readonly (readonly number[])[]
  size: Vec3
  /** Turn about the long axis; a vertical mouse stands on its side. */
  roll: number
  /** Where the palm rests, along and above the body. */
  palm: Vec2
  /** Share of the hand motion that moves the body: a trackball stays put and turns its ball. */
  travel: number
  shell: readonly [Vec4, Vec4]
  buttons: readonly [Vec4, Vec4]
  seams?: { at: number; left: Vec4; right: Vec4; edge: Vec4 }
  rails?: Vec4
  wheel?: { housing: Vec4; tread: Vec4; rim: Vec4; ribs?: Vec4 }
  nose?: Vec4
  cord?: Vec4
  /** A light band round the shell, halfway down its sides. */
  ring?: Vec4
}

export interface DeskStyle {
  board: KeyboardStyle
  mouse: MouseStyle
  /** `pad`: a felt mouse pad on the mat, for a mouse with no light of its own. */
  mat: { bed: Vec4; edge: Vec4; stitch: readonly [Vec4, Vec4]; pad?: Vec4 }
}

const row65: readonly (readonly number[])[] = [
  [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 1],
  [1.5, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1.5, 1],
  [1.75, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2.25, 1],
  [2.25, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1.75, 1, 1],
  [1.25, 1.25, 1.25, 5.25, 1, 1, 1, 1, 1, 1]
]
const row60: readonly (readonly number[])[] = [
  [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2],
  [1.5, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1.5],
  [1.75, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2.25],
  [2.25, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2.75],
  [1.25, 1.25, 1.25, 6.25, 1.25, 1.25, 1.25, 1.25]
]
// Each row has a key edge at 7.5 units; the bottom row keeps ten keys so the arrow cluster stays in place.
const rowSplit: readonly (readonly number[])[] = [
  [1, 1, 1, 1, 1, 1, 1.5, 1.5, 1, 1, 1, 1, 1, 1],
  [1.5, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1.5],
  [1.75, 1, 1, 1, 1, 1.75, 1, 1, 1, 1, 1, 2.5],
  [2.25, 1, 1, 1, 1, 1.25, 1, 1, 1, 1, 1.5, 1, 1],
  [1.25, 1.25, 1.25, 3.75, 2.5, 1, 1, 1, 1, 1]
]

const sculpted: CapRings = (b, top, down, half) =>
  [[0, b], [0, b + 4], [1, b + 6 - down * 2], [3, top - 3], [5, top], [half - 0.1, top - 0.3]]
// Typewriter keys: a thin stem, a metal ring round the rim and a shallow dish.
const round: CapRings = (b, top, down, half) =>
  [[0, b], [9, b + 2], [9, b + 6 - down * 2], [0, top - 4], [0.5, top], [half - 0.1, top - 1.2]]
const chiclet: CapRings = (b, top, down, half) =>
  [[0, b], [0, b + 1], [0.5, b + 2 - down], [1, top - 1.2], [2, top], [half - 0.1, top - 0.1]]

const gamingPlan: readonly (readonly number[])[] = [
  [0, -107, 1, 15], [0.065, -101, 41, 36], [0.22, -66, 68, 61],
  [0.4, -22, 70, 72], [0.62, 27, 63, 62], [0.88, 87, 69, 43],
  [0.954, 103, 61, 32], [0.988, 108, 46, 26], [1, 111, 1, 25]
]
const boxPlan: readonly (readonly number[])[] = [
  [0, -98, 1, 14], [0.05, -94, 50, 34], [0.25, -62, 62, 52],
  [0.6, 20, 60, 56], [0.92, 88, 58, 44], [0.98, 98, 44, 30], [1, 101, 1, 24]
]
// A round, low puck: the paw covers its top, so its light ring shows round the paw.
const puckPlan: readonly (readonly number[])[] = [
  [0, -78, 1, 12], [0.06, -73, 36, 22], [0.22, -52, 62, 30], [0.5, -4, 72, 34],
  [0.78, 44, 62, 30], [0.94, 66, 36, 22], [1, 71, 1, 12]
]
const caseRings = (h: number, top: number): readonly Vec2[] =>
  [[5, 2], [0, top * 0.375], [0, top * 0.54], [1, top * 0.79], [5, top], [h - 0.1, top]]

const alloy = color('#536278', 31)
const rubber = color('#0c101b')
const dark = color('#131928')
const board = color('#1b2434')
const matEdge = color('#0c1322')
const stitch = [color('#748097', 34), color('#748097', 35)] as const

const gaming: DeskStyle = {
  board: {
    rows: row65, pitch: 36, arrows: true,
    case: { w: 284, h: 105, r: 17, rings: [[5, 2], [0, 9], [0, 13], [1, 19], [5, 24], [104.9, 24]] },
    cap: { r: 4, top: 44, sculpt: 1.5, travel: 8, dish: [0.07, 0.009], rings: sculpted },
    base: rubber, rim: alloy, outline: alloy, strip: glow, skirt: glow, legend: glow, stem: rubber, side: dark,
    key: color('#333c50'), mod: board, accent: color('#205364'), press: ice, glyph: [ice, color('#d6e3f2', 32)],
    underglow: true
  },
  mouse: {
    kind: 'mouse', plan: gamingPlan, size: [1, 1, 1], roll: 0, palm: [-32, 74], travel: 1,
    shell: [rubber, board], buttons: [color('#374357', 36), color('#3e4d66', 36)],
    seams: { at: 0.20, left: glow(0.87), right: ice, edge: alloy }, rails: alloy,
    wheel: { housing: rubber, tread: dark, rim: ice, ribs: alloy }, nose: ice
  },
  mat: { bed: color('#20293b', 33), edge: matEdge, stitch }
}

const pale = (key: string, mod: string, accent: string): Pick<KeyboardStyle, 'key' | 'mod' | 'accent'> =>
  ({ key: color(key), mod: color(mod), accent: color(accent) })

export const deskStyles: Readonly<Record<Exclude<AvatarDesk, 'none'>, DeskStyle>> = {
  gaming,
  // A small 60 % board without arrow keys, cream and dusty blue caps, and a short white mouse.
  compact: {
    board: {
      rows: row60, pitch: 32, arrows: false,
      case: { w: 248, h: 89, r: 12, rings: caseRings(89, 20) },
      cap: { r: 4, top: 38, sculpt: 1.5, travel: 7, dish: [0.07, 0.009], rings: sculpted },
      base: color('#9ea6b3'), rim: color('#c3c9d2'), outline: color('#aab2be'), strip: solid(color('#b8bfca')),
      skirt: solid(color('#c9ced6')), legend: solid(color('#5b6372')), stem: color('#8d95a3'), side: color('#c7ccd4'),
      ...pale('#f1ede4', '#9fb4d4', '#f0a15a'), press: color('#ffd29a', 32), glyph: [color('#40291a'), color('#3d4554')],
      underglow: false
    },
    mouse: {
      kind: 'mouse', plan: gamingPlan, size: [0.78, 0.74, 0.8], roll: 0, palm: [-24, 60], travel: 1,
      shell: [color('#b9c1cc'), color('#eceff3')], buttons: [color('#e6e9ee', 36), color('#f2f4f7', 36)],
      seams: { at: 0.2, left: color('#9aa3b0'), right: color('#9aa3b0'), edge: color('#c4cad3') },
      wheel: { housing: color('#7d8796'), tread: color('#4a5260'), rim: color('#9aa3b0') }
    },
    mat: { bed: color('#34405a', 33), edge: color('#232c3d'), stitch: [color('#8b96aa', 34), color('#8b96aa', 35)] }
  },
  // A thin aluminium board with flat black chiclet keys under white backlight, and a flat touch mouse.
  slim: {
    board: {
      rows: row65, pitch: 36, arrows: true,
      case: { w: 282, h: 102, r: 10, rings: caseRings(102, 11) },
      cap: { r: 2.5, top: 19, sculpt: 0, travel: 4, dish: [0, 0], rings: chiclet },
      base: color('#8c939d', 31), rim: color('#b3bac4', 31), outline: color('#c8ced6', 31), strip: solid(color('#9aa1ab', 31)),
      skirt: solid(color('#20242a')), legend: solid(color('#e8ecf2', 32)), stem: color('#15181d'), side: color('#22262c'),
      ...pale('#2b2f36', '#2b2f36', '#46505f'), press: color('#9fc9ff', 32), glyph: [color('#cfe6ff', 32), color('#e8ecf2', 32)],
      underglow: false
    },
    mouse: {
      kind: 'mouse', plan: gamingPlan, size: [0.92, 0.96, 0.5], roll: 0, palm: [-30, 40], travel: 1,
      shell: [color('#9ea6b1', 31), color('#c9cfd8', 31)], buttons: [color('#bcc3cc', 36), color('#c3c9d2', 36)],
      seams: { at: 0.19, left: color('#5e6570'), right: color('#5e6570'), edge: color('#8d949e', 31) }
    },
    mat: { bed: color('#1d2330', 33), edge: color('#11151d'), stitch: [color('#59616e', 34), color('#59616e', 35)] }
  },
  // A tall cream case with round typewriter keys on metal rims, and a boxy two-button mouse on a cord.
  retro: {
    board: {
      rows: row65, pitch: 36, arrows: true,
      case: { w: 286, h: 107, r: 9, rings: caseRings(107, 30) },
      cap: { r: 16, top: 54, sculpt: 2.5, travel: 9, dish: [0.09, 0], rings: round },
      base: color('#8f7f63'), rim: color('#c7b994'), outline: color('#b9a987'), strip: solid(color('#a8977a')),
      skirt: solid(color('#2a221c')), legend: solid(color('#efe4c8')), stem: color('#2a221c'), side: color('#c9c6bd', 31),
      ...pale('#3b2f28', '#58442f', '#7d2f22'), press: color('#ff9a6a', 32), glyph: [color('#f6e7c1'), color('#efe4c8')],
      underglow: false
    },
    mouse: {
      kind: 'mouse', plan: boxPlan, size: [1, 1, 1], roll: 0, palm: [-30, 61], travel: 1,
      shell: [color('#c9bea3'), color('#ddd3bb')], buttons: [color('#d2c7ad', 36), color('#cdc1a6', 36)],
      seams: { at: 0.012, left: color('#7d6e55'), right: color('#7d6e55'), edge: color('#a8997c') },
      cord: color('#5b5046')
    },
    mat: { bed: color('#2f4a3a', 33), edge: color('#1d2e24'), stitch: [color('#b7a77f', 34), color('#b7a77f', 35)] }
  },
  // Two charcoal halves turned apart, orange accents, and a light vertical mouse leaning on its side on a felt pad.
  split: {
    board: {
      rows: rowSplit, pitch: 36, arrows: true, split: { gap: 22, turn: 0.14 },
      case: { w: 141, h: 104, r: 15, rings: caseRings(104, 22) },
      cap: { r: 4, top: 42, sculpt: 1.5, travel: 8, dish: [0.07, 0.009], rings: sculpted },
      base: color('#1d2026'), rim: color('#454a55'), outline: color('#5a606c'), strip: solid(color('#e07a2f')),
      skirt: solid(color('#1d2026')), legend: solid(color('#c9ced6')), stem: color('#16181c'), side: color('#262a31'),
      ...pale('#3a3f48', '#575d68', '#e07a2f'), press: color('#ffc08a', 32), glyph: [color('#fff2e0'), color('#d6dae0')],
      underglow: false
    },
    mouse: {
      kind: 'mouse', plan: gamingPlan, size: [1, 1, 1.1], roll: -0.6, palm: [-26, 139], travel: 1,
      shell: [color('#d0752f'), color('#c2baab')], buttons: [color('#b8b0a1', 36), color('#bdb5a6', 36)],
      seams: { at: 0.2, left: color('#3a3f48'), right: color('#3a3f48'), edge: color('#8a8478') },
      wheel: { housing: color('#3a3f48'), tread: color('#30343b'), rim: color('#e07a2f') }
    },
    mat: {
      bed: color('#1e2a33', 33), edge: color('#121a20'), stitch: [color('#e07a2f', 34), color('#e07a2f', 35)],
      pad: color('#42525e', 33)
    }
  },
  // A light office board with white caps and a red trackball in a dark cradle.
  trackball: {
    board: {
      rows: row65, pitch: 35, arrows: true,
      case: { w: 276, h: 102, r: 14, rings: caseRings(102, 20) },
      cap: { r: 3.5, top: 38, sculpt: 1.2, travel: 7, dish: [0.06, 0.008], rings: sculpted },
      base: color('#a9afb9'), rim: color('#c3c8d0'), outline: color('#d0d5dc'), strip: solid(color('#b0b6bf')),
      skirt: solid(color('#b9bec6')), legend: solid(color('#4a5260')), stem: color('#8f96a1'), side: color('#d4d8de'),
      ...pale('#f7f8fa', '#cfd5de', '#7da7d9'), press: color('#bfe0ff', 32), glyph: [color('#ffffff'), color('#4a5260')],
      underglow: false
    },
    mouse: {
      kind: 'trackball', plan: gamingPlan, size: [1, 1, 1], roll: 0, palm: [-14, 84], travel: 0.2,
      shell: [color('#3c424c'), color('#c8342f')], buttons: [color('#525a66', 36), color('#59616d', 36)],
      wheel: { housing: color('#2c3139'), tread: color('#7d1d1a'), rim: color('#e9edf2') }
    },
    mat: { bed: color('#465063', 33), edge: color('#2c3442'), stitch: [color('#9aa4b5', 34), color('#9aa4b5', 35)] }
  },
  // A low, square-cornered smoke board with dark unlit caps whose walls glow from magenta to cyan, and a flat
  // puck mouse ringed in cyan: two colours, no rainbow, so it never reads as the gaming board in another tint.
  neon: {
    board: {
      rows: row65, pitch: 36, arrows: true,
      case: { w: 284, h: 108, r: 7, rings: caseRings(108, 13) },
      cap: { r: 2.5, top: 31, sculpt: 0.8, travel: 6, dish: [0.05, 0.006], rings: sculpted },
      base: color('#0d0a14'), rim: color('#1b1526'), outline: magenta, strip: duo, skirt: duo,
      legend: solid(color('#463c5c')), stem: color('#09070e'), ...pale('#16121e', '#1c1727', '#2b1631'),
      press: magenta, glyph: [color('#ff8cf0', 32), color('#a6f3fa', 32)], underglow: true
    },
    mouse: {
      kind: 'mouse', plan: puckPlan, size: [1, 1, 1], roll: 0, palm: [-14, 40], travel: 1,
      shell: [color('#0d0a14'), color('#1b1526')], buttons: [color('#231c31', 36), color('#272036', 36)], ring: cyan
    },
    mat: { bed: color('#120d1c', 33), edge: magenta, stitch: [color('#3aa9b8', 34), color('#3aa9b8', 35)] }
  }
}

/** The style a pose draws: none for 'none', the gaming desk for a value this version does not know. */
export function deskStyle(desk: AvatarDesk | undefined): DeskStyle | undefined {
  if (desk === 'none') return undefined
  return (desk && Object.hasOwn(deskStyles, desk) ? deskStyles[desk] : undefined) ?? gaming
}
