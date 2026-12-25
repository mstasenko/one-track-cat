/**
 * Code rain transition (`coderain`): staggered falling columns of crisp
 * 3x5 procedural phosphor glyphs with blazing white-mint heads and decaying
 * neon-green code trails, revealing the incoming clip behind each column front.
 * Shared across Canvas 2D live preview, CSS SVG column mask, and FFmpeg export.
 */

export interface CodeRainPixelSample {
  /** 0 = outgoing clip A, 1 = incoming clip B. */
  mix: number
  r: number
  g: number
  b: number
  a: number
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0))
}

function codeRainGrid(aspectRatio: number): { cols: number; rows: number } {
  const portrait = Number.isFinite(aspectRatio) && aspectRatio > 0 && aspectRatio < 1
  // Matches exact 4x6 pixel glyph cells on 128x72 (landscape) and 72x128 (portrait).
  return portrait ? { cols: 18, rows: 21 } : { cols: 32, rows: 12 }
}

function columnHeadV(col: number, p: number): number {
  const delay = Math.abs(Math.sin(col * 17.31 + Math.sin(col * 5.73) * 4.1)) * 0.30
  const speed = 1.78 + Math.abs(Math.sin(col * 29.17 + Math.cos(col * 7.11) * 3.7)) * 0.52
  return -0.06 + (p - delay) * speed
}

/** Evaluates one pixel of the code rain transition for Canvas 2D preview. */
export function evalCodeRainPixel(u: number, v: number, progress: number, aspectRatio = 16 / 9): CodeRainPixelSample {
  const p = clamp01(progress)
  const { cols, rows } = codeRainGrid(aspectRatio)
  const col = Math.min(cols - 1, Math.max(0, Math.floor(u * cols)))
  const row = Math.min(rows - 1, Math.max(0, Math.floor(v * rows)))
  const headV = columnHeadV(col, p)
  const entry = clamp01(p / 0.05)
  const tail = clamp01((p - 0.8) / 0.2)
  const mix = v < headV - 0.02 ? entry : tail
  const endFade = clamp01((1 - p) / 0.16)
  if (p <= 0.005 || endFade <= 0.005) return { mix, r: 0, g: 0, b: 0, a: 0 }

  const gx = Math.floor(((u * cols) - col) * 4)
  const gy = Math.floor(((v * rows) - row) * 6)
  const inGlyphBox = gx < 3 && gy < 5
  const tick = Math.floor(p * 16 + col * 1.3 + row * 0.7)
  // Structured pseudo-glyph stroke test inside the 3x5 character cell.
  const glyphBit = inGlyphBox && Math.sin(col * 31.7 + row * 57.3 + tick * 13.1 + gx * 19.3 + gy * 43.7) > -0.05
  const dist = headV - v

  // Blazing white-mint leading character + emerald phosphor glow.
  if (dist >= 0 && dist < 0.088) {
    return glyphBit
      ? { mix, r: 228, g: 255, b: 238, a: 0.98 * endFade }
      : { mix, r: 24, g: 215, b: 86, a: 0.56 * endFade }
  }
  // Decaying neon-green falling code trail with subtle dark curtain for bright footage contrast.
  if (dist >= 0.088 && dist < 0.58) {
    const trail = Math.pow(1 - dist / 0.58, 1.4)
    if (glyphBit) {
      return {
        mix,
        r: Math.round(16 + trail * 68),
        g: 255,
        b: Math.round(52 + trail * 58),
        a: clamp01(trail * 1.05) * endFade
      }
    }
    const curtain = clamp01(1 - dist / 0.30) * 0.48 * endFade
    return curtain > 0.02 ? { mix, r: 2, g: 24, b: 10, a: curtain } : { mix, r: 0, g: 0, b: 0, a: 0 }
  }
  // Faint emerald ghost glyphs teasing just ahead of the falling column head.
  if (dist < 0 && dist > -0.16 && glyphBit) {
    const pre = clamp01(1 + dist / 0.16) * 0.28 * entry * endFade
    return pre > 0.02 ? { mix, r: 12, g: 185, b: 64, a: pre } : { mix, r: 0, g: 0, b: 0, a: 0 }
  }
  return { mix, r: 0, g: 0, b: 0, a: 0 }
}

/** Synchronized column-by-column SVG reveal mask for CSS main-player preview. */
export function codeRainMaskImage(progress: number, aspectRatio = 16 / 9): string {
  const p = clamp01(progress)
  if (p >= 0.96) {
    const full = "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100' preserveAspectRatio='none'><rect width='100' height='100' fill='white'/></svg>"
    return `url("data:image/svg+xml,${encodeURIComponent(full)}")`
  }
  const { cols } = codeRainGrid(aspectRatio)
  const colW = 100 / cols
  const rects: string[] = []
  for (let col = 0; col < cols; col += 1) {
    const h = clamp01(columnHeadV(col, p) - 0.02) * 100
    if (h > 0.2) {
      rects.push(`<rect x='${(col * colW).toFixed(2)}' y='0' width='${(colW + 0.15).toFixed(2)}' height='${h.toFixed(2)}' fill='white'/>`)
    }
  }
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100' preserveAspectRatio='none'>${rects.join('')}</svg>`
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
}

const UX = '((X+0.5)/W)'
const VY = '((Y+0.5)/H)'

function columnExprs(p: string, cols: number): { col: string; headV: string } {
  const col = `min(${cols - 1},floor(${UX}*${cols}))`
  const delay = `(abs(sin(${col}*17.31+sin(${col}*5.73)*4.1))*0.30)`
  const speed = `(1.78+abs(sin(${col}*29.17+cos(${col}*7.11)*3.7))*0.52)`
  const headV = `(-0.06+(${p}-${delay})*${speed})`
  return { col, headV }
}

/** Grayscale reveal mask (0..255) for the staggered code rain column reveal (`alphamerge`). */
export function codeRainMaskLumExpr(p: string, aspectRatio: number): string {
  const { cols } = codeRainGrid(aspectRatio)
  const { headV } = columnExprs(p, cols)
  const entry = `clip(${p}/0.05,0,1)`
  const tail = `clip((${p}-0.80)/0.20,0,1)`
  return `round(255*if(lt(${VY},${headV}-0.02),${entry},${tail}))`
}

/** FFmpeg RGBA `geq` expressions for crisp pixel-art code rain glyphs. */
export function codeRainOverlayExprs(p: string, aspectRatio: number): { r: string; g: string; b: string; a: string } {
  const { cols, rows } = codeRainGrid(aspectRatio)
  const { col, headV } = columnExprs(p, cols)
  const row = `min(${rows - 1},floor(${VY}*${rows}))`
  const gx = `floor((${UX}*${cols}-${col})*4)`
  const gy = `floor((${VY}*${rows}-${row})*6)`
  const tick = `floor(${p}*16+${col}*1.3+${row}*0.7)`
  const glyph = `(lt(${gx},3)*lt(${gy},5)*gt(sin(${col}*31.7+${row}*57.3+${tick}*13.1+${gx}*19.3+${gy}*43.7),-0.05))`
  const dist = `(${headV}-${VY})`
  const endFade = `clip((1-${p})/0.16,0,1)`
  const entry = `clip(${p}/0.05,0,1)`
  const inHead = `(gte(${dist},0)*lt(${dist},0.088))`
  const inTrail = `(gte(${dist},0.088)*lt(${dist},0.58))`
  const inPre = `(lt(${dist},0)*gt(${dist},-0.16))`
  const trail = `pow(clip(1-${dist}/0.58,0,1),1.4)`
  const curtain = `(clip(1-${dist}/0.30,0,1)*0.48)`
  const headAlpha = `clip(if(${glyph},250,143)*${endFade},0,255)`
  const trailAlpha = `clip(if(${glyph},clip(${trail}*1.05,0,1)*255,${curtain}*255)*${endFade},0,255)`
  const preAlpha = `if(${inPre}*${glyph},clip(clip(1+${dist}/0.16,0,1)*72*${entry}*${endFade},0,255),0)`
  return {
    r: `if(${inHead},if(${glyph},228,24),if(${inTrail},if(${glyph},clip(16+${trail}*68,0,255),2),12))`,
    g: `if(${inHead},if(${glyph},255,215),if(${inTrail},if(${glyph},255,24),185))`,
    b: `if(${inHead},if(${glyph},238,86),if(${inTrail},if(${glyph},clip(52+${trail}*58,0,255),10),64))`,
    a: `if(${inHead},${headAlpha},if(${inTrail},${trailAlpha},${preAlpha}))`
  }
}
