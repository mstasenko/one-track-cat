import { sin, cos, abs, PI, tau, mix, smooth, profile, bell, blend4, add, num, type Mesh } from './mesh'
import { dye, gold, cream, sparkle, sparkler, champagne, twinkle, pom, seam, buckle, cushion, star, type ItemLight } from './tailoring'
import { hatItem, knotFrame } from './fit'
import type { ItemContext, ItemDraw, ItemDrawers, Transform3, Vec3 } from './types'

const velvet = dye('#302044', 17)
const violet = dye('#8847bc', 18)
const berry = dye('#bc102e', 17)
const pine = dye('#135e53', 6)
const night = dye('#1f2f5e', 23)
const hide = dye('#70432e', 16)
const welt = dye('#a46a43', 16)
const wax = dye('#edb274', 19)

export const witch: readonly (readonly number[])[] = [
  [0, 0, 253, 95, 107, 22], [0.32, -7, 184, 68, 78, 22], [0.56, -4, 124, 43, 51, 25],
  [0.73, 12, 83, 26, 31, 29], [0.86, 43, 66, 15, 19, 32], [1, 97, 85, 0.1, 0.1, 34]
]
export const wizard: readonly (readonly number[])[] = [
  [0, 0, 243, 96, 111, 21], [0.14, -3, 221, 91, 98, 22], [0.26, 4, 200, 88, 93, 25],
  [0.44, -10, 170, 76, 71, 25], [0.58, 0, 147, 56, 57, 34], [0.71, -3, 119, 38, 42, 40],
  [0.81, -22, 95, 27, 25, 48], [0.91, -57, 99, 15, 16, 55], [1, -89, 132, 0.5, 0.5, 70]
]
const santa: readonly (readonly number[])[] = [
  [0, 0, 226.5, 84, 99, 19], [0.3, -8, 175, 71, 83, 24], [0.53, 3, 130, 55, 53, 30],
  [0.72, 43, 113, 35, 35, 53], [0.88, 82, 128, 24, 26, 87], [1, 97, 173, 6, 6, 114]
]
const party: readonly (readonly number[])[] = [[0, 0, 255, 86, 94, 24], [1, -15, 79, 1, 1, 22]]

// The Witch Hat's band covers its crown from v 0.04 to 0.205. A crooked brim's inner line drops 8 units to the front
// and rises over the skull at the sides.
const bandStart = 0.04
const bandEnd = 0.205
const seat = (a: number): number => 8 * cos(a) - 4 * sin(a) ** 2

/** Set the fit between the ears with the profile's width. Keep the whole foot elliptical, easing in the lean and folds above the trim. */
export function crown(path: readonly (readonly number[])[], a: number, v: number, puff = 0): Vec3 {
  const [x = 0, y = 0, w = 0, d = 0, z = 0] = profile(path, v)
  const p = profile(path, v - 0.001)
  const q = profile(path, v + 0.001)
  const bend = path === party ? 1 : path === witch ? smooth(0.21, 0.5, v) : smooth(0.11, 0.29, v)
  const angle = Math.atan2(num(q, 0) - num(p, 0), num(p, 1) - num(q, 1)) * bend * (path === wizard ? 0.34 + 0.66 * smooth(0.61, 0.8, v) : 1)
  let r = 1 + 0.049 * sin(a * 7 + v * 5) * sin(v * PI)
  if (path === wizard) {
    const fold = v + 0.04 * sin(3 * a + v * 8) + 0.038 * sin(a - 1.7)
    r += 0.064 * sin(6 * a + v * 8) + 0.05 * sin(3 * a - 7 * v)
    for (const h of [0.19, 0.365, 0.545, 0.72]) {
      r += 0.098 * bell((fold - h + 0.039) / 0.032) - 0.149 * bell((fold - h) / 0.022)
    }
    r -= 0.12 * bell((sin(a - 0.12) - 0.26 * sin(9 * v)) / 0.23) * sin(v * PI)
  }
  r = mix(1, r, bend)
  const dx = (w * r + puff) * sin(a)
  const dy = sin(angle) * dx
  let h = y
  if (path === party) {
    // Level the small cone across the head and lift the back clear of the fur on a turn. Leave the tip in place.
    h -= (1 - v) * (6 + 12 * (1 - cos(a)) + dy)
  } else if (path === witch) {
    // The foot sits 3 units under the brim's inner line and the band's top stays level.
    h += seat(a) * smooth(bandEnd, bandStart, v) - 10 * (1 - bend)
  } else if (path === wizard) {
    // Carry the leather foot's slope past both welts.
    h += seat(a) * smooth(0.5, 0.21, v)
  } else {
    // Santa's thick cuff, like a brim, also needs to rise over the temples.
    h += (path === santa ? seat(a) : 10 * cos(a)) * smooth(0.3, 0.11, v)
  }
  return [x + cos(angle) * dx, h + dy, z + (d * r + puff) * cos(a)]
}

/** The brim of a crooked hat in the hat frame, from just inside the crown's base ring (v 0) to the rim (v 1). */
export function crookedBrim(path: readonly (readonly number[])[], a: number, v: number): Vec3 {
  const aged = path === wizard
  const width = aged ? 202 : 173
  const reach = smooth(-0.15, 0.55, cos(a))
  // Overlap the foot just enough to close the seam. A deeper inset brings the brim's curl up against the lower piping
  // where the brim narrows beside the ears.
  const [x, , z] = crown(path, a, 0, -2.5)
  const r = mix(105, width, reach)
  // The crooked wave droops the brim only where it sweeps out past the head. Cut back over the sides and the back,
  // the brim curls up instead: a droop there sank it into the head fur (the cat's right side most).
  const wave = sin(3 * a + 0.4) * 16 - 8 * cos(2 * a) + (aged ? 14 * sin(5 * a - 1.3) : 0)
  const fold = wave * mix(1, reach, smooth(-4, 4, wave)) - 14 * (1 - reach)
  const slope = mix(seat(a), 8 * cos(a), smooth(0, 1, v))
  return [mix(x, r * sin(a), v), 240 + slope + v * v * fold, mix(z, 28 + (aged ? 157 : 143) * cos(a), v)]
}

/**
 * The Witch Hat's ribbon on its crown, from the lower piping (v 0) to the level top (v 1); it bulges 2 units between
 * them. `out` lifts the point off the cloth, as for the piping laid on it.
 */
export function witchBand(a: number, v: number, out = 0): Vec3 {
  return crown(witch, a, mix(bandStart, bandEnd, v), 8 * v * (1 - v) + out)
}

// A gold star at `at` in the hat frame, raised 4 units at its centre.
const goldStar = (m: Mesh, hat: Transform3, at: Vec3, r: number): void => { star(m, (p) => hat(add(at, p)), r, gold, 4) }

function crooked(c: ItemContext, hat: Transform3, path: readonly (readonly number[])[]): void {
  const { m } = c
  const aged = path === wizard
  const fabric = aged ? hide : velvet
  const edge = aged ? welt : dye('#69427f', 17)
  const brim = (u: number, v: number): Vec3 => hat(crookedBrim(path, tau * u, v))
  m.grid(aged ? 112 : 102, 16, (u, v) => m.point(brim(u, v), [u * 80, v * 10], fabric), true)
  m.tube((u) => brim(u, 1), aged ? 5 : 4, edge, 102, 7)
  seam(m, (u) => add(brim(u, 0.91), [0, -1, 1.1]), 77, aged ? wax : violet, 1.25)
  if (aged) {
    for (const a of [-0.91, 0.82]) {
      const join = (u: number, dz: number): Vec3 => hat(crown(path, a + 0.105 * sin(u * 6), 0.035 + 0.881 * u, dz))
      m.tube((u) => join(u, 1.1), 1.7, welt, 68, 5)
      seam(m, (u) => join(u, 3), 27, wax, 1.65)
    }
    for (const v of [0.036, 0.087]) m.tube((u) => hat(crown(path, tau * u, v, 2)), 2.6, welt, 86, 6)
    return
  }
  const band = (u: number, v: number, out = 0): Vec3 => hat(witchBand(tau * u, v, out))
  m.grid(99, 16, (u, v) => m.point(band(u, v), [u * 60, v * 8], violet), true)
  // The piping lies on the cloth, clear of the crown's inside, which shows from below.
  for (const v of [0, 1]) m.tube((u) => band(u, v, 2), 1.7, gold, 76)
  // The buckle sits on the band's front: its ring lies on the cloth, tilted with the crown.
  const [bx, by, bz] = witchBand(0, 0.5, 4)
  const clasp: Transform3 = ([x, y, z]) => hat([x + bx, y + by, z + bz + 0.35 * y])
  const pulse = 0.5 + 0.5 * cos(3 * tau * c.q.time / 10)
  const amethyst = blend4(dye('#932bee', 'glow'), dye('#db94ff', 'glow'), pulse)
  // A gold buckle reads against the violet band; the pulsing stone in it is the lamp.
  buckle(m, clasp, [0, 0, 0], 25, 16, 4)
  m.oval([0, 0, 4], [9, 11, 6], amethyst, clasp, 8)
  c.light(clasp, [0, 0, 8], 48, amethyst, 0.28 + 0.14 * pulse)
  const stars: readonly [number, number, number, number][] = [[-30, 163, 98, 15], [13, 136, 87, 10], [3, 99, 73, 8]]
  for (const [x, y, z, r] of stars) goldStar(m, hat, [x, y, z], r)
}

function reindeer(c: ItemContext, hat: Transform3): void {
  const { m } = c
  const theta = tau * c.q.time / 10
  const wire = dye('#745028', 'brushed')
  const amber = dye('#ff9c29', 'glow')
  const warm = dye('#fff7be', 'glow')
  const brightness = (phase: number): number => (0.5 + 0.5 * cos(5 * theta - phase)) ** 3
  const bulb = (p: Vec3, phase: number): void => {
    m.oval(p, [6, 7, 6], blend4(amber, warm, brightness(phase)), hat, 5)
  }
  const horn = dye('#af6740', 'wood')
  const cherry = dye('#c00829', 23)
  const band = (u: number, v: number): Vec3 => hat([118 * sin(tau * u), 253 + 9 * cos(tau * u) + v, 22 + 111 * cos(tau * u)])
  m.tube((u) => band(u, 0), 12, pine, 64)
  for (const v of [-10, 10]) m.tube((u) => add(band(u, v), [7 * sin(tau * u), 0, 7 * cos(tau * u)]), 1.9, gold, 64, 5)
  // The strand dips between the holly sprigs. Its front bulb casts the combined light onto the brow.
  const swag = (t: number): Vec3 => [100 * t - 50, 245 + 13 * sin(PI * t), 136 + 10 * sin(PI * t)]
  m.tube((t) => hat(swag(t)), 1.6, wire, 20, 4)
  for (const i of [-1, 0, 1]) bulb(swag(0.5 + i * 0.32), 2 * i)
  c.light(hat, swag(0.5), 34, warm, 0.7 + 0.35 * brightness(0))
  for (const s of [-1, 1]) {
    const branch = (x: number, y: number, z: number, dx: number, dy: number, r: number, bend: number): void => {
      const path = (u: number): Vec3 => hat([s * (x + dx * u + bend * sin(u * PI)), y - dy * u, z - 9 * u])
      m.tube(path, (u) => r * (1 - 0.54 * u + 0.06 * cos(23 * u)), horn, dy > 100 ? 28 : 18, 10)
      m.oval(path(1), [r * 0.49, r * 0.49, r * 0.49], horn, (p) => p, 5)
    }
    branch(49, 242, 60, 55, 175, 17, -3)
    branch(62, 193, 57, -25, 61, 12, 5)
    branch(76, 151, 56, 54, 53, 13, -4)
    branch(88, 111, 54, -18, 49, 11, -3)
    // Four turns round the taper, with a bulb on each visible arc and two on the side forks.
    const strand = (t: number): Vec3 => {
      const a = 4 * tau * t
      const r = 19 - 9 * t
      return [s * (49 + 55 * t - 3 * sin(PI * t) + r * sin(a)), 242 - 175 * t, 60 - 9 * t + r * cos(a)]
    }
    m.tube((t) => hat(strand(t)), 1.7, wire, 72, 4)
    for (let i = 1; i <= 4; i += 1) bulb(strand(i / 4), s * (1.9 * i + 1))
    bulb([s * 38, 133, 52], 2 * s)
    bulb([s * 130, 98, 52], 4 * s)
    const leaves: readonly [number, number][] = [[-50, -7], [-22, -44], [31, -41], [49, 3]]
    for (const [dx, dy] of leaves) {
      m.grid(16, 6, (u, v) => {
        const w = (v - 0.5) * 29 * sin(PI * u) * (0.81 + 0.24 * cos(7 * PI * u))
        m.point(hat([s * (68 + u * dx - w * dy / 48), 245 + u * dy + w * dx / 48, 121 + 10 * sin(PI * u) - abs(w) * 0.68]), [u, v], pine)
      }, s < 0)
      m.tube((u) => hat([s * (68 + u * dx), 245 + u * dy, 122 + 10 * sin(PI * u)]), 0.9, dye('#a7c67b'), 12, 4)
    }
    const berries: readonly Vec3[] = [[53, 245, 134], [71, 233, 137], [80, 250, 139]]
    for (const [x, y, z] of berries) {
      m.oval([s * x, y, z], [11, 11, 11], cherry, hat, 8)
      m.oval([s * x - 3, y - 4, z + 10], [2.4, 2.4, 1], cream, hat, 4)
    }
  }
}

function santaTrim(c: ItemContext, hat: Transform3): void {
  const { m, q } = c
  for (const a of [-0.83, 0.83]) m.tube((u) => hat(crown(santa, a, 0.07 + 0.87 * u, 1.1)), 1.6, dye('#dc3549', 17), 52, 6)
  const trim = (a: number, b: number): Vec3 => {
    // The roll flares down the skull and narrows between the ears. Press the fleece smooth underneath.
    const down = sin(b)
    const nap = 1.7 * sin(19 * a + 3 * b) + 1.3 * sin(54 * a - 13 * b)
    const p = crown(santa, a, 0, (10 - 7 * down) * cos(b) + 10 * down)
    p[1] += (18 + smooth(1, 0, down) * nap) * down
    return p
  }
  m.grid(142, 31, (u, v) => m.point(hat(trim(tau * u, tau * v)), [u * 65, v * 16], cream))
  for (let i = 0; i < 150; i += 1) {
    // Loose tufts stand on the exposed face of the roll, clear of the ears and brow.
    const a = (i - 75) * 0.018
    const b = 1.1 * sin(2.63 * i) - 0.35
    const p = trim(a, b)
    m.tube((t) => hat(add(p, [t * 6 * sin(a) * cos(b), t * 7 * sin(b), t * 6 * cos(a) * cos(b)])), (t) => 4 - 3 * t, cream, 3, 4)
  }
  const centre: Vec3 = [98 - q.roll * 0.7, 177 + 3 * q.bounce, 125]
  const theta = tau * q.time / 10
  pom(m, hat, centre, 32, cream)
  for (let i = 0; i < 6; i += 1) {
    const a = tau * i / 6
    const r = i % 2 ? 18 : 31
    const flash = (0.5 + 0.5 * cos(5 * theta - a)) ** 4
    twinkle(m, hat, add(centre, [r * cos(a), r * sin(a), i % 2 ? 36 : 26]), 22 * flash, dye('#f4ffff', 'glow'))
  }
}

function partyTrim(c: ItemContext, hat: Transform3): void {
  const { m } = c
  m.tube((u) => hat(crown(party, tau * u, 0.012, 2)), 8, sparkle, 76)
  m.tube((u) => hat(crown(party, u * tau * 3.3, 0.05 + 0.9 * u, 1)), 4.8, sparkle, 132)
  for (let i = 0; i < 125; i += 1) {
    const a = i * tau / 125
    m.tube((t) => hat(crown(party, a + t * 0.06 * cos(i * 22), 0.02 + 0.061 * t * sin(i * 5), 4 + t * 11)), 1.5, i % 2 ? gold : sparkle, 3, 4)
  }
  for (const v of [0.19, 0.46, 0.73]) {
    for (const a of [-0.94, 0, 0.94]) goldStar(m, hat, crown(party, a, v + a * 0.044, 3), 11 - 4 * v)
  }
  const tip: Vec3 = [-15, 78, 55]
  m.tube((t) => hat([-15, 82 - 4 * t, 22 + 33 * t]), 3, gold, 4, 6)
  const heat = sparkler(m, hat, tip, tau * c.q.time / 10)
  c.light(hat, tip, 102, champagne, 0.22 + 0.25 * heat)
}

function lathedHat(c: ItemContext, hat: Transform3, path: readonly (readonly number[])[]): void {
  const { m } = c
  const fabric = path === wizard ? hide : path === santa ? berry : path === party ? night : velvet
  m.grid(100, path === wizard ? 76 : 48, (u, v) => {
    const p = crown(path, u * tau, v)
    m.point(hat(p), [u * 65, v * 32], fabric)
  }, true)
  if (path === witch || path === wizard) crooked(c, hat, path)
  else if (path === santa) santaTrim(c, hat)
  else partyTrim(c, hat)
}

function scarf(m: Mesh, knot: Transform3, body: (p: Vec3, mount?: number, hover?: boolean) => Vec3): void {
  const knit = dye('#faf3da', 14)
  for (const row of [0, 1]) {
    m.grid(144, 22, (u, v) => {
      const a = tau * u
      const b = tau * v
      const r = 197 + 21 * cos(b) - row * 5 + 1.9 * sin(a * 37 + v)
      const y = 566 + row * 32 + 24 * sin(b) + 14 * cos(a) + (row ? 1 : -1) * 13 * sin(a + 0.4)
      m.point(body([r * sin(a), y, 4 + (r - 33) * cos(a)]), [156 * u + row * 3, 16 * v], knit)
    })
  }
  const end = (x: number, t: number): Vec3 => [
    102 + 36 * x + 26 * t + 6 * sin(t * 5),
    -3 + 131 * t + 9 * x,
    10 + 14 * t - 6 * x * x + 7 * sin(t * PI) + 2 * cos(12 * x)
  ]
  m.grid(32, 45, (u, v) => m.point(knot(end(2 * u - 1, v)), [v * 20, u * 10], knit))
  for (const x of [-1, 1]) m.tube((v) => knot(end(x, v)), 2.2, pine, 32, 6)
  for (let i = 0; i < 16; i += 1) {
    const [x, y, z] = end(i / 8 - 0.945, 1)
    const color = i % 2 ? pine : cream
    m.tube((u) => knot([x + 5 * u + 1.6 * sin(6 * u + i), y + u * (20 + 6 * cos(i * 5)), z + 3 * u]), (t) => 2.6 - 0.9 * t, color, 7, 5)
  }
}

export function bat(m: Mesh, knot: Transform3, time: number, light?: ItemLight): void {
  const black = dye('#281935', 17)
  const edge = dye('#d59afe', 'silk')
  for (const s of [-1, 1]) {
    const wing = (u: number, v: number): Vec3 => {
      const top = -46 + 38 * (1 - u) ** 2
      const bottom = top + (1 - u ** 4) * (36 + 27 * u - 17 * abs(sin(3 * PI * u)))
      return knot([s * (10 + 95 * u), mix(top, bottom, v), 10 - 16 * u + 9 * abs(sin(3 * PI * u)) * sin(v * PI)])
    }
    m.grid(48, 14, (u, v) => m.point(wing(u, v), [u * 15, v * 8], black), s < 0)
    for (const v of [0, 1]) m.tube((u) => wing(u, v), 3.4, edge, 48, 6)
    for (const u of [1 / 3, 2 / 3]) m.tube((v) => wing(u * v, v), 1.35, edge, 12, 5)
    m.tube((u) => knot([s * (10 + 9 * u), -6 - 25 * u, 18]), (u) => 11 * (1 - u), black, 12)
  }
  cushion(m, knot, [0, 0, 15], [23, 19, 16], black, 0.7)
  const flare = (0.5 + 0.5 * cos(tau * time * 0.4)) ** 2
  const eyes = blend4(dye('#a62807', 'glow'), dye('#ffd945', 'glow'), flare)
  light?.(knot, [0, -1, 31], 25, eyes, 0.8)
  for (const s of [-1, 1]) {
    m.oval([s * 10, -1, 31], [6.5, 7.5, 4], eyes, knot, 8)
    m.oval([s * 10, -1, 35], [2, 5, 1.5], black, knot, 5)
  }
}

const lathed = (path: readonly (readonly number[])[]): ItemDraw => hatItem((c, hat) => { lathedHat(c, hat, path) })

export const seasonalItems = {
  witch: lathed(witch),
  santa: lathed(santa),
  party: lathed(party),
  'wizard-crooked-hat': lathed(wizard),
  antlers: hatItem(reindeer),
  scarf: { draw: (c) => { scarf(c.m, knotFrame(c), c.body) } }
} satisfies ItemDrawers
