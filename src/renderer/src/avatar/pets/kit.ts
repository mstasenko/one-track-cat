import { abs, add, cos, mix, PI, scale, sin, sub, tau, type Mesh } from '../mesh'
import { materials } from '../finishes'
import { floatingFrame } from '../fit'
import { dye } from '../tailoring'
import type { ItemContext, Transform3, Vec2, Vec3, Vec4 } from '../types'

// Shared pet helpers (moved from critters.ts so each pet can live in its own file under pets/).
// Small companions at the floating anchor (see sidekicks.ts). theta turns once per 10 s, so motions that are
// whole multiples of it close on the avatar clock; local x points away from the cat, y down.

/** The companion frame with a bob of `bob` units twice per loop, scaled by `size`. */
export function hover(c: ItemContext, size: number, bob = 5, turn: Transform3 = (p) => p): { at: Transform3; theta: number } {
  const { xf, theta } = floatingFrame(c.q, c.body)
  return { theta, at: (p) => xf(add([0, bob * sin(2 * theta), 0], turn(scale(p, size)))) }
}

/** Output units per local unit of the companion frame, attached or roaming: tube radii are in output units. */
export const unitOf = (at: Transform3): number => Math.hypot(...sub(at([1, 0, 0]), at([0, 0, 0])))

/** A surface of revolution about local y on a fixed `sides` x `rows` grid, since a companion is a quarter of the head
 * wide and a grid reduced to export detail shows facets on rubber, film or plastic; `ring(v)` gives [radius, y]. */
export function revolve(
  m: Mesh, ring: (v: number) => readonly [number, number], emit: (p: Vec3, u: number, v: number) => void, sides: number, rows: number
): void {
  m.grid(sides, rows, (u, v) => {
    const [r, y] = ring(v)
    emit([r * cos(tau * u), y, r * sin(tau * u)], u, v)
  }, false, [sides, rows])
}

export const glowOf = (hex: string, k: number): Vec4 => {
  const [r, g, b] = dye(hex)
  return [mix(r * 0.45, r, k), mix(g * 0.45, g, k), mix(b * 0.45, b, k), materials.glow]
}

/** A wing outline of `len` and `width`, tip at +x. */
export function wing(len: number, width: number): Vec2[] {
  const pts: Vec2[] = []
  for (let i = 0; i <= 8; i += 1) pts.push([len * i / 8, -width * sin(PI * i / 8) * (1 - 0.3 * i / 8)])
  for (let i = 8; i >= 0; i -= 1) pts.push([len * i / 8, width * 0.25 * sin(PI * i / 8)])
  return pts
}

/** Feather colours: a dark core down the shaft that fades into the paler tip (edge) and margins (side, else edge). */
export type Inks = readonly [core: Vec4, edge: Vec4, side?: Vec4]

/** A feather on `place(w, v)`, w -1..1 across its vane (tapered here) and v 0..1 from root to tip. */
export function feather(m: Mesh, place: (w: number, v: number) => Vec3, [core, edge, side = edge]: Inks, rows = 2): void {
  m.grid(2, rows, (u, v, i) => {
    const w = (2 * u - 1) * sin(PI * mix(0.2, 0.92, v)) ** 0.5
    // The shaft runs a little past the margins, which rounds the tip. uv x stays clear of the feather finish's quill
    // line, v below its gilt tip (shaders.ts, id 37: gilt starts where v + .06 |x| passes .88, so v ends at .68).
    m.point(place(w, v * (0.8 + 0.2 * v * (1 - abs(w)))), [2 + w, 0.68 * v], v === 1 ? edge : i === 1 ? core : side)
  })
}

export type Quill = [x: number, y: number, length: number, angle: number, half: number, lift: number]

/** `n` feathers of a flat tract on plane(x, y, lift): quill(k), k 0..1, gives each root, length, angle from +x towards
 * -y, half width and lift. Each lies a little above the one before, so overlaps never fight for depth. */
export function tract(m: Mesh, plane: (x: number, y: number, h: number) => Vec3, n: number, quill: (k: number) => Quill, inks: Inks, rows = 2): void {
  for (let i = 0; i < n; i += 1) {
    const [x, y, len, angle, half, lift] = quill(i / (n - 1))
    // A little uneven, as worn plumage is.
    const a = angle + 0.04 * sin(7.7 * i + n)
    const [dx, dy] = [cos(a), -sin(a)]
    const h = lift + 0.03 * i
    feather(m, (w, v) => plane(x + len * v * dx - half * w * dy, y + len * v * dy + half * w * dx, h + 0.1 * (1 - abs(w))), inks, rows)
  }
}

/** Mesh.oval with its colour from `ink` of the unit direction (x to the tail, y down, z to the near side), its seam on
 * the far side and uv as in feather(); fixed counts keep the pattern at every detail. */
export function plumage(m: Mesh, at: Transform3, o: Vec3, r: Vec3, ink: (d: Vec3) => Vec4, nx: number, ny: number): void {
  m.grid(nx, ny, (u, v) => {
    const a = tau * u + PI
    const t = PI * (v - 0.5)
    const d: Vec3 = [sin(a) * cos(t), sin(t), cos(a) * cos(t)]
    m.point(at(add(o, [r[0] * d[0], r[1] * d[1], r[2] * d[2]])), [2 + u, 0.68 * v], ink(d))
  }, false, [nx, ny])
}

/** A closed lathe: `row(v)` gives [radius, y] from top (v 0) to bottom (v 1). */
export function lathe(m: Mesh, xf: Transform3, row: (v: number) => Vec2, mat: Vec4): void {
  m.grid(20, 4, (u, v) => {
    const [r, y] = row(v)
    m.point(xf([r * cos(tau * u), y, r * sin(tau * u)]), [u * 16, v * 4], mat)
  })
  m.grid(20, 1, (u, v) => {
    const [r, y] = row(1)
    m.point(xf([r * v * cos(tau * u), y, r * v * sin(tau * u)]), [u * 16, v], mat)
  })
}
