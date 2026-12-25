import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const script = resolve('scripts/quality.mjs')
// Cases call gate() more than once: every tree it made is removed, not only the last.
const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
// Git exports GIT_DIR (and others) to hooks and `rebase -x`: inherited, they would send the temp-repo commands into this repository.
const env = (): NodeJS.ProcessEnv => Object.fromEntries(Object.entries({ ...process.env, NO_COLOR: '1' }).filter(([name]) => !name.startsWith('GIT_')))

function write(root: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), text.replaceAll('<root>', root))
  }
}

function run(root: string): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [script], { cwd: root, encoding: 'utf8', env: env() })
  return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}

function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'otc-quality-'))
  roots.push(root)
  for (const directory of ['src', 'scripts', 'tests', 'native', '.github/workflows']) mkdirSync(join(root, directory), { recursive: true })
  write(root, files)
  return root
}

const gate = (files: Record<string, string>): ReturnType<typeof run> => run(tree(files))

function git(root: string, ...args: string[]): string {
  const options = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null']
  const result = spawnSync('git', [...options, ...args], { cwd: root, encoding: 'utf8', env: env() })
  if (result.status !== 0) throw new Error(result.stderr)
  return result.stdout
}

const lines = (count: number): string => 'const a = 1\n'.repeat(count)

/** A complexity-20 function on lines 1-22 whose 20 statements (lines 2-21) ran `covered` times each, in order. */
function branchy(covered: number[]): Record<string, string> {
  const body = Array.from({ length: 19 }, (_, index) => `  if (a === ${index}) return ${index}\n`).join('')
  const statements = Array.from({ length: 20 }, (_, index) => [index + 2, covered[index] ?? 0] as const)
  const coverage = {
    path: '<root>/src/branchy.ts',
    fnMap: { 0: { name: 'branchy', decl: { start: { line: 1, column: 16 } }, loc: { start: { line: 1 } } } },
    f: { 0: 1 },
    statementMap: Object.fromEntries(statements.map(([line], id) => [id, { start: { line, column: 2 }, end: { line } }])),
    s: Object.fromEntries(statements.map(([, count], id) => [id, count]))
  }
  return {
    'src/branchy.ts': `export function branchy(a: number): number {\n${body}  return -1\n}\n`,
    'coverage/coverage-final.json': JSON.stringify({ '<root>/src/branchy.ts': coverage })
  }
}

/**
 * Builds a temp repository with a branch that adds, raises, lowers and renames baseline entries, and checks the verdicts.
 * Returns the repository with that branch merged into main.
 */
function baselineHistory(): string {
  // Distinct texts, so that git pairs only old.py and new.py as a rename.
  const long = (name: string): string => `${name} = '${'y'.repeat(160)}'\n`
  const listed = (entries: Record<string, number>): Record<string, string> => ({ 'scripts/quality-baseline.json': JSON.stringify({ long: entries }) })
  const root = tree({
    'scripts/a.py': long('a'), 'scripts/old.py': long('old'), 'scripts/shrunk.py': long('s') + long('t'),
    ...listed({ 'scripts/a.py': 1, 'scripts/old.py': 1, 'scripts/shrunk.py': 2 })
  })
  git(root, 'init', '-q', '-b', 'main')
  git(root, 'add', '.')
  git(root, 'commit', '-q', '-m', 'base')
  git(root, 'checkout', '-q', '-b', 'work')
  git(root, 'commit', '-q', '--allow-empty', '-m', 'unchanged')
  expect(run(root).stdout).toContain('✓ The baseline adds and raises no entry against main')
  git(root, 'mv', 'scripts/old.py', 'scripts/new.py')
  write(root, { 'scripts/a.py': long('a') + long('b'), 'scripts/c.py': long('c'), 'scripts/shrunk.py': long('s') })
  write(root, listed({ 'scripts/a.py': 2, 'scripts/c.py': 1, 'scripts/new.py': 1, 'scripts/shrunk.py': 1 }))
  git(root, 'add', '.')
  git(root, 'commit', '-q', '-m', 'work')
  const problems = (result: ReturnType<typeof run>): string[] => result.stderr.split('\n').filter((line) => line.startsWith('    long'))
    .map((line) => line.replace(/ since \w+/, ''))
  const expected = ['    long scripts/a.py: raised from 1 to 2', '    long scripts/c.py: 1 added']
  expect(problems(run(root))).toEqual(expected.map((line) => `${line} (merge base with main)`))
  // Merged into main, the merge base is HEAD: its parent is the reference.
  git(root, 'checkout', '-q', 'main')
  git(root, 'merge', '-q', '--no-ff', '-m', 'merge', 'work')
  expect(problems(run(root))).toEqual(expected.map((line) => `${line} (HEAD^)`))
  return root
}

// Each case starts the gate in a fresh Node process up to three times; a loaded host needs more than the 5 s default.
describe('quality gate', { timeout: 30_000 }, () => {
  it('allows 500 lines and rejects 501', () => {
    expect(gate({ 'src/limit.ts': lines(500) }).status).toBe(0)
    const over = gate({ 'src/over.ts': lines(501) })
    expect(over.status).toBe(1)
    expect(over.stderr).toContain('src/over.ts: 501 lines')
  })

  it('applies the line limits to Python and C++ and keeps baselined files from growing', () => {
    const long = `x = '${'y'.repeat(160)}'\n`
    const result = gate({
      'native/big.cpp': lines(501), 'scripts/long.py': long, 'native/gen.hpp': `// Generated by x.py; do not edit.\n${lines(600)}`,
      'scripts/listed.py': lines(600) + long + long, 'scripts/shrunk.py': lines(10),
      'scripts/quality-baseline.json': JSON.stringify({
        lines: { 'scripts/listed.py': 601, 'scripts/shrunk.py': 600, 'scripts/gone.py': 700 }, long: { 'scripts/listed.py': 1 }
      })
    })
    expect(result.status).toBe(1)
    expect(result.stderr.split('\n').filter((line) => line.startsWith('    ')).sort()).toEqual([
      '    native/big.cpp: 501 lines',
      '    scripts/gone.py: in the baseline but not found',
      '    scripts/listed.py: 2 lines over 160 characters, baseline 1',
      '    scripts/listed.py: 602 lines, baseline 601',
      '    scripts/long.py: 1 lines over 160 characters',
      '    scripts/shrunk.py: 10 lines; remove it from the baseline'
    ])
    const exact = { lines: { 'scripts/listed.py': 602 }, long: { 'scripts/listed.py': 2 } }
    expect(gate({ 'scripts/listed.py': lines(600) + long + long, 'scripts/quality-baseline.json': JSON.stringify(exact) }).status).toBe(0)
    expect(gate({ 'scripts/listed.py': lines(600) + long, 'scripts/quality-baseline.json': JSON.stringify(exact) }).stderr)
      .toContain('scripts/listed.py: 1 lines over 160 characters; lower its baseline from 2')
  })

  it('takes CRAP coverage from the statements that ran, not from entering the function', () => {
    expect(gate(branchy(Array<number>(20).fill(1))).status).toBe(0)
    const partly = gate(branchy([1, 1, 1, 1]))
    expect(partly.status).toBe(1)
    expect(partly.stderr).toContain('src/branchy.ts:1 branchy: CRAP 224.80, complexity 20, coverage 20%')
  })

  it('gives a statement to the innermost function at its offset and a never-called function 0% coverage', () => {
    // The caller's statement ran; the one-line callback beside it never did. Sharing line 2 must not cover it.
    const line = '  return a.filter((x) => x === 1 || x === 2 || x === 3 || x === 4 || x === 5 || x === 6)'
    const body = line.indexOf('x ===')
    const report = (statements: [number, number][]): Record<string, unknown> => ({
      fnMap: {
        0: { name: 'outer', decl: { start: { line: 1, column: 16 } }, loc: { start: { line: 1, column: 45 } } },
        1: { name: '(anonymous_1)', decl: { start: { line: 2, column: 18 } }, loc: { start: { line: 2, column: body } } }
      },
      f: { 0: 1, 1: 0 },
      statementMap: Object.fromEntries(statements.map(([column], id) => [id, { start: { line: 2, column }, end: { line: 2 } }])),
      s: Object.fromEntries(statements.map(([, count], id) => [id, count]))
    })
    const run = (statements: [number, number][]) => gate({
      'src/cb.ts': `export function outer(a: number[]): number[] {\n${line}\n}\n`,
      'coverage/coverage-final.json': JSON.stringify({ '<root>/src/cb.ts': report(statements) })
    })
    const both = run([[2, 1], [body, 0]])
    expect(both.status).toBe(1)
    expect(both.stderr).toContain('src/cb.ts:2 <anonymous>: CRAP 42.00, complexity 6, coverage 0%')
    expect(both.stderr).not.toContain('outer')
    // A report without a statement for the callback body still knows from its call count that it never ran.
    expect(run([[2, 1]]).stderr).toContain('src/cb.ts:2 <anonymous>: CRAP 42.00, complexity 6, coverage 0%')
  })

  it('rejects a CRAP baseline instead of excusing a function by it', () => {
    const listed = gate({ ...branchy([1, 1, 1, 1]), 'scripts/quality-baseline.json': JSON.stringify({ crap: { 'src/branchy.ts:branchy': 300 } }) })
    expect(listed.status).toBe(1)
    expect(listed.stderr).toContain('scripts/quality-baseline.json: CRAP entries are not accepted; remove "crap"')
    expect(listed.stderr).toContain('src/branchy.ts:1 branchy: CRAP 224.80, complexity 20, coverage 20%')
  })

  it('fails a baseline entry added or raised since the merge base with main, keeping a renamed entry', () => {
    baselineHistory()
  })

  it('takes the merge base from origin/main in a detached CI checkout without a main branch', () => {
    // A pull request's CI checkout: its merge commit, detached, with main only as a remote-tracking ref.
    const root = baselineHistory()
    git(root, 'update-ref', 'refs/remotes/origin/main', 'main^')
    git(root, 'checkout', '-q', '--detach', 'main')
    git(root, 'branch', '-q', '-D', 'main', 'work')
    const result = run(root)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('long scripts/a.py: raised from 1 to 2')
  })

  it('keeps the temp repository commands out of a repository named by an exported GIT_DIR', () => {
    const decoy = tree({ 'f.txt': 'x' })
    git(decoy, 'init', '-q', '-b', 'main')
    git(decoy, 'add', '.')
    git(decoy, 'commit', '-q', '-m', 'decoy')
    const state = (): string => git(decoy, 'symbolic-ref', 'HEAD') + git(decoy, 'rev-parse', 'HEAD')
    const before = state()
    process.env.GIT_DIR = join(decoy, '.git')
    try { baselineHistory() } finally { delete process.env.GIT_DIR }
    expect(state()).toBe(before)
  })

  it('skips the baseline history check outside a git work tree', () => {
    expect(gate({}).stdout).toContain('- The baseline adds and raises no entry against main: skipped')
  })

  it('reports an unpinned action in a list item step', () => {
    const result = gate({ '.github/workflows/ci.yml': 'jobs:\n  a:\n    steps:\n      - uses: owner/action@v1\n' })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('ci.yml: owner/action@v1')
  })
})
