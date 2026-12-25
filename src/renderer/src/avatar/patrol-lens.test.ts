import { describe, expect, it } from 'vitest'
import { defaultAvatarSettings } from '@shared/avatar-types'
import { patrolFrame, patrolSeat } from './companions'
import { applyDroneEvent, evaluateScreenRoam, scheduleHeadFlybys, scheduleScreenRoam } from './drone-event'
import { Mesh, add, norm, scale, sub } from './mesh'
import { outfit } from './outfit'
import { neutralPose } from './profiles'
import type { AvatarPose, Vec3 } from './types'
import { sculptSuite } from '../../../../tests/sculpt-suite'

// The hull's bounding shapes in the drone's own frame, undoing the transforms patrolDrone draws them with: the hood,
// the body and the two cheeks. Each is below 1 inside.
const hood = ([px, py, pz]: Vec3): number => {
  const z = pz + 7
  const x = px / (1 + 0.004 * z)
  const y = py + 16 - 0.002 * z * z - 0.0018 * x * x
  return (x / 54) ** 2 + (y / 27) ** 2 + (z / 56) ** 2
}
const hull = ([x, y, z]: Vec3): number => (x / 49) ** 2 + ((y - 1) / 37) ** 2 + ((z + 3) / 50) ** 2
const cheek = ([px, py, pz]: Vec3): number => {
  const z = pz + 2
  const y = py - 1 + 0.12 * z
  const x = (Math.abs(px) - 40 + 0.09 * z + 0.009 * y * y) / (1 - 0.008 * z)
  return (x / 18) ** 2 + (y / 28) ** 2 + (z / 37) ** 2
}
const shell = (p: Vec3): number => Math.min(hood(p), hull(p), cheek(p))

const pet = 'neon-patrol-drone'
const body = (p: Vec3): Vec3 => [512 + p[0], p[1], p[2]]
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

// The bezel's dark lips in its own frame (patrolOptic): the joint lip, radius 24 at 15.5 along the axis, and the bore
// lip, 22 at 16. Their tubes' radii are 3.6 and 3.5 avatar units: in the drone's own units, over 1.6 on the cat and
// over 4.7 on the larger roaming sprite.
const lips = [[24, 15.5, 3.6], [22, 16, 3.5]] as const
const circle = (radius: number, z: number): Vec3[] =>
  Array.from({ length: 48 }, (_, i) => [radius * Math.cos((Math.PI * i) / 24), radius * Math.sin((Math.PI * i) / 24), z])
const centrelines = lips.flatMap(([r, z]) => circle(r, z)).map(patrolSeat)
// Their outer edges on the cat, where the tubes are widest. While the lips turned with the lens, the hood hid up to
// 40 % of them.
const edges = lips.flatMap(([r, z, w]) => circle(r + w / 1.6, z)).map(patrolSeat)

// The socket (the graphite oval [29, 28, 24]): its back half, behind the joint lip's old place 12 along the axis.
const socket: Vec3[] = []
for (let i = 0; i < 36; i += 1) {
  for (let j = 0; j <= 12; j += 1) {
    const [a, t] = [(Math.PI * i) / 18, Math.PI * (j / 12 - 0.5)]
    if (24 * Math.sin(t) < 12) socket.push(patrolSeat([29 * Math.cos(t) * Math.cos(a), 28 * Math.cos(t) * Math.sin(a), 24 * Math.sin(t)]))
  }
}

/** The drone's own frame for a pose: its origin and axes in avatar space (scaled alike). */
function frameOf(q: AvatarPose): { o: Vec3; axes: Vec3[] } {
  const { xf } = patrolFrame(q, body)
  const o = xf([0, 0, 0])
  return { o, axes: ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] satisfies Vec3[]).map((e) => sub(xf(e), o)) }
}

/** How many lip edge points the hull hides from the orthographic camera (which looks along -z) in a pose. */
function hiddenLipPoints(q: AvatarPose): number {
  const { axes } = frameOf(q)
  const toCamera = norm(axes.map((e) => e[2]) as unknown as Vec3)
  let hidden = 0
  for (const p of edges) {
    for (let s = 1; s < 120; s += 1) {
      if (shell(add(p, scale(toCamera, s))) < 1) {
        hidden += 1
        break
      }
    }
  }
  return hidden
}

/** How far a point in the drone's frame lies from the surface of a bezel lip (radius, place along the axis, thickness). */
const seatAxis = sub(patrolSeat([0, 0, 1]), patrolSeat([0, 0, 0]))
function lipGap(p: Vec3, [radius, z, thickness]: readonly [number, number, number]): number {
  const d = sub(p, patrolSeat([0, 0, 0]))
  const along = dot(d, seatAxis)
  return Math.hypot(Math.hypot(...sub(d, scale(seatAxis, along))) - radius, along - z) - thickness
}

/**
 * For one pose: the least bounding value of the lens's LED face (material 22 within 32 of the gimbal) over the hull's
 * shapes, how far it stays from the bezel's lips, and the fewest vertices drawn on either lip's surface.
 */
function lens(m: Mesh, q: AvatarPose): { face: number; gap: number; seated: number } {
  // A head turned by q.yaw degrees, so the ray follows a moving forehead.
  const a = (q.yaw * Math.PI) / 180
  const head = (p: Vec3): Vec3 => [512 + 40 * Math.sin(a) + p[0] * Math.cos(a) + p[2] * Math.sin(a), p[1], 53 + p[2] * Math.cos(a) - p[0] * Math.sin(a)]
  m.clear().detail = 0.42
  outfit(m, q, head, body, (x, y, dz = 0) => head([x, y, 160 + dz]), false)
  const { o, axes } = frameOf(q)
  const s2 = dot(axes[0] ?? o, axes[0] ?? o)
  const thick = lips.map(([r, z, w]) => [r, z, w / Math.sqrt(s2)] as const)
  let face = Infinity
  let gap = Infinity
  const on = lips.map(() => 0)
  for (let k = 0; k < m.n; k += 1) {
    const d = sub([m.vertices[16 * k] ?? 0, m.vertices[16 * k + 1] ?? 0, m.vertices[16 * k + 2] ?? 0], o)
    const p = axes.map((e) => dot(d, e) / s2) as unknown as Vec3
    if (Math.hypot(p[0], p[1] - 4, p[2] - 29) > 32) continue
    thick.forEach((lip, i) => { if (Math.abs(lipGap(p, lip)) < 0.01) on[i] = (on[i] ?? 0) + 1 })
    if (Math.round(m.vertices[16 * k + 11] ?? 0) !== 22) continue
    face = Math.min(face, shell(p))
    for (const lip of thick) gap = Math.min(gap, lipGap(p, lip))
  }
  return { face, gap, seated: Math.min(...on) }
}

/** Poses that turn the drone towards the camera differently: the loop with head turns and nods, catches, roams, flybys. */
function poses(): AvatarPose[] {
  const all: AvatarPose[] = []
  for (let t = 0; t < 10; t += 0.25) {
    for (const yaw of [-30, 0, 30]) for (const pitch of [-8, 0, 8]) all.push({ ...neutralPose, pet, time: t, yaw, pitch })
    for (const yaw of [-30, 0, 30]) all.push({ ...neutralPose, pet, time: t, yaw, droneCatch: 1 })
    all.push({ ...neutralPose, pet, time: t, soloDrone: true })
  }
  // Seeds 2 and 19 bank the drone furthest on their flybys and roams: the ray reaches 70 degrees off its nose.
  for (const seed of [2, 19]) {
    const settings = { ...defaultAvatarSettings, pet, droneSeed: seed } as const
    for (const f of scheduleHeadFlybys(600, seed, pet)) {
      for (const yaw of [-30, 30]) {
        for (let t = f.start; t < f.start + f.duration; t += 0.25) {
          all.push({ ...neutralPose, ...applyDroneEvent({ ...neutralPose, pet, time: t, yaw }, settings, t, 600) })
        }
      }
    }
    const roam = scheduleScreenRoam(600, seed, pet)
    if (!roam) throw new Error(`seed ${seed} has no roam`)
    for (let t = roam.start; t < roam.start + roam.duration; t += 0.25) {
      const bank = evaluateScreenRoam(t, 600, seed, pet)?.bank
      all.push({ ...neutralPose, pet, time: t, soloDrone: true, ...(bank ? { droneBank: bank } : {}) })
    }
  }
  return all
}

describe('Patrol Drone lens', sculptSuite, () => {
  const all = poses()

  it('seats its bezel on the hull: lips outside it, the socket inside it', () => {
    expect(Math.min(...centrelines.map(shell))).toBeGreaterThan(1)
    // Rendered on the GPU: a socket rising 1.08 out of the hood and the cheeks above the lens reads clean; 1.14 shows
    // a dark shoulder at the hood's edge, and 1.22 a dark dome through it.
    let rise = 0
    for (const p of socket) if (p[1] < -6) rise = Math.max(rise, Math.min(hood(p), cheek(p)))
    expect(rise).toBeLessThan(1.08)
  })

  it('shows its lips whole to the camera over the loop, head turns and nods, catches, roams and flybys', () => {
    expect(all.length).toBeGreaterThan(900)
    expect(all.filter((q) => hiddenLipPoints(q) > 0)).toEqual([])
  })

  it('draws the bezel fixed and leans its LED face clear of the hull and the bezel', () => {
    const m = new Mesh()
    const leds = all.map((q) => lens(m, q))
    // At detail 0.42 each lip is 21 segments by 6 sides: all 154 of its vertices lie on the bezel, whichever way the
    // lens leans.
    expect(Math.min(...leds.map((l) => l.seated))).toBeGreaterThanOrEqual(154)
    expect(Math.min(...leds.map((l) => l.face))).toBeGreaterThan(1)
    // The LED rim's widest pulse keeps 0.71 from the bore lip (0.51 at the full 12 degrees); the lip's 21 chords sag up
    // to 0.25 toward it.
    expect(Math.min(...leds.map((l) => l.gap))).toBeGreaterThan(0.25)
  })
})
