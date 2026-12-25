import { sin, cos, abs, PI, tau, add, scale, rotate, profile, Mesh } from './mesh'
import type { MouseStyle } from './desk-styles'
import { plane, slab } from './keyboard'
import type { AvatarPose, Transform3, Vec2, Vec3 } from './types'

/** The hand's frame on the pad. It carries the paw too, so it holds no shape of the body: a trackball takes only
 * a share of the hand motion and turns its ball with the rest. */
export function mouseFrame(q: AvatarPose, mouse: MouseStyle): Transform3 {
  const spin = rotate(0.04, 0, 0.21 + q.bank * mouse.travel)
  const pivot: Vec3 = [227 + q.mouseX * mouse.travel, 4 + q.mouseY * mouse.travel, 0]
  return (p) => plane(add(pivot, spin(p)))
}

/** Where the mouse body stands, in mat coordinates: the hand's pivot, moved sideways for a rolled shell, which leans
 * off its pivot. The mat shader centres the contact shadow there; the gaming mouse is not rolled and stays put. */
export function mouseFoot(q: AvatarPose, mouse: MouseStyle): Vec2 {
  return [-285 + q.mouseX * mouse.travel + 40 * mouse.size[2] * sin(mouse.roll), 4 + q.mouseY * mouse.travel]
}

// Size, then the turn about the long axis with the low edge back on the pad.
function bodyFrame(frame: Transform3, mouse: MouseStyle): Transform3 {
  const [sx, sy, sz] = mouse.size
  // The gaming mouse is drawn untouched: a scale of 1 or turn of 0 would flip the sign of zero coordinates.
  if (sx === 1 && sy === 1 && sz === 1 && !mouse.roll) return frame
  const turn = rotate(mouse.roll, 0, 0)
  const rest = 70 * sx * abs(sin(mouse.roll))
  return ([x, y, z]) => {
    const p = turn([x * sx, y * sy, z * sz])
    return frame([p[0], p[1], p[2] + rest])
  }
}

function renderMouse(m: Mesh, q: AvatarPose, mouse: MouseStyle): void {
  const xf = bodyFrame(mouseFrame(q, mouse), mouse)
  const shell = (u: number, v: number, d = 0): Vec3 => {
    const plan = profile(mouse.plan, v)
    const y = plan[0] ?? 0
    const w = plan[1] ?? 0
    const h = plan[2] ?? 0
    const a = (u - 0.5) * tau
    return [(w + d) * sin(a), y, 5 + (h + d - 5) * (0.5 + 0.5 * cos(a)) ** 0.56]
  }
  const [grip, top] = mouse.shell
  m.grid(36, 24, (u, v) => m.point(xf(shell(u, v)), [u * 80, v * 56], u > 0.26 && u < 0.74 ? top : grip))
  const { seams, rails, wheel } = mouse
  for (const s of [-1, 1]) {
    if (seams) {
      for (const offset of [0, 0.018]) {
        m.tube((t) => xf(shell(0.5 + s * (seams.at + offset + 0.012 * sin(t * PI)), 0.09 + 0.88 * t, 5)),
          offset ? 1.5 : 3.3, offset ? seams.edge : s > 0 ? seams.right : seams.left, 24)
      }
    }
    m.grid(16, 16, (u, v) => {
      const p = shell(0.5 + s * (0.009 + 0.178 * u), 0.404 + 0.572 * v, 3)
      p[2] += 4 * (1 - u) + 3 * sin(v * PI) - (s > 0 ? 4 * q.click : 0) - 3 * u ** 6
      m.point(xf(p), [u, v], s > 0 ? mouse.buttons[1] : mouse.buttons[0])
    }, s < 0)
    if (rails) for (const side of [0, 1]) m.tube((t) => xf([s * (66 - side * 1.5), -4 + 36 * t, 38 + side * 6 - 6 * t]), 2, rails, 8, 5)
  }
  if (wheel) {
    m.oval([0, 61, 54], [14, 31, 9], wheel.housing, xf, 8)
    m.grid(24, 8, (u, v) => {
      const a = u * tau
      const r = 20 + 1.1 * cos(18 * a)
      m.point(xf([16 * v - 8, 61 + r * sin(a), 53 + r * cos(a)]), [u, v], v < 0.14 || v > 0.86 ? wheel.rim : wheel.tread)
    })
    for (let i = 0; wheel.ribs && i < 9; i += 1) {
      const a = (i - 4) * PI / 9
      m.tube((u) => xf([12 * u - 6, 61 + 21 * sin(a), 53 + 21 * cos(a)]), 1.3, wheel.ribs, 1, 5)
    }
  }
  if (mouse.nose) m.tube((t) => xf([-50 + 100 * t, 112 - 5 * (2 * t - 1) ** 2, 17]), 3.3, mouse.nose)
  // Round both sides and both ends, a little below the widest line.
  if (mouse.ring) m.tube((t) => xf(shell(t < 0.5 ? 0.79 : 0.21, t < 0.5 ? 2 * t : 2 - 2 * t, 1.5)), 3, mouse.ring, 48)
  // The cord leaves the nose toward the screen and lies flat on the mat.
  if (mouse.cord) m.tube((t) => xf([6 * sin(t * 5), 100 + 150 * t, 14 * (1 - t) ** 2 + 3]), 3, mouse.cord, 16, 5)
}

// A cradle with a ball on top and two buttons in front; the ball turns with the hand motion the cradle keeps.
function renderTrackball(m: Mesh, q: AvatarPose, mouse: MouseStyle): void {
  const xf = mouseFrame(q, mouse)
  const [cradle, ball] = mouse.shell
  const { housing, tread, rim } = mouse.wheel ?? { housing: cradle, tread: cradle, rim: cradle }
  slab(m, xf, 66, 92, 34, [[4, 0], [0, 10], [0, 22], [6, 30], [18, 34], [65.9, 34]], cradle, 24)
  const center: Vec3 = [0, -14, 44]
  const roll = rotate(q.mouseX * 0.03, q.mouseY * 0.03, 0)
  m.grid(32, 16, (u, v) => {
    const a = u * tau
    const t = PI * (v - 0.5)
    const d: Vec3 = [sin(a) * cos(t), sin(t), cos(a) * cos(t)]
    const [x, y, z] = roll(d)
    const speck = sin(7 * x + 1) * sin(7 * y + 2) * sin(7 * z) > 0.3
    m.point(xf(add(center, scale(d, 40))), [u, v], speck ? tread : ball)
  })
  m.tube((t) => xf([43 * sin(t * tau), -14 + 43 * cos(t * tau), 35]), 2.6, rim, 32, 5)
  for (const s of [-1, 1]) {
    const press = s > 0 ? 3 * q.click : 0
    slab(m, ([x, y, z]) => xf([x + s * 31, y + 64, z]), 27, 17, 8, [[0, 31], [0, 33], [2, 37 - press], [16.9, 37 - press]],
      s > 0 ? mouse.buttons[1] : mouse.buttons[0], 16)
  }
  m.oval([0, 64, 36], [3, 12, 3], housing, xf, 6)
}

export function pointer(m: Mesh, q: AvatarPose, mouse: MouseStyle): void {
  if (mouse.kind === 'trackball') renderTrackball(m, q, mouse)
  else renderMouse(m, q, mouse)
}
