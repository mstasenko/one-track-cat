import { abs, add, max, min, mix, norm, sat, scale, smooth, sqrt, sub, type Mesh } from './mesh'
import type { Transform3, Vec2, Vec3 } from './types'

// Head coordinates increase downward and toward the camera. The solid jaw
// swings about the transverse axis below the rear cheek, behind the muzzle.
export function mandible(open: number, width: number, padSpan = width): (x: number, y: number, z: number, l: number, lower: boolean) => Vec2 {
  const pivotY = 419
  const pivotZ = -39
  const angle = (Math.PI / 12) * open
  const c = Math.cos(angle) - 1
  const s = Math.sin(angle)
  const rim = 0.38
  return (x, y, z, l, lower): Vec2 => {
    // Recover the exact corner after the skin grid's asin/sin round trip.
    const t = x >= width - 1e-9 ? 1 : x / width
    const dy = y - pivotY
    const dz = z - pivotZ
    const support = smooth(-4, 103, z) * smooth(150, 60, x)
    // The two lips share a corner. The wider chin below moves with the jaw.
    const arc = (1 - t * t) ** (lower ? 0.8 : 0.52)
    const pad = 0.31 * (1 - (1 - sat(x / padSpan) ** 2) ** 0.71)
    const weight = support * (lower
      ? mix(1, rim + (1 - rim) * arc, smooth(38, 0, l))
      : mix(pad, rim * (1 - arc), smooth(-20, 0, l)) * smooth(-62, 0, l))
    const cup = lower ? (1 - (1 - open) ** 4) * arc * smooth(29, 0, l) * 5.4 * Math.exp(-(x * x) / 155) : 0
    return [y + weight * (dy * c + dz * s) + cup, z + weight * (dz * c - dy * s)]
  }
}

// Long coat-coloured fur along the jaw's outline lies over the neck and cheeks that the jaw slides across, so that
// edge reads as fur over fur: from the chin's lower half through its rim into the top of the throat (rest atlas
// |U - 512| < 80, V 500..580, longest at the rim, as long as the throat's coat at the bottom), and from the jaw's
// sides back to the jowls (|U| 45..115, V 492..576), blending into each other and into the coat around them with no
// step in length or lie. It is combed toward the body like a throat ruff, down and about 33 degrees back toward the
// chest, the jowls a little out; where it fades it turns into the throat's own lie (5..10 degrees back). The zone is
// where the open mouth's chin and jaw line occlude the neck (front, 45 and 90 degrees). Down-facing normals there, and
// under the whole chin (half with the mouth shut), are turned to the throat's, so the fringe and what it covers are
// lit as the throat, not as a dark beard and crease.
// The fringe parts a little at the chin as the mouth opens. Runs on one side's lower face grid just emitted
// (vertices from..m.n, side s); the zone is in rest atlas coordinates, so the fringe moves with the jaw and is there
// with the mouth shut too.
export function jawFringe(m: Mesh, from: number, s: number, spin: Transform3, open: number, coatScale: number): void {
  const a = m.vertices
  const down = spin([0, 1, 0])
  // Turned left or right (full from 45 degrees), the lifted normals face the viewer instead of the head's front: lit
  // about the same, but the shells, which grow along the normal, no longer stand forward off the chin like a beard, so
  // the comb decides which way the fringe lies. Nods leave it alone.
  const turned = sat(abs(spin([0, 0, 1])[0]) / 0.7)
  for (let o = from * 16; o < m.n * 16; o += 16) {
    const u = abs((a[o + 6] ?? 512) - 512)
    const v = a[o + 7] ?? 0
    const rim = smooth(500, 536, v) * smooth(580, 556, v) * smooth(85, 65, u)
    const jowl = smooth(45, 62, u) * smooth(118, 100, u) * smooth(486, 498, v) * smooth(576, 550, v)
    const f = max(rim, jowl)
    const under = (0.5 + 0.5 * open) * smooth(130, 60, u) * smooth(470, 500, v)
    if (f <= 0 && under <= 0) continue
    const side = jowl / (rim + jowl || 1)
    const part = 0.35 * open * smooth(0, 25, u) * smooth(60, 30, u)
    const back = mix(0.65, 0.1, smooth(544, 584, v))
    const comb = norm(spin([s * mix(0.2 * smooth(0, 60, u) + part, 0.3, side), 1, -back]))
    const k = min(1, u / 150)
    const front = spin([s * k, 0.25, sqrt(1 - k * k)])
    const throat = norm(add(front, scale(sub([0, 0.25, 1], front), turned)))
    const len = Math.hypot(a[o + 12] ?? 0, a[o + 13] ?? 0, a[o + 14] ?? 0)
    const reach = mix(len, max(len, coatScale * (mix(18, 15, side) - 0.25 * max(0, v - 548))), f)
    const facing = (a[o + 3] ?? 0) * down[0] + (a[o + 4] ?? 0) * down[1] + (a[o + 5] ?? 0) * down[2]
    const lean = max(0.8 * f, under) * sat((facing - 0.1) / 0.5)
    const flow: Vec3 = [0, 0, 0]
    const normal: Vec3 = [0, 0, 0]
    for (let c = 0; c < 3; c += 1) {
      flow[c] = mix(len ? (a[o + 12 + c] ?? 0) / len : comb[c] ?? 0, comb[c] ?? 0, 0.8 * f)
      normal[c] = mix(a[o + 3 + c] ?? 0, throat[c] ?? 0, lean)
    }
    const dir = norm(flow)
    const n = norm(normal)
    for (let c = 0; c < 3; c += 1) {
      a[o + 12 + c] = (dir[c] ?? 0) * reach
      a[o + 3 + c] = n[c] ?? 0
    }
  }
}
