export interface Field {
  w: number
  h: number
  data: Uint8ClampedArray | Uint8Array
  fg: (x: number, y: number) => number
}

const at = (a: ArrayLike<number>, i: number): number => a[i] ?? 0

// Coarse connected background. Never classify a disconnected eye, stripe or
// bib by its similarity to a border colour alone.
export function field(data: Field['data'], w: number, h: number): Field {
  const step = Math.ceil(Math.max(w, h) / 288)
  const cols = Math.ceil(w / step)
  const rows = Math.ceil(h / step)
  const n = rows * cols
  const bins = new Uint16Array(4096)
  const queue = new Uint32Array(n)
  const origin = new Uint16Array(n)
  const mask = new Uint8Array(n).fill(3)
  const offset = (i: number): number => 4 * (i % cols * step + Math.floor(i / cols) * step * w)
  const key = (p: number): number => (at(data, p) >> 4) * 256 + (at(data, p + 1) >> 4) * 16 + (at(data, p + 2) >> 4)
  let tail = 0
  function seed(i: number): void {
    if (mask[i] === 0) return
    mask[i] = 0
    origin[i] = tail
    queue[tail++] = i
    const k = key(offset(i))
    bins[k] = at(bins, k) + 1
  }
  for (let i = 0; i < cols; i++) {
    seed(i)
    seed(n - 1 - i)
  }
  for (let i = 0; i < n; i += cols) {
    seed(i)
    seed(i + cols - 1)
  }
  const common = Math.max(3, tail * 0.008)
  function stepCost(p: number, q: number): number {
    return Math.max(Math.abs(at(data, p) - at(data, q)),
      Math.abs(at(data, p + 1) - at(data, q + 1)), Math.abs(at(data, p + 2) - at(data, q + 2)))
  }
  function visit(i: number, j: number, level: number): void {
    if (mask[j] !== 3) return
    const p = offset(j)
    const limit = at(bins, key(p)) >= common ? 14 : 7
    const root = at(origin, i)
    // Limit drift across smooth lighting gradients into the face.
    if (!level && (stepCost(offset(i), p) > limit || stepCost(offset(at(queue, root)), p) > 23)) return
    origin[j] = root
    mask[j] = level
    queue[tail++] = j
  }
  // A second wave measures distance inside the contour. Each cell enters
  // the FIFO once. Border cells are already occupied, so rows cannot wrap.
  function grow(i: number, level: number): void {
    visit(i, i + 1, level)
    visit(i, i - 1, level)
    visit(i, i + cols, level)
    visit(i, i - cols, level)
  }
  for (let i = 0; i < tail; i++) grow(at(queue, i), 0)
  for (let i = 0; i < tail; i++) {
    const j = at(queue, i)
    if (at(mask, j) < 2) grow(j, at(mask, j) + 1)
  }
  function fg(x: number, y: number): number {
    if (x < 0 || x >= w || y < 0 || y >= h) return 0
    const i = Math.min(cols - 1, Math.round(x / step)) + Math.min(rows - 1, Math.round(y / step)) * cols
    return at(mask, i) / 3 * at(data, (Math.floor(x) + w * Math.floor(y)) * 4 + 3) / 255
  }
  return { data, w, h, fg }
}
