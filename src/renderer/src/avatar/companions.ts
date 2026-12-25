import { add, cos, max, min, mix, norm, rad, samplePath3, scale, sub, rgb, rotate, sin, smooth, sqrt, tau, type Mesh } from './mesh'
import { floatingFrame } from './fit'
import { drawUnitLabel } from './insignia'
import { cushion, dye, effectiveSegs, ruledRibbon } from './tailoring'
import type { AvatarPose, BodyTransform, ItemContext, ItemDrawers, Transform3, Vec3, Vec4 } from './types'
import { wingedOrb } from './pets/winged-orb'

/**
 * A search drone's lamp: colour and power on patrol and facing the cat, its alarm power on a catch (plus `pulse` at the
 * height of each red pulse), and the cosines of the angle between its ray and the cat's forehead where it starts to warm
 * (cold) and is fully warm (warm).
 */
interface Lamp {
  rest: Vec3; restPower: number; found: Vec3; foundPower: number; alarmPower: number; pulse: number; cold: number; warm: number
}

/** Where a search drone's light points this frame (a unit ray in avatar space), how warm and how red it is (0..1), its lamp. */
interface Search { ray: Vec3; warm: number; red: number; color: Vec3; power: number }

const unit = (v: Vec3): Vec3 | undefined => {
  const n = Math.hypot(v[0], v[1], v[2])
  return n > 1e-5 ? scale(v, 1 / n) : undefined
}
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const mixRgb = (a: Vec3, b: Vec3, t: number): Vec3 => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)]
// A roaming sprite has no cat in its frame: it sweeps about a fixed bearing down, left and out of the picture.
const soloBearing = norm([-1, 1, 1])
// The alarm red is deep between pulses so that each pulse reads as a flash on the lens, the rings and the fur.
const alarm = rgb('#b01e2c')
const alarmPeak = rgb('#ff5148')

/**
 * The searchlight of both search drones. From `origin` the ray sweeps `a` radians either side of a fixed point at the
 * cat's brow (54 above the face centre of drone-event.ts, at the forehead's depth) in the picture plane, and warms by
 * a smooth ramp on its cosine to the moving forehead, never by clock phase: a turned head enters or misses the scan at
 * the same clock time. Degenerate inputs give the cool lamp and a ray straight out of the picture (no beam).
 *
 * On a catch (q.droneCatch, seconds in) the ray eases onto the forehead over 0.42 s and holds it, the light deepens to
 * red, pulses twice half a second apart (2 a second, under the 3 a second limit for flashing light) and holds red, eases
 * back to amber while still locked, then rejoins the sweep where it has got to; every ramp is 0 at both ends.
 */
function searchlight(c: ItemContext, origin: Vec3, a: number, lamp: Lamp): Search {
  const idle: Search = { ray: [0, 0, 1], warm: 0, red: 0, color: lamp.rest, power: lamp.restPower }
  const forehead = c.q.soloDrone ? undefined : c.surface(0, 338)
  const centre = forehead ? unit(sub([512, 338, forehead[2]], origin)) : soloBearing
  const side = centre && unit([-centre[1], centre[0], 0])
  const toCat = forehead && unit(sub(forehead, origin))
  if (!centre || !side || (forehead && !toCat)) return idle
  const sweep = add(scale(centre, cos(a)), scale(side, sin(a)))
  const t = toCat ? c.q.droneCatch ?? 0 : 0
  const lock = smooth(0, 0.42, t) * (1 - smooth(2.16, 2.86, t))
  const red = smooth(0.42, 0.67, t) * (1 - smooth(1.92, 2.16, t))
  const pulse = t >= 0.67 && t < 1.67 ? sin(tau * (t - 0.67)) ** 2 : 0
  // Outside a catch every term below reduces exactly to the ordinary sweep, so those frames keep their bytes.
  const ray = toCat && lock > 0 ? unit(add(scale(sweep, 1 - lock), scale(toCat, lock))) ?? sweep : sweep
  const warm = toCat ? smooth(lamp.cold, lamp.warm, dot(ray, toCat)) : 0
  return {
    ray, warm, red,
    color: mixRgb(mixRgb(lamp.rest, lamp.found, warm), mixRgb(alarm, alarmPeak, pulse), red),
    power: mix(mix(lamp.restPower, lamp.foundPower, warm), lamp.alarmPower + lamp.pulse * pulse, red)
  }
}

const helperRear = dye('#46525c', 27)
const helperHull = dye('#cfd4ce', 23)
const helperLip = dye('#878f93', 7)
const helperPlate = dye('#18232d', 23)
const helperWell = dye('#263846', 1)
const helperTrim = dye('#499abc', 7)
const helperBore = dye('#0b1826', 23)
const helperCore = dye('#09142d', 23)
const helperGlint = dye('#d8faff', 22)
const helperMouth = dye('#0b1419', 1)
const helperChalk = dye('#e5e7d9', 19)
const helperRotor = dye('#33414b', 27)
const helperRed = dye('#d65542', 23)
// The Helper's lamp is smaller and gentler: an aqua glow on patrol, gold facing the cat (11 degrees cold, 3 warm).
const helperLamp: Lamp = {
  rest: rgb('#58dceb'), restPower: 0.26, found: rgb('#ffd078'), foundPower: 1.7, alarmPower: 1.45, pulse: 0.65,
  cold: cos(11 * rad), warm: cos(3 * rad)
}

const spectrum: readonly Vec3[] = [
  rgb('#36dfec'), rgb('#78adff'), rgb('#b76ff5'), rgb('#fc7975'), rgb('#ffbe60')
]

const helperStations: readonly (readonly [number, number, number])[] = [
  [-34, 2, 2], [-29, 26, 21], [-17, 40, 31], [-3, 46, 34], [12, 44, 31], [23, 38, 25], [26, 35, 22]
]

function sampleSpectrum(u: number): Vec4 {
  const f = (u * spectrum.length) % spectrum.length
  const i0 = Math.floor(f)
  const i1 = (i0 + 1) % spectrum.length
  const t = f - i0
  const c0 = spectrum[i0] ?? [0.2, 0.85, 0.9]
  const c1 = spectrum[i1] ?? c0
  return [mix(c0[0], c1[0], t), mix(c0[1], c1[1], t), mix(c0[2], c1[2], t), 22]
}

function emitHullSpan(m: Mesh, xf: Transform3, startIdx: number, endIdx: number, mat: Vec4, az: number): void {
  const steps = (endIdx - startIdx) * 2
  const span = helperStations.slice(startIdx, endIdx + 1)
  m.grid(az, steps, (u, v) => {
    const [z, w, h] = samplePath3(span, v, [0, 1, 1])
    const a = u * tau
    m.point(xf([w * cos(a), h * sin(a), z]), [u, v], mat)
  })
}

function helperOptic(m: Mesh, xf: Transform3, s: number, az: number, glow: (u: number) => Vec4, inner: number): void {
  const cx = 20 * s
  const cy = 2
  const rings: readonly (readonly [number, number, Vec4])[] = [
    [17, 24, helperWell], [16, 30, helperTrim], [13.5, 30, helperTrim], [12.5, 26, helperBore]
  ]
  for (let i = 0; i < rings.length - 1; i += 1) {
    const r0 = rings[i] ?? [17, 24, helperWell]
    const r1 = rings[i + 1] ?? r0
    m.grid(Math.min(az, 28), 2, (u, v) => {
      const a = u * tau
      const r = mix(r0[0], r1[0], v)
      const z = mix(r0[1], r1[1], v)
      m.point(xf([cx + r * cos(a), cy + r * sin(a), z]), [u, v], i === 1 ? helperTrim : i === 0 ? helperWell : helperBore)
    })
  }
  m.grid(Math.min(az, 40), 5, (u, v) => {
    const a = u * tau
    const r = max(0.001, v)
    m.point(xf([cx + 12.5 * r * cos(a), cy + 12.5 * r * sin(a), 26 + 2.6 * (1 - r * r)]), [u, v], helperCore)
  }, true)
  m.grid(Math.min(az, 36), 2, (u, v) => {
    const a = u * tau
    const r = mix(inner, 0.89, v)
    m.point(xf([cx + 12.5 * r * cos(a), cy + 12.5 * r * sin(a), 26.35 + 2.6 * (1 - r * r)]), [u, v], glow(u))
  }, true)
  m.oval([cx - 4, -3, 29], [2.7, 2.2, 0.65], helperGlint, xf, 5)
}

function helperRearTab(m: Mesh, xf: Transform3, s: number): void {
  const emitPart = (t0: number, t1: number, mat: Vec4): void => {
    ruledRibbon(m, 3, 2, (u, v) => {
      const t = mix(t0, t1, v)
      const x = s * mix(36, 55, t)
      const yc = mix(-5, -18, t)
      const z = mix(-13, -26, t)
      const w = mix(13, 7, t) * 0.5
      return xf([x, yc + (u * 2 - 1) * w, z + 2])
    }, (u, v) => [u, v], mat, s < 0)
    ruledRibbon(m, 3, 2, (u, v) => {
      const t = mix(t0, t1, v)
      const x = s * mix(36, 55, t)
      const yc = mix(-5, -18, t)
      const z = mix(-13, -26, t)
      const w = mix(13, 7, t) * 0.5
      return xf([x, yc + (u * 2 - 1) * w, z - 2])
    }, (u, v) => [u, v], mat, s > 0)
  }
  emitPart(0, 0.72, helperHull)
  emitPart(0.72, 1, helperRed)
}

/**
 * Compact ovoid helper drone with TWO rainbow optics, forehead ID, and red-tipped tabs. Its searchlight has no beam:
 * each rainbow ring brightens a broad sector toward the ray, and both turn solid gold as it faces the cat.
 */
export function helperDrone(c: ItemContext): void {
  const { m } = c
  const { xf, theta } = floatingFrame(c.q, c.body)
  const az = effectiveSegs(m, 48, 16)
  const { ray, warm, red, color, power } = searchlight(c, xf([0, 2, 27]), 0.6 * cos(theta + 0.65), helperLamp)
  c.light(xf, [0, 0, 0], 46, color, power)
  // The ray's bearing on the face plate, in the rings' own axes (a ring point at angle a lies along cos a, sin a).
  const o = xf([0, 0, 0])
  const bx = dot(ray, sub(xf([1, 0, 0]), o))
  const by = dot(ray, sub(xf([0, 1, 0]), o))
  const flat = Math.hypot(bx, by)
  const glow = (u: number): Vec4 => {
    const k = flat > 1e-5 ? smooth(0.35, 0.95, (cos(tau * u) * bx + sin(tau * u) * by) / flat) : 0
    const [r, g, b] = sampleSpectrum(u)
    return [...mixRgb([r, g, b], color, warm + (1 - warm) * 0.65 * k), 22]
  }
  // Separate spans duplicate boundary vertices at material transitions.
  emitHullSpan(m, xf, 0, 2, helperRear, az)
  m.tube((u) => xf([41.5 * cos(u * tau), 32 * sin(u * tau), -12]), 1.6, helperMouth, Math.min(az, 32), 4)
  emitHullSpan(m, xf, 2, 5, helperHull, az)
  emitHullSpan(m, xf, 5, 6, helperLip, az)
  // Shallow recessed face plate + return band linking front lip.
  m.grid(Math.min(az, 36), 2, (u, v) => {
    const a = u * tau
    const r = max(0.001, v)
    m.point(xf([36 * r * cos(a), 23 * r * sin(a), 23]), [u, v], helperPlate)
  }, true)
  m.grid(Math.min(az, 36), 2, (u, v) => {
    const a = u * tau
    m.point(xf([mix(35, 36, v) * cos(a), mix(22, 23, v) * sin(a), mix(26, 23, v)]), [u, v], helperLip)
  })
  for (const s of [-1, 1]) {
    helperOptic(m, xf, s, az, glow, 0.52 - 0.06 * warm - 0.08 * red)
    helperRearTab(m, xf, s)
    m.tube((t) => xf([s * mix(17, 27, t), mix(-28, -55, t), mix(-5, -13, t)]), (t) => mix(2, 1.2, t), helperLip, 6, 4)
    m.oval([s * 27, -55, -13], [3, 3, 3], helperRed, xf, 4)
  }
  m.tube((t) => xf([mix(0, 3, t), mix(-30, -61, t), mix(-11, -15, t)]), 1.2, helperLip, 5, 4)
  m.oval([3, -61, -15], [2.2, 2.2, 2.2], helperChalk, xf, 4)
  cushion(m, xf, [0, 19, 24.6], [5, 1.5, 0.8], helperMouth, 0.45, 4)
  cushion(m, xf, [0, -23, 25], [13, 5, 1.8], helperPlate, 0.42, 4)
  drawUnitLabel(m, ([x, y, z]) => xf([x, y - 23, z + 27.35]), 20, 7, helperChalk, m.detail >= 0.5)
  m.tube((u) => xf([13 * cos(u * tau), 13 * sin(u * tau), -32]), 3, helperRotor, Math.min(az, 24), 5)
  m.oval([0, 0, -32], [11, 11, 2.5], helperMouth, xf, 6)
}

const porcelain = dye('#e2e6ea', 23)
const shroud = dye('#cdd4da', 23)
const graphite = dye('#1b2229', 23)
const joint = dye('#2c353e', 27)
const bore = dye('#080e17')
const hover = dye('#83dfee', 22)
// A soft cyan on patrol, a bright amber facing the cat: warm from 14 degrees off the forehead, fully at 4. The lamp
// shines from the hull, about 200 units from the near cheek, so it takes 2.2 to tint that side of the face amber; the
// eyes stay as they are.
const patrolLamp: Lamp = {
  rest: rgb('#28d7ff'), restPower: 0.4, found: rgb('#ffad42'), foundPower: 2.2, alarmPower: 1.9, pulse: 0.8,
  cold: cos(14 * rad), warm: cos(4 * rad)
}

// The lens's free range in the drone's own frame: a cone of 12 degrees about an axis pitched 14 degrees down. Above it
// the LED face sinks into the hood, and further out the LED rim meets the bezel (patrol-lens.test.ts pins both over the
// loop, flybys, catches and roams).
const lensSeat = rotate(0, 14 * rad, 0)
const lensRest = lensSeat([0, 0, 1])
const lensReach = 12 * rad

/**
 * The bezel the lens turns in, in the drone's own frame: the socket and its two dark lips, fixed to the hull on the
 * lens's rest axis at [0, 4, 29]. Lips that turned with the lens slid under the hood as it looked up.
 */
export const patrolSeat: Transform3 = (p) => add([0, 4, 29], lensSeat(p))

/** The drone's own frame: canted, bobbing with the clock. */
export function patrolFrame(q: AvatarPose, body: BodyTransform): { xf: Transform3; theta: number } {
  const frame = floatingFrame(q, body)
  const { theta } = frame
  const cant = rotate(-0.23 + 0.09 * sin(theta * 2), 0.07, 0.04)
  return { theta, xf: (p) => frame.xf(add([0, 5 * sin(theta * 3), 0], cant(p))) }
}

/**
 * The lens gimbal at the drone's [0, 4, 29], leaning from its rest axis toward the ray. The lean eases into the free
 * range (12° tanh(angle / 12°)), so the lens never meets the hull or its bezel, while the beam keeps the ray's own
 * direction.
 */
function lensAim(xf: Transform3, ray: Vec3): Transform3 {
  const o = xf([0, 0, 0])
  const want = unit([dot(ray, sub(xf([1, 0, 0]), o)), dot(ray, sub(xf([0, 1, 0]), o)), dot(ray, sub(xf([0, 0, 1]), o))])
  const off = want ? Math.acos(min(1, max(-1, dot(want, lensRest)))) : 0
  const side = want && unit(sub(want, scale(lensRest, cos(off))))
  const lean = lensReach * Math.tanh(off / lensReach)
  const [x, y, z] = side ? add(scale(lensRest, cos(lean)), scale(side, sin(lean))) : lensRest
  const aim = rotate(Math.asin(x), Math.atan2(y, z), 0)
  return (p) => xf(add([0, 4, 29], aim(p)))
}

// The beam: a slice from the lens tip along the ray, facing the orthographic camera (a single falloff across the slice
// avoids double blending the two walls of a cone). In the picture it ends within `room`, less the fifth of its length
// its edge widens by, so it never veils the eyes; a ray straight at the camera draws none.
function scanLight(m: Mesh, tip: Vec3, ray: Vec3, s: number, room: number, color: Vec3): void {
  const flat = Math.hypot(ray[0], ray[1])
  const reach = min(399 * s * flat, max(0, room) / 1.2)
  if (!(flat > 1e-5 && reach > 1e-3)) return
  const along = scale(ray, reach / flat)
  const across: Vec3 = [-ray[1] / flat, ray[0] / flat, 0]
  m.grid(2, 36, (u, v) => {
    const x = 2 * u - 1
    m.point(add(add(tip, scale(along, v)), scale(across, x * (7 * s + 0.2 * reach * v))), [x, v], [...color, 29])
  })
}

function patrolOptic(m: Mesh, xf: Transform3, eye: Transform3, color: Vec3, rimWidth: number): void {
  const led: Vec4 = [...color, 22]
  const segs = effectiveSegs(m, 48, 16)
  const seat: Transform3 = (p) => xf(patrolSeat(p))
  const rim = (at: Transform3, radius: number, z: number, width: number, mat: Vec4): void => {
    m.tube((t) => at([radius * cos(tau * t), radius * sin(tau * t), z]), width, mat, segs, 8)
  }
  // The bezel. Its lips sit forward (joint at 15.5) and wide (bore at 22) of where the lens's own rims were, so the
  // LED rim leaning the full 12 degrees inside them keeps half a unit clear at its widest pulse. The socket is a unit
  // shorter than it is wide, so its coarse mesh never shows as a tab above the joint lip.
  m.oval([0, 0, 0], [29, 28, 24], graphite, seat, 14)
  rim(seat, 24, 15.5, 3.6, joint)
  rim(seat, 22, 16, 3.5, bore)
  m.oval([0, 0, 16], [19, 19, 9], bore, eye, 12)
  rim(eye, 14, 22.6, rimWidth, led)
  rim(eye, 9, 24, 0.9, joint)
  m.oval([0, 0, 24], [6.8, 6.8, 2.4], led, eye, 9)
  m.oval([-2, -2, 26], [2.7, 2.7, 1], helperGlint, eye, 5)
}

function patrolSide(m: Mesh, xf: Transform3, side: number): void {
  // The cheek narrows toward the nose and wraps underneath the recessed joint.
  const cheek: Transform3 = ([x, y, z]) => xf([
    side * (40 + x * (1 - z * 0.008) - 0.09 * z - 0.009 * y * y), y + 1 - z * 0.12, z - 2
  ])
  m.oval([0, 0, 0], [18, 28, 37], shroud, cheek, 18)
  for (const z of [-10, -3, 4]) {
    m.tube((t) => {
      const y = mix(-9, 7, t)
      const d = z - 0.42 * y
      return cheek([18 * sqrt(1 - (y / 28) ** 2 - (d / 37) ** 2), y, d])
    }, 1.6, graphite, 6, 5)
  }
  m.oval([7, 4, 29], [5, 5.5, 5], joint, cheek, 7)
  m.oval([7, 4, 33], [2.5, 2.7, 2], bore, cheek, 6)
  const rail: Transform3 = ([x, y, z]) => xf([side * (24 + x), 30 + y + 0.23 * z, z])
  cushion(m, rail, [0, 0, 5], [7, 7, 17], graphite, 0.6, 7)
  m.tube((t) => rail([0, 0, 17 + t * 20]), 4, joint, 3, 10)
  m.oval([0, 0, 37], [4.2, 4.2, 1.4], bore, rail, 6)
}

/** Sweeping gimbal and light share a single time sample in both passes. */
export function patrolDrone(c: ItemContext): void {
  const { m } = c
  const { xf, theta } = patrolFrame(c.q, c.body)
  // The ray crosses the cat twice a loop, starting away from it.
  const { ray, warm, red, color, power } = searchlight(c, xf([0, 4, 29]), 0.78 * cos(theta), patrolLamp)
  const s = Math.hypot(...sub(xf([1, 0, 0]), xf([0, 0, 0])))
  const eye = lensAim(xf, ray)
  if (c.glass) {
    const tip = eye([0, 0, 26])
    // The beam stays 150 units clear of the point between the eyes: both eyes (82 either side, 36 wide) and a margin.
    const eyes = c.q.soloDrone ? undefined : c.head([0, 365, 0])
    scanLight(m, tip, ray, s, eyes ? Math.hypot(tip[0] - eyes[0], tip[1] - eyes[1]) - 150 - 7 * s : Infinity, color)
    return
  }
  c.light(xf, [0, 0, 0], 54, color, power)

  m.oval([0, 1, -3], [49, 37, 50], graphite, xf, 16)
  const hood: Transform3 = ([x, y, z]) => xf([
    x * (1 + 0.004 * z), -16 + y + 0.002 * z * z + 0.0018 * x * x, z - 7
  ])
  m.oval([0, 0, 0], [54, 27, 56], porcelain, hood, 24)
  m.oval([0, -42, -10], [8, 5, 22], graphite, xf, 9)
  for (const s of [-1, 1]) patrolSide(m, xf, s)
  m.oval([0, 35, -9], [24, 8, 22], joint, xf, 10)
  m.tube((t) => xf([21 * sin(t * tau), 40, -9 + 19 * cos(t * tau)]), 1.9, hover, 32, 6)
  patrolOptic(m, xf, eye, color, 2.3 + 0.5 * warm + 0.6 * red)
}

export const companionItems = {
  'neon-helper-drone': { draw: helperDrone },
  'neon-patrol-drone': { glass: true, draw: patrolDrone },
  'wizard-winged-orb': { draw: wingedOrb }
} satisfies ItemDrawers
