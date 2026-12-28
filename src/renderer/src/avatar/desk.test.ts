import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { avatarDesks, defaultAvatarSettings } from '@shared/avatar-types'
import { sculpt } from './character'
import { paws, peripherals } from './desk'
import { deskStyle, deskStyles } from './desk-styles'
import { react } from './direction'
import { dynamicKeys, tilt } from './keyboard'
import { Mesh } from './mesh'
import { mouseFoot, pointer } from './pointer'
import { neutralPose } from './profiles'
import { sceneProjectedBounds } from './stage-view'
import { THUMBNAIL_MARGIN, THUMBNAIL_SIZE, thumbnailPose } from './thumbnail'
import type { AvatarPose, Vec3 } from './types'
import { flatCat } from '../../../../tests/avatar-cats'
import { sculptSuite } from '../../../../tests/sculpt-suite'

// Golden record of every desk style with the cat at rest and mid-typing. A refactor of the desk code must leave
// the shipped rows byte-identical; a deliberate look change regenerates the file with `vitest -u`.

const typing: Partial<AvatarPose> = { mouseX: 15, mouseY: -10, bank: 0.1, click: 0.6, key: 2, nextKey: 3, reach: 0.4, press: 0.8, lift: 0.2, time: 1.5 }
const covering: Partial<AvatarPose> = { yaw: 25, key: 1, press: 0.3, coverMouth: 0.7, time: 3 }

function digest(m: Mesh): string {
  const h = createHash('sha256')
  h.update(new Uint8Array(m.vertices.buffer, 0, m.n * 16 * 4))
  h.update(new Uint8Array(m.indices.buffer, 0, m.count * 4))
  h.update(`${m.fur}/${m.opaque}/${m.count}/${m.staticDeskSplit}`)
  h.update(new Uint8Array(m.occluders.buffer))
  return h.digest('hex').slice(0, 24)
}

function shot(desk: AvatarPose['desk'], pose: Partial<AvatarPose>, skipStaticDesk = false): string {
  const m = new Mesh()
  m.detail = 0.42
  m.skipStaticDesk = skipStaticDesk
  sculpt(m, flatCat(), { ...pose, desk })
  return `${m.n} v ${m.count / 3} t ${digest(m)}`
}

describe('desk styles', () => {
  it('keep their geometry', async () => {
    const rows = avatarDesks.map((desk) => ({
      desk, typing: shot(desk, typing), covering: shot(desk, covering), split: shot(desk, typing, true)
    }))
    await expect(JSON.stringify(rows, null, 1) + '\n').toMatchFileSnapshot('./desk-golden.json')
  }, 60_000)
})

const styles = Object.keys(deskStyles) as (keyof typeof deskStyles)[]
const depth = Math.sqrt(1 - tilt * tilt)
// World point back to the pad frame (across, toward the screen, up) of keyboard.ts plane().
const onPad = ([x, y, z]: Vec3): Vec3 => [x, (y - 868) * tilt + (z - 321) * depth, (z - 321) * tilt - (y - 868) * depth]
const points = (m: Mesh): Vec3[] => Array.from({ length: m.n }, (_, i) => {
  const k = i * 16
  return onPad([m.vertices[k] ?? 0, m.vertices[k + 1] ?? 0, m.vertices[k + 2] ?? 0])
})
const centre = (p: Vec3[]): Vec3 => [0, 1, 2].map((i) => p.reduce((a, v) => a + (v[i] ?? 0), 0) / p.length) as Vec3
const at = ([x, y, z]: Vec3): Vec3 => [512 + x, y, z]

// The pads of the typing paw (toe lobes, fur length 5.6) and the palm of the mouse paw (7), in pad coordinates.
function pawPads(q: AvatarPose): { toes: Vec3[]; palm: Vec3[] } {
  const toes: Vec3[] = []
  const palm: Vec3[] = []
  paws(new Mesh(), q, at, (p, u, _v, len) => {
    if (len === 5.6 && u > 512) toes.push(onPad(p))
    if (len === 7 && u < 512) palm.push(onPad(p))
  }, at)
  return { toes, palm }
}

describe('raised desk paws', sculptSuite, () => {
  const cinema = { ...neutralPose, ...thumbnailPose({ ...defaultAvatarSettings, desk: 'gaming' }, 'cinema') }
  const shrug = (time: number): AvatarPose => ({
    ...neutralPose, ...react({ time }, time, { kind: 'sixSeven', time: 0, peak: 0.36, end: 1.85, source: 'word' })
  })
  const poses = [
    { name: 'cinema', pose: cinema, left: true, right: true },
    { name: 'sixSeven left', pose: shrug(0.48), left: true, right: false },
    { name: 'sixSeven right', pose: shrug(0.67), left: false, right: true }
  ]

  it.each(poses)('$name combs a band of longer fur across the raised inner shoulder', ({ pose, left, right }) => {
    const count: [number, number] = [0, 0]
    paws(new Mesh(), pose, at, ([x, , z], _u, _v, len, [dx, dy], shade = 1) => {
      // Sample the join in front of the chest, behind the palm. The tips should point down and in toward the bib.
      if (Math.abs(x - 512) > 215 || z < 100 || z > 280) return
      if (len > 12 && dx * (x - 512) < 0 && dy > 0 && shade > 1) count[x < 512 ? 0 : 1]++
    }, at)
    for (const [i, raised] of [left, right].entries()) {
      if (raised) expect(count[i]).toBeGreaterThan(40)
      else expect(count[i]).toBe(0)
    }
  })

  it.each(poses)('$name fits the full-detail buffers and frame including fur tips', ({ pose }) => {
    const m = new Mesh()
    m.detail = 1
    sculpt(m, flatCat(), pose)
    expect(m.n * 16).toBeLessThanOrEqual(m.vertices.length)
    expect(m.count).toBeLessThanOrEqual(m.indices.length)
    expect(m.indices.subarray(0, m.count).every(i => i < m.n)).toBe(true)
    expect(m.vertices.subarray(0, m.n * 16).every(Number.isFinite)).toBe(true)
    const b = sceneProjectedBounds(m, pose)
    const cx = m.frame[16] ?? 512, cy = m.frame[17] ?? 512, zoom = m.frame[18] ?? 1
    const margin = pose.thumbnailFrame ? THUMBNAIL_MARGIN : 0
    const radius = Math.max(cx - b.minX, b.maxX - cx, cy - b.minY, b.maxY - cy)
    expect(radius * zoom).toBeLessThanOrEqual(THUMBNAIL_SIZE / 2 - margin + 0.5)
  })

  it('keeps a raised inward-waving right forearm clear of the winter scarf tail', () => {
    for (const key of [0, 1, 2, 3]) {
      const pose: AvatarPose = { ...neutralPose, desk: 'gaming', neckwear: 'scarf', key, pawR: 1, pawWave: 1, time: 0.7 }
      const full = new Mesh()
      full.detail = 0.5
      sculpt(full, flatCat(), pose)
      const tail: Vec3[] = []
      for (let i = 0; i < full.n; i += 1) {
        const k = i * 16
        const id = full.vertices[k + 11]
        const x = full.vertices[k] ?? 0, y = full.vertices[k + 1] ?? 0, z = full.vertices[k + 2] ?? 0
        if ((id === 14 || id === 12 || id === 6) && y > 605 && x > 560 && z > 140) tail.push([x, y, z])
      }
      expect(tail.length).toBeGreaterThan(100)
      let minDist = Infinity
      paws(new Mesh(), pose, at, ([ax, ay, az]) => {
        if (ax <= 512) return
        for (const [sx, sy, sz] of tail) {
          const d = Math.hypot(ax - sx, ay - sy, az - sz)
          if (d < minDist) minDist = d
        }
      }, at)
      expect(minDist).toBeGreaterThan(6)
    }
  })
})

describe('every desk style', () => {
  it('draws the gaming desk for a style this version does not know, and nothing for none', () => {
    expect(deskStyle('hologram' as AvatarPose['desk'])).toBe(deskStyles.gaming)
    expect(deskStyle('constructor' as AvatarPose['desk'])).toBe(deskStyles.gaming)
    expect(deskStyle('retro')).toBe(deskStyles.retro)
    expect(deskStyle('none')).toBeUndefined()
  })

  it('stays within the gaming desk triangle count', () => {
    const triangles = (desk: AvatarPose['desk']): number => {
      const m = new Mesh()
      m.detail = 0.42
      peripherals(m, { ...neutralPose, ...typing, desk })
      return m.count / 3
    }
    const budget = triangles('gaming')
    for (const desk of styles) expect(triangles(desk), desk).toBeLessThanOrEqual(budget)
  })

  it.each(styles)('%s centres the mat contact shadow across the mouse body', (desk) => {
    for (const [mouseX, mouseY] of [[0, 0], [30, -15], [-30, 15]] as const) {
      const q: AvatarPose = { ...neutralPose, desk, mouseX, mouseY }
      const body = new Mesh()
      pointer(body, q, deskStyles[desk].mouse)
      // Across the pad, where a rolled shell leans: the middle of the footprint, as the vertex mean leans toward the
      // dense wheel and seams (along the pad a cord runs off toward the screen).
      const across = points(body).map((p) => p[0] - 512)
      const [fx] = mouseFoot(q, deskStyles[desk].mouse)
      expect(Math.abs((Math.min(...across) + Math.max(...across)) / 2 - fx), `${desk} ${mouseX}`).toBeLessThan(12)
    }
  })

  // The desk-click motion rows (motion-reactions.ts) answer the controller's click, which no style gates: each
  // style must show that click as a pressed button under the palm.
  it.each(styles)('%s presses a mouse button on a click', (desk) => {
    const q: AvatarPose = { ...neutralPose, desk }
    const up = new Mesh()
    const down = new Mesh()
    pointer(up, { ...q, click: 0 }, deskStyles[desk].mouse)
    pointer(down, { ...q, click: 1 }, deskStyles[desk].mouse)
    const before = points(up)
    const drop = Math.max(...points(down).map((p, i) => (before[i]?.[2] ?? 0) - p[2]))
    expect(drop, desk).toBeGreaterThan(1.5)
  })

  it.each(styles)('%s puts the typing pads on the pressed key and the palm on the mouse', (desk) => {
    for (const key of [0, 1, 2, 3]) {
      const q: AvatarPose = { ...neutralPose, desk, key, nextKey: key, press: 1 }
      const up = new Mesh()
      const down = new Mesh()
      dynamicKeys(up, deskStyles[desk], { ...q, press: 0 })
      dynamicKeys(down, deskStyles[desk], q)
      const before = points(up)
      // The pressed cap is what moved down; the pads rest on its top and over its middle.
      const cap = points(down).filter((p, i) => p[2] < (before[i]?.[2] ?? 0) - 0.5)
      expect(cap.length, `${desk} ${key}`).toBeGreaterThan(50)
      const top = Math.max(...cap.map((p) => p[2]))
      const { toes, palm } = pawPads(q)
      const low = Math.min(...toes.map((p) => p[2]))
      expect(low - top, `${desk} ${key} pad height`).toBeGreaterThan(-6)
      expect(low - top, `${desk} ${key} pad height`).toBeLessThan(8)
      const [cx, cy] = centre(cap)
      const [tx, ty] = centre(toes)
      expect(Math.hypot(tx - cx, ty - cy), `${desk} ${key} pad over key`).toBeLessThan(30)

      const body = new Mesh()
      pointer(body, q, deskStyles[desk].mouse)
      const [px, py] = centre(palm)
      const under = points(body).filter((p) => Math.hypot(p[0] - px, p[1] - py) < 30)
      expect(under.length, `${desk} mouse under the palm`).toBeGreaterThan(10)
      const gap = Math.min(...palm.map((p) => p[2])) - Math.max(...under.map((p) => p[2]))
      expect(gap, `${desk} palm height`).toBeGreaterThan(-8)
      expect(gap, `${desk} palm height`).toBeLessThan(10)
    }
  })
})
