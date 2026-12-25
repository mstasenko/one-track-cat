export type UnknownRecord = Record<string, unknown>

export function record(value: unknown, label: string): UnknownRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`)
  return value as UnknownRecord
}

export function text(value: unknown, label: string, maximumLength = 4096): string {
  if (typeof value !== 'string' || !value || value.length > maximumLength) {
    throw new Error(`${label} must be a non-empty string`)
  }
  return value
}

export function identifier(value: unknown, label: string): string {
  const id = text(value, label, 128)
  if (!/^[A-Za-z0-9._-]+$/.test(id)) throw new Error(`${label} contains unsafe characters`)
  return id
}

export function number(value: unknown, label: string, minimum = 0, maximum = 1e9): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) {
    throw new Error(`${label} is outside its allowed range`)
  }
  return value
}

// Timeline times are floating-point sums in the renderer (2/30 + 1 + (63.4 - 2/30) is below 63.4 + 1), so a valid edit can
// pass its bound by a rounding tail. Accept the tail and return the clamped value, or saving and exporting fail.
export const timeTolerance = 0.0001

export function timeNumber(value: unknown, label: string, minimum: number, maximum: number): number {
  return Math.min(number(value, label, minimum, maximum + timeTolerance), maximum)
}

export function boolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`${label} must be true or false`)
  return value
}

export function oneOf<T extends string>(value: unknown, values: readonly T[], label: string): T {
  if (typeof value !== 'string' || !values.includes(value as T)) throw new Error(`${label} is not supported`)
  return value as T
}

export function validateUniqueIds(items: readonly { id: string }[], label: string): void {
  const ids = new Set(items.map((item) => item.id))
  if (ids.size !== items.length) throw new Error(`${label} IDs must be unique`)
}

export function parseOptionalMediaColorMetadata(input: UnknownRecord): {
  pixFmt?: string
  bitDepth?: number
  colorTransfer?: string
  colorPrimaries?: string
  colorSpace?: string
  colorRange?: string
} {
  const optionalText = (key: string, label: string): Record<string, string> =>
    input[key] === undefined ? {} : { [key]: text(input[key], label, 64) }
  const bitDepth = input.bitDepth === undefined ? undefined : number(input.bitDepth, 'Bit depth', 8, 16)
  if (bitDepth !== undefined && !Number.isInteger(bitDepth)) throw new Error('Bit depth must be an integer')
  return {
    ...optionalText('pixFmt', 'Pixel format'),
    ...(bitDepth === undefined ? {} : { bitDepth }),
    ...optionalText('colorTransfer', 'Color transfer'),
    ...optionalText('colorPrimaries', 'Color primaries'),
    ...optionalText('colorSpace', 'Color space'),
    ...optionalText('colorRange', 'Color range')
  }
}

export function validateOptionalBitmapDimensions(bitmap: UnknownRecord, canvas: { width: number; height: number }): void {
  if (bitmap.width !== undefined) {
    const w = number(bitmap.width, 'Rendered text width', 1, canvas.width * 4)
    if (!Number.isInteger(w)) throw new Error('Rendered text width must be an integer')
  }
  if (bitmap.height !== undefined) {
    const h = number(bitmap.height, 'Rendered text height', 1, canvas.height * 4)
    if (!Number.isInteger(h)) throw new Error('Rendered text height must be an integer')
  }
}

/** v0.4.2 saved odd canvases (a 1365x767 screen recording) and export takes only even ones, so a saved project and its
 * undo and redo steps open on the next even size. Export validation stays strict. */
export function evenSavedCanvas(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value
  const canvas = value as UnknownRecord
  const even = (side: unknown): unknown => Number.isInteger(side) && (side as number) % 2 === 1 ? (side as number) + 1 : side
  return { ...canvas, width: even(canvas.width), height: even(canvas.height) }
}
