import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { runnerTransitions } from './catalog'
import { fragmentShader } from './glsl'

/** Calls of `name` with their top-level arguments. */
function calls(source: string, name: string): string[][] {
  const found: string[][] = []
  for (const match of source.matchAll(new RegExp(`\\b${name}\\(`, 'g'))) {
    const args: string[] = []
    let depth = 1
    let current = ''
    for (let index = match.index + match[0].length; depth > 0 && index < source.length; index += 1) {
      const char = source.charAt(index)
      depth += char === '(' ? 1 : char === ')' ? -1 : 0
      if (depth === 0 || (char === ',' && depth === 1)) {
        args.push(current.trim())
        current = ''
      } else current += char
    }
    found.push(args)
  }
  return found
}

/** A literal edge, also as vec3(c); undefined for anything computed. */
function constant(edge: string | undefined): number | undefined {
  const value = /^(?:vec[234]\()?(-?\d+(?:\.\d*)?)\)?$/.exec(edge ?? '')?.[1]
  return value === undefined ? undefined : Number(value)
}

/** Whether `edge` is `base - c` for a positive constant c. */
function below(edge: string, base: string): boolean {
  return edge.startsWith(`${base} - `) && (constant(edge.slice(base.length + 3)) ?? 0) > 0
}

/**
 * GLSL ES 3.00 leaves smoothstep with edge0 >= edge1 undefined, and pow lowers to exp2(y * log2(x)) on Intel Mesa: NaN for
 * a negative base. A square is written x * x (sq), so any pow(x, 2) is flagged.
 */
function undefinedBehaviour(source: string): string[] {
  const descending = calls(source, 'smoothstep').filter(([low = '', high = '']) => {
    const [a, b] = [constant(low), constant(high)]
    return (a !== undefined && b !== undefined && a >= b) || below(high, low)
  })
  const squares = calls(source, 'pow').filter(([, exponent]) => /^2(\.0*)?$/.test(exponent ?? ''))
  return [...descending.map((args) => `smoothstep(${args.join(', ')})`), ...squares.map((args) => `pow(${args.join(', ')})`)]
}

describe('transition GLSL portability', () => {
  it('finds descending constant smoothstep edges and pow squares', () => {
    expect(undefinedBehaviour('a = smoothstep(0.1, -0.1, d) + smoothstep(vec3(0.05), vec3(-0.05), v) + pow(x - y, 2.0);'))
      .toEqual(['smoothstep(0.1, -0.1, d)', 'smoothstep(vec3(0.05), vec3(-0.05), v)', 'pow(x - y, 2.0)'])
    expect(undefinedBehaviour('a = smoothstep(grow, grow - 0.12, x) + pow(x, 2.) + pow(y, 2);'))
      .toEqual(['smoothstep(grow, grow - 0.12, x)', 'pow(x, 2.)', 'pow(y, 2)'])
    expect(undefinedBehaviour('a = 1.0 - smoothstep(-0.1, 0.1, d) + smoothstep(t, t + 0.2, p) + smoothstep(g - 0.1, g, x) + pow(r, 1.5) + sq(x);'))
      .toEqual([])
  })

  it('has no undefined smoothstep or pow in any runner entry or the preview shader', () => {
    const shaders = runnerTransitions.flatMap((entry) => [
      [`${entry.id} export`, fragmentShader('export', entry.glsl)], [`${entry.id} preview`, fragmentShader('preview', entry.glsl)]
    ])
    shaders.push(['preview shader', readFileSync('src/renderer/src/components/transition-webgl.ts', 'utf8')])
    expect(shaders.flatMap(([name, source]) => undefinedBehaviour(source ?? '').map((call) => `${name ?? ''}: ${call}`))).toEqual([])
  })
})
