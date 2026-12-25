import { describe, expect, it } from 'vitest'
import { Mesh } from '../mesh'
import { feather, plumage } from './kit'
import type { Vec4 } from '../types'

// The feather finish (shaders.ts, id 37) draws a bright quill line where |uv x| < .065 and gilds the tip where
// uv y + .06 |uv x| passes .88: plumage that is not a quill must keep its uv clear of both.
function clearOfQuillAndGilt(m: Mesh): boolean {
  for (let i = 0; i < m.n; i += 1) {
    const x = Math.abs(m.vertices[i * 16 + 6] ?? 0)
    const y = m.vertices[i * 16 + 7] ?? 0
    if (x < 0.065 || y + 0.06 * x >= 0.88) return false
  }
  return true
}

describe('pet kit plumage', () => {
  const ink: Vec4 = [0.5, 0.5, 0.5, 37]
  it('keeps feather and plumage uv clear of the quill line and the gilt tip', () => {
    const m = new Mesh()
    feather(m, (w, v) => [w, v, 0], [ink, ink], 3)
    expect(clearOfQuillAndGilt(m)).toBe(true)
    plumage(m.clear(), (p) => p, [0, 0, 0], [1, 1, 1], () => ink, 8, 4)
    expect(clearOfQuillAndGilt(m)).toBe(true)
  })
})
