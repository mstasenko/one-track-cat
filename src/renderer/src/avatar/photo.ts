import { num, smooth } from './mesh'
import { field, type Field } from './matte'
import { locateEyes } from './landmarks'
import { anatomy } from './morphometry'
import { avg, blend, chroma, frame, hex, iris, leather, light, patch, trimmed, type Face } from './portrait'
import { cleanFace, coats, markings } from './coat'
import type { CatChest, CatProfile, Vec2, Vec3 } from './types'

export { clamp } from './portrait'
export { projectCoat } from './coat'

interface Portrait extends CatProfile { nosePoint?: Vec2 }
interface Image { data: Field['data']; width: number; height: number }

function validate({ data, width: w, height: h }: Image): void {
  if (!Number.isSafeInteger(w) || !Number.isSafeInteger(h) || w < 1 || h < 1 || w * h !== data.length / 4) {
    throw new Error('Expected RGBA pixels for a single portrait')
  }
}

function pinned(f: Field, eyes: CatProfile['eyes']): ReturnType<typeof locateEyes> {
  const [a, b] = eyes
  const inside = ({ x, y }: typeof a): boolean => x >= 0 && y >= 0 && x < f.w && y < f.h
  if (!eyes.every(inside) || b.x - a.x < 8 || Math.abs(b.y - a.y) > b.x - a.x) throw new Error('Invalid eye positions')
  return { found: true, eyes: [{ ...a }, { ...b }], side: 0 }
}

function chest(f: Face, fur: Vec3): CatChest {
  const white: Vec3[] = []
  let sx = 0
  let sy = 0
  let support = 0
  const threshold = Math.max(131, light(fur) + 25)
  const warm = chroma(fur) > 45
  for (let j = 26; j <= 49; j++) {
    for (let i = -9; i <= 9; i++) {
      const u = i / 20
      const v = j / 20
      if (f.fg(u, v) < 0.8) continue
      const c = f.pixel(u, v)
      if (light(c) < threshold || chroma(c) > (warm ? 53 : 25)) continue
      if (Math.abs(i) <= 2) support++
      white.push(c)
      sx += u
      sy += v
    }
  }
  const n = white.length
  // A one-sided bright run reaching out of frame is often the floor.
  if (support < 7 || n < 13 || Math.abs(sx / n) > 0.16 || sy / n > 2.23) return { coverage: 0, offset: [0, 2], color: hex(fur) }
  return { coverage: n / 400, offset: [sx / n, sy / n], color: hex(trimmed(white)) }
}

function pigment(f: Face): { fur: Vec3; cheek: Vec3; stripe: number } {
  const brow = patch(f, 0, -0.408, 0.43, 0.166)
  const temples = [-1, 1].flatMap(s => patch(f, s * 0.558, -0.397, 0.156, 0.096))
  const crown = trimmed([...brow, ...temples])
  const cheeks = [-1, 1].flatMap(s => patch(f, 0.625 * s, 0.361, 0.142, 0.085))
  const cheek = trimmed(cheeks, crown)
  const fur = light(cheek) < 35 ? blend(crown, cheek, 0.67) : crown
  const contrast = avg(brow.map(c => Math.abs(light(c) - light(fur))))
  const stripe = 0.33 * smooth(16, 43, contrast) * smooth(58, 118, light(fur))
  return { fur, cheek, stripe }
}

function throat(f: Face, fur: Vec3): CatChest {
  const bib = chest(f, fur)
  if (bib.coverage || light(fur) > 53) return bib
  // A close crop may show only the white chin of a bicolour coat.
  const chin = patch(f, 0, 0.84, 0.36, 0.095).filter(c => light(c) > 173 && chroma(c) < 36)
  if (chin.length < 9) return bib
  return { coverage: 0.49, color: hex(trimmed(chin)), offset: [0, 1.7] }
}

function analyze(f: Face, eyes: CatProfile['eyes']): Portrait {
  const { fur, cheek, stripe } = pigment(f)
  const nose = leather(f)
  const tile = cleanFace(f, fur, nose)
  const shape = anatomy(f, fur, nose.v)
  const bib = throat(f, fur)
  const cat: Portrait = {
    nosePoint: f.xy(nose.u, nose.v), found: true, eyes, eyeSpan: f.d, side: 0, ...shape, ...iris(f),
    fur: hex(fur), cheek: hex(cheek), nose: hex(nose.color), chest: bib,
    markings: markings(tile, fur)
  }
  coats.set(cat, { tile, body: blend(fur, cheek, 0.28), stripe })
  return cat
}

// Only use a compact silhouette as a weak prior on a failed fit. Measure
// contiguous runs so a raised paw or detached object cannot widen the head.
function narrowPreview(f: Field): number {
  const spans: number[] = []
  for (let j = 7; j <= 19; j++) {
    let run = 0
    let width = 0
    for (let i = 0; i < 80; i++) {
      run = f.fg(i * f.w / 80, j * f.h / 50) > 0.7 ? run + 1 : 0
      width = Math.max(run, width)
    }
    if (width > 5) spans.push(width / 80)
  }
  return spans.length < 9 ? 0 : smooth(0.46, 0.25, avg(spans))
}

// A single visible eye is not evidence for a second one. Keep a procedural
// preview, using only robust foreground swatches, and report the failed fit.
function fallback(f: Field, eyes: CatProfile['eyes']): CatProfile {
  const top: Vec3[] = []
  const middle: Vec3[] = []
  for (let j = 6; j < 31; j++) {
    for (let i = 9; i < 41; i++) {
      const x = Math.floor(f.w * i / 50)
      const y = Math.floor(f.h * j / 50)
      if (f.fg(x, y) < 0.98) continue
      const k = 4 * (y * f.w + x)
      const c: Vec3 = [num(f.data, k), num(f.data, k + 1), num(f.data, k + 2)]
      if (j < 16) top.push(c)
      else middle.push(c)
    }
  }
  const body = trimmed(middle)
  top.sort((a, b) => light(a) - light(b))
  const fur = trimmed(top.slice(0, Math.ceil(top.length * 0.75)), body)
  const { d, xy } = frame(f, eyes)
  const lean = narrowPreview(f)
  const cat: CatProfile = {
    found: false, eyes, eyeSpan: d, faceWidth: d * (2.38 - 0.32 * lean), side: 0, fluff: 0.24 - 0.18 * lean,
    lengthScale: 1.13 - 0.44 * lean, density: 0.93 - 0.18 * lean, earTips: [xy(-1, -1.34), xy(1, -1.34)],
    coat: { coatType: lean > 0.5 ? 'sleek' : 'plush', plushness: 0.62 - 0.44 * lean,
      shagginess: 0, bare: 0, sheen: 0.54 + 0.32 * lean },
    fur: hex(fur), cheek: hex(blend(fur, body, 0.32)), innerEar: hex(fur), nose: '#38292a',
    iris: '#8FA38A', measuredIris: '#8FA38A', markings: markings(undefined, fur),
    chest: { coverage: 0, offset: [0, 2], color: hex(body) },
    shape: { aspect: 1.21 - 0.11 * lean, earHeight: 0.61, earSpread: 2.04, muzzleWidth: 1.04 - 0.11 * lean,
      cheekFullness: 0.5 - 0.26 * lean, taper: 0.5 + 0.27 * lean, earWidth: 1, fold: 0, eyeOpenness: 1 }
  }
  coats.set(cat, { body, stripe: 0 })
  return cat
}

// Pins use sampled image coordinates, left to right as seen on screen.
export function analyzeCatPhoto(image: Image, pins?: CatProfile['eyes']): Portrait {
  validate(image)
  const f = field(image.data, image.width, image.height)
  const { found, eyes } = pins ? pinned(f, pins) : locateEyes(f)
  return found ? analyze(frame(f, eyes), eyes) : fallback(f, eyes)
}

export function photoPixels(img: HTMLImageElement, size = 640): ImageData {
  const c = document.createElement('canvas')
  const k = c.getContext('2d')
  if (!k) throw new Error('2D canvas unavailable for portrait sampling')
  c.width = Math.min(size, img.naturalWidth, Math.ceil(1024 * img.naturalWidth / img.naturalHeight))
  c.height = Math.max(1, Math.round(c.width * img.naturalHeight / img.naturalWidth))
  k.drawImage(img, 0, 0, c.width, c.height)
  return k.getImageData(0, 0, c.width, c.height)
}
