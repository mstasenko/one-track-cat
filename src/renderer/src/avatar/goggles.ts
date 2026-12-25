import { abs, add, cos, max, mix, PI, scale, sin, smooth, sub, tau, type Mesh } from './mesh'
import { materials } from './finishes'
import { opticalTransform } from './fit'
import { frames, type Frames, type LensPoint } from './lenses'
import { palettes } from './palettes'
import { glowOf } from './pets/kit'
import { beam, brass as focusBrass, cushion, dye, effectiveSegs, gold, polyFan, rounded, seam } from './tailoring'
import type { ItemContext, ItemDrawers, Transform3, Vec2, Vec3, Vec4 } from './types'

// Goggles, scopes and other eye pieces with depth: cups round the lens outline, a strap round to the cheek fur,
// and parts swung or clipped on. Glass stays in the transparent pass of frames(); everything else is opaque.
// Eye patches are the exception: they lie on the face skin itself (see patch()), not on the lens mount.

const circle = (a: number): Vec2 => [cos(a), sin(a)]

/** A cup from `depth` behind the lens plane to just in front of it, round side s. */
function cup(m: Mesh, G: Transform3, lens: LensPoint, s: number, depth: number, mat: Vec4, reach = 2): void {
  m.grid(32, 3, (u, v) => m.point(G(lens(s, 1.06, tau * u, mix(-depth, reach, v))), [u * 24, v * 3], mat))
}

/** A flat strap from the outer edge of side s back under the cheek fur, as the temples run. */
function strap(m: Mesh, G: Transform3, lens: LensPoint, s: number, mat: Vec4, r = 4): void {
  const [x, y, z] = lens(s, 1.06, 0, -6)
  m.tube((u) => G([x + s * (150 - abs(x)) * sin(u * PI / 2), y - 4 * u, z - 190 * u]), r, mat, 16, 5)
}

/** A disc of radius r on a hinge over the top of side s, turned `open` radians from closed (down) towards up. */
function flipDisc(m: Mesh, G: Transform3, lens: LensPoint, s: number, r: number, open: number, mat: Vec4): void {
  const hinge = lens(s, 1.1, 1.5 * PI, 4)
  const edge = dye(palettes.A4[4], 'metal')
  const disc = (u: number, v: number): Vec3 => {
    const x = r * v * cos(tau * u)
    const y = r * (1 + v * sin(tau * u))
    return G(add(hinge, [x, y * cos(open), y * sin(open)]))
  }
  m.grid(40, 3, (u, v) => m.point(disc(u, v), [u * 12, v * 3], mat))
  m.tube((u) => disc(u, 1), 3.5, edge, 40, 6)
  m.tube((u) => G(add(hinge, [mix(-15, 15, u), 2, -2])), 6.5, edge, 3, 6)
}

const goggle = (ink: string, size: number, tint: string, alpha: number, extra: Frames['extra']): Frames => ({
  shape: circle, size: [size, size], rim: dye(ink, 'metal'), rimR: 3.2, tint, alpha, temples: false, sag: 2, extra
})

const welding = goggle(palettes.A3[4], 40, '#24301f', 0.55, ({ m }, G, lens) => {
  const iron = dye(palettes.A3[4], 'brushed')
  for (const s of [-1, 1]) {
    cup(m, G, lens, s, 16, iron)
    strap(m, G, lens, s, dye(palettes.A3[2], 'leather'))
    flipDisc(m, G, lens, s, 40, 2.2, iron)
  }
})

const rainCups: Frames['extra'] = ({ m }, G, lens) => {
  const rubber = dye('#243e53', 'rubber')
  const water = dye('#bce6f5', 'prism')
  for (const s of [-1, 1]) {
    cup(m, G, lens, s, 16, rubber)
    m.tube((t) => G(lens(s, 1.1, tau * t, -4)), 4.5, rubber, 44, 6)
    strap(m, G, lens, s, rubber, 5)
    m.oval(lens(s, 1.2, 0, 1), [5, 8, 4.5], dye(palettes.A2[3], 'rubber'), G, 6)
    // Scatter the beads round the edge, clear of the pupil.
    for (const [a, r] of [[-1.08, 5], [0.7, 4], [2.75, 3.3]] as const) {
      m.oval(lens(s, 0.72, a + 0.14 * s, 2.4), [r, 1.2 * r, 0.85 * r], water, G, 7)
    }
  }
}
// Tarp-blue rubber rims and nose band (not the metal wire of spectacles) over dark gaskets, orange strap clips.
const rain: Frames = { ...goggle(palettes.A2[4], 38, '#cfe3f2', 0.12, rainCups), rim: dye(palettes.A2[1], 'rubber'), rimR: 4.4 }

const potion = goggle(palettes.W4[4], 38, palettes.W4[1], 0.2, ({ m, q }, G, lens) => {
  const glimmer = glowOf('#63e4a7', 0.5 + 0.5 * sin(tau * q.time * 0.3))
  for (const s of [-1, 1]) {
    m.tube((u) => G(lens(s, 0.95, mix(0.55, PI - 0.55, u), 3)), 2.2, glimmer, 20, 5)
    cup(m, G, lens, s, 14, dye(palettes.W4[4], 'leather'))
    strap(m, G, lens, s, dye(palettes.W4[4], 'leather'))
    // A side shield on the outer side of each cup.
    polyFan(m, (p) => G(add(lens(s, 1.06, 0, -6), [s * 3, p[1], -p[0]])), [[0, -30], [22, -18], [22, 18], [0, 30]], dye(palettes.W4[2], 'leather'), 0, [8, 0])
  }
})

const louvre: Frames = {
  shape: (a) => [cos(a), 0.72 * sin(a)], size: [58, 50], rim: dye('#675c51', 'brushed'), rimR: 4.2, tint: '#8a8a8a', alpha: 0.02,
  extra: ({ m }, G, lens) => {
    const orange = dye(palettes.A2[3], 'enamel')
    for (const s of [-1, 1]) for (let i = 0; i < 6; i += 1) {
      // lensAt applies the oval's aspect ratio. End each slat on its unit circle.
      const y = mix(-0.76, 0.76, i / 5)
      const w = Math.sqrt(1 - y * y)
      m.tube((u) => G(lensAt(lens, s, mix(-w, w, u), y, 2.6 * sin(PI * u))), 2.7, orange, 8, 6)
    }
  }
}

/** A point on the lens plane of side s at unit outline coordinates (x outward, y down). */
function lensAt(lens: LensPoint, s: number, x: number, y: number, dz: number): Vec3 {
  const r = Math.hypot(x, y)
  return lens(s, r, Math.atan2(y, x), dz)
}

const sideScope: Frames = {
  shape: circle, size: [30, 30], rim: dye(palettes.N4[4], 'metal'), rimR: 2.4, tint: palettes.N4[3], alpha: 0.2, sides: [1], temples: false,
  extra: ({ m }, G, lens) => {
    const body = dye(palettes.N4[2], 'brushed')
    const segs = effectiveSegs(m, 48, 24)
    m.grid(segs, 4, (u, v) => m.point(G(lens(1, mix(1.25, 1.06, v), tau * u, mix(-12, 2, v))), [u * 24, v * 4], body))
    m.tube((u) => G(lens(1, 1.2, tau * u, -6)), 2.6, dye(palettes.N4[4], 'metal'), segs, 6)
    cushion(m, G, lens(1, 1.32, 0, -4), [7, 8, 6], focusBrass, 0.4, 6)
    strap(m, G, lens, 1, dye(palettes.N4[1], 'rubber'), 3)
  }
}

function loupeStack(c: ItemContext): void {
  const brass = dye(palettes.W3[4], 'brushed')
  frames(c, {
    shape: circle, size: [36, 36], rim: brass, rimR: 2.6, tint: palettes.W3[3], alpha: 0.1, sides: [-1], temples: false,
    // Mount high on the cup so the forward arm clears the pupil even in three-quarter view.
    extra: ({ m }, G, lens) => {
      cup(m, G, lens, -1, 10, brass, 6)
      const glass = dye(palettes.W3[3], 'prism')
      const angle = -PI / 3
      let hinge = lens(-1, 1.06, angle, -6)
      for (const [r, dz] of [[0.7, 22], [0.48, 40]] as const) {
        m.tube((u) => G(lens(-1, r, tau * u, dz)), 2, brass, 24, 5)
        m.grid(24, 4, (u, v) => m.point(G(lens(-1, r * v, tau * u, dz)), [u, v], glass))
        const from = hinge
        hinge = lens(-1, r, angle, dz)
        const arm = sub(hinge, from)
        m.tube((u) => G(add(from, scale(arm, u))), 2, brass, 3, 5)
      }
      strap(m, G, lens, -1, dye(palettes.W3[1], 'leather'), 3)
    }
  })
}

// Moth wing: a broad upper lobe and a smaller lower one.
const mothWing = (a: number): Vec2 => {
  const x = cos(a)
  const y = sin(a)
  // Pinch the waist only on the outer edge, leaving the bridge round, and shallow enough that the glass still covers
  // the outer corner of the eye.
  const flare = max(0, x) * (1.7 * y * y - 0.1 - 0.22 * y)
  return [x * (1 + flare), y * (0.9 + 0.32 * x - 0.16 * y)]
}

const mothLorgnette: Frames = {
  shape: mothWing, size: [56, 46], rim: dye(palettes.W8[4], 'metal'), rimR: 2.5, tint: palettes.W8[1], alpha: 0.16, temples: false, sag: 4,
  extra: ({ m }, G, lens) => {
    const [x, y, z] = lens(1, 1, 0.6)
    const handle = (u: number): Vec3 => [x + 10 * u, y + 130 * u, z - 18 * u]
    m.tube((u) => G(handle(u)), (u) => 2.5 + 1.2 * u, dye(palettes.W8[4], 'metal'), 12, 6)
    m.oval(handle(1), [7, 10, 7], dye(palettes.W8[1], 'enamel'), G, 8)
  }
}

function scryEyepiece(c: ItemContext): void {
  const { m, q, glass } = c
  if (glass) return
  const G = opticalTransform(q, c.head)
  const [, midnight, , , rose] = palettes.W5
  // A cut crystal over one eye in a claw mount; its light breathes twice per 10 s.
  const eye: Vec3 = [-84, 366, 222]
  const k = 0.5 + 0.5 * sin(tau * q.time * 0.2)
  const light: Vec4 = [mix(0.16, 0.41, k), mix(0.09, 0.31, k), mix(0.44, 0.59, k), materials.gem]
  m.oval(eye, [30, 30, 12], light, G, 4)
  const pupil = glowOf('#8aeaff', k)
  m.oval(add(eye, [0, 0, 10]), [5.5, 16, 4], pupil, G, 6)
  // The pupil's light rings the eye socket on the same breath.
  c.light(G, add(eye, [0, 0, 10]), 30, pupil, 0.9 + 1.1 * k)
  for (let i = 0; i < 4; i += 1) {
    const a = (i + 0.5) * tau / 4
    m.tube((u) => G(add(eye, [34 * cos(a) * (1 - 0.4 * u), 34 * sin(a) * (1 - 0.4 * u), -10 + 16 * u])), 2, dye(rose, 'metal'), 6, 4)
  }
  m.tube((u) => G(add(eye, [33 * cos(tau * u), 33 * sin(tau * u), -10])), 2.4, dye(rose, 'metal'), 32, 5)
  m.tube((u) => G([-114 - 36 * sin(u * PI / 2), 366 - 4 * u, 212 - 190 * u]), 3.4, dye(midnight, 'silk'), 16, 5)
}

function browLamp(c: ItemContext): void {
  const { m, q, glass } = c
  const G = opticalTransform(q, c.head)
  const [, , slate, , steel] = palettes.W3
  // A clip on the viewer-left temple, an arm over the brow and a small lamp that lights the muzzle.
  const arm = (u: number): Vec3 => [mix(146, 40, u), 330 - 30 * sin(PI * u * 0.8), mix(80, 224, u)]
  if (glass) {
    beam(m, (t) => G(add(arm(1), [-20 * t, 26 + 70 * t, 26 * t])), (t) => 6 + 14 * t, [1, 0, 0], dye('#ffe9b8', 'beam'))
    return
  }
  m.tube((u) => G(arm(u)), 3, dye(steel, 'brushed'), 16, 5)
  const k = 0.5 + 0.5 * cos(tau * q.time * 0.2)
  const bulb: Vec4 = [1, mix(0.8, 0.93, k), mix(0.5, 0.75, k), materials.glow]
  cupLamp(m, G, arm(1), dye(slate, 'brushed'), bulb)
  c.light(G, add(arm(1), [0, 27, 0]), 12, bulb, 6)
}

function cupLamp(m: Mesh, G: Transform3, at: Vec3, shell: Vec4, bulb: Vec4): void {
  m.oval(add(at, [0, 10, 0]), [17.5, 7, 17.5], dye(palettes.W1[4], 'brushed'), G, 12)
  m.grid(20, 3, (u, v) => m.point(G(add(at, [17 * cos(tau * u) * (1 - 0.3 * v), 10 + 16 * v, 17 * sin(tau * u) * (1 - 0.3 * v)])), [u * 12, v * 3], shell), true)
  m.oval(add(at, [0, 27, 0]), [12, 7, 12], bulb, G, 8)
}

const flipClipons: Frames = {
  shape: (a) => [cos(a), 0.8 * sin(a)], size: [54, 42], rim: dye(palettes.A3[4], 'metal'), rimR: 2, tint: '#c9d6da', alpha: 0.08,
  // The crossbar meets a hinge barrel at the top of each frame.
  extra: ({ m }, G, lens) => {
    const [x, y, z] = lens(1, 1, 1.5 * PI, 2)
    const wire = dye(palettes.A3[4], 'metal')
    const tint = dye('#2f4a33', 'prism')
    m.tube((u) => G([mix(-x, x, u), y - 2, z]), 2.4, wire, 8, 6)
    for (const s of [-1, 1]) {
      const raised = (u: number, v: number): Vec3 => {
        const [px, py, pz] = lens(s, v * 0.96, tau * u, 4)
        return G([px, y - (py - y) * 0.94 - 4, pz + (py - y) * 0.34])
      }
      m.grid(40, 3, (u, v) => m.point(raised(u, v), [u * 12, v * 3], tint))
      m.tube((u) => raised(u, 1), 2.6, wire, 40, 6)
      m.tube((u) => G([s * x + mix(-12, 12, u), y - 2, z]), 5.5, gold, 3, 6)
    }
  }
}

interface Patch {
  /** Unit outline (x outward, y down) and its half-width and half-height in design units. */
  readonly shape: (a: number) => Vec2
  readonly size: Vec2
  readonly cloth: Vec4
  readonly rim: Vec4
  readonly strap: Vec4
  readonly strapR: number
  /** Lighter ink of a soft bevel on the upper-left (viewer's) shoulder of the cloth. */
  readonly bevel?: Vec4
  /** Parts on the patch front, drawn through the point of an offset from the eye centre. */
  readonly extra?: (m: Mesh, on: (dx: number, dy: number, lift?: number) => Vec3) => void
}

/**
 * An eye patch over the viewer-right eye, with a strap from each upper corner. That eye stays closed under it
 * (`patchesEye` in fit.ts), so no lid or cornea moves under the cloth, and the cloth is one smooth pad 12 units out of
 * the closed eye's skin, without the lid crease (SurfaceFn `closed`). It is drawn on the face skin, not on the lens
 * mount of glasses, so its rim stays on the eye as the head turns: a cloth lifted far off the face slid off the eye at
 * yaw 30. One strap arcs over the brow of the open eye and the other runs back from the outer edge; both taper into
 * the fur at the side of the head below the ear roots, as glasses temples do, so the ears stay free and the open eye
 * is never crossed.
 */
function patch(c: ItemContext, p: Patch): void {
  const { m, surface } = c
  const [W, H] = p.size
  const on = (dx: number, dy: number, lift = 0): Vec3 => {
    const x = 84 + dx
    const y = 366 + dy
    const skull = surface(x, y)
    const n = sub(surface(x, y, 1), skull)
    const ball = sub(surface(x, y, 0, 0), skull)
    // How far the eyeball's sphere stands out of the skull, smoothly clamped at 0 (half of d + hypot(d, 4)).
    const d = ball[0] * n[0] + ball[1] * n[1] + ball[2] * n[2]
    const k = max(0, 1 - (dx / W) ** 2 - (dy / H) ** 2)
    return add(skull, scale(n, 12 + lift + smooth(0, 0.5, k) * (d + Math.hypot(d, 4)) / 2))
  }
  const at = (r: number, a: number, lift = 0): Vec3 => {
    const [x, y] = p.shape(a)
    return on(W * r * x, H * r * y, lift)
  }
  const bevel = p.bevel
  const ink = (r: number, a: number): Vec4 => {
    if (!bevel) return p.cloth
    // A lit shoulder just inside the rim, strongest at the upper left (a = 1.25 pi, x and y both negative).
    const w = 0.85 * Math.exp(-(((r - 0.8) / 0.13) ** 2)) * max(0, cos(a - 1.25 * PI)) ** 2
    return [mix(p.cloth[0], bevel[0], w), mix(p.cloth[1], bevel[1], w), mix(p.cloth[2], bevel[2], w), p.cloth[3]]
  }
  // Flat cloth coordinates (grain cells about 18 units): polar ones gathered the leather grain into a star at the middle.
  m.grid(64, 14, (u, v) => {
    const [x, y] = p.shape(tau * u)
    m.point(at(v, tau * u), [(W * v * x) / 18, (H * v * y) / 18], ink(v, tau * u))
  }, true)
  m.tube((u) => at(1, tau * u, 1.5), 3, p.rim, 48, 6)
  const strap = (a: number, x: number, y: number, arc: number): void => {
    const [ox, oy] = p.shape(a)
    const from: Vec2 = [84 + W * ox, 366 + H * oy]
    const path = (t: number): Vec3 => surface(mix(from[0], x, t), mix(from[1], y, t) - arc * sin(PI * t), mix(12, 1, t))
    m.tube(path, (t) => p.strapR * (1 - 0.6 * smooth(0.8, 1, t)), p.strap, 28, 6)
    m.oval(at(1, a, 1.5), [4, 4, 2.5], p.rim, undefined, 6)
  }
  strap(PI + 0.62, -176, 306, 16)
  strap(-0.3, 176, 330, 0)
  p.extra?.(m, on)
}

const shield = (a: number): Vec2 => [cos(a) * (1 - 0.12 * sin(a)), sin(a)]

/** Classic: a charcoal leather pad, a step lighter than black fur, in a raised satin-grey rim with a soft bevel. */
const blackPatch: Patch = {
  shape: shield, size: [52, 44], cloth: dye('#4a4952', 'leather'), rim: dye('#8a8992', 'silk'),
  strap: dye('#34333a', 'leather'), strapR: 3, bevel: dye('#5d5c66', 'leather')
}

/** Tan leather with a darker rolled edge and a cream running stitch. */
const stitchedPatch: Patch = {
  shape: (a) => rounded(a, 0.8), size: [48, 42], cloth: dye('#8a5a34', 'leather'), rim: dye('#5c3a22', 'leather'),
  strap: dye('#5c3a22', 'leather'), strapR: 3,
  extra: (m, on) => {
    seam(m, (t) => {
      const [x, y] = rounded(tau * t, 0.8)
      return on(48 * 0.82 * x, 42 * 0.82 * y, 1.2)
    }, 14, dye('#efe0bf', 'silk'), 2.5)
  }
}

/** A captain's patch: black velvet in a gold trim, with an embossed gold skull over crossed bones. */
const captainPatch: Patch = {
  shape: (a) => [cos(a) * (1 - 0.14 * sin(a)), sin(a) * (sin(a) > 0 ? 1.1 : 0.9)], size: [54, 44],
  cloth: dye('#18161c', 'velvet'), rim: gold, strap: dye('#1c1a1d', 'leather'), strapR: 3,
  extra: (m, on) => {
    // Bend the whole relief over the pad, so the sockets stay on the skull as the head turns.
    const relief: Transform3 = ([x, y, z]) => on(x, y, z)
    for (const [a, b] of [[[-28, -23], [28, 18]], [[28, -23], [-28, 18]]] as const) {
      m.tube((t) => on(mix(a[0], b[0], t), mix(a[1], b[1], t), 2), 3.6, gold, 8, 6)
      const len = Math.hypot(b[0] - a[0], b[1] - a[1])
      const n: Vec2 = [(a[1] - b[1]) / len, (b[0] - a[0]) / len]
      for (const [x, y] of [a, b]) for (const k of [-1, 1]) m.oval(on(x + 3.4 * k * n[0], y + 3.4 * k * n[1], 2), [4, 4, 3], gold, undefined, 6)
    }
    m.oval([0, -7, 5], [20, 17, 6], gold, relief, 10)
    m.oval([0, 9, 5], [12, 10, 5], gold, relief, 8)
    for (const s of [-1, 1]) m.oval([8 * s, -7, 10], [5.6, 6.5, 2.4], dye('#18161c', 'velvet'), relief, 6)
  }
}

export const goggleItems = {
  'alley-welding-goggles': { glass: true, draw: (c) => { frames(c, welding) } },
  'alley-rain-goggles': { glass: true, draw: (c) => { frames(c, rain) } },
  'alley-louvre-shades': { glass: true, draw: (c) => { frames(c, louvre) } },
  'alley-flip-clipons': { glass: true, draw: (c) => { frames(c, flipClipons) } },
  'neon-side-scope': { glass: true, draw: (c) => { frames(c, sideScope) } },
  'school-potion-goggles': { glass: true, draw: (c) => { frames(c, potion) } },
  'school-loupe-stack': { glass: true, draw: loupeStack },
  'school-moth-lorgnette': { glass: true, draw: (c) => { frames(c, mothLorgnette) } },
  'school-scry-eyepiece': { glass: true, draw: scryEyepiece },
  'school-brow-lamp': { glass: true, draw: browLamp },
  'pirate-black-patch': { draw: (c) => { patch(c, blackPatch) } },
  'pirate-stitched-patch': { draw: (c) => { patch(c, stitchedPatch) } },
  'pirate-captain-patch': { draw: (c) => { patch(c, captainPatch) } }
} satisfies ItemDrawers
