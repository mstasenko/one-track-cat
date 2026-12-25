import { spawnSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import { extname, join, relative, resolve } from 'node:path'
import ts from 'typescript'

const root = process.cwd()
const maximumLines = 500
const maximumLineLength = 160
const maximumCrap = 30
const color = process.env.FORCE_COLOR !== '0' && !('NO_COLOR' in process.env)
const passed = color ? '\x1b[32m✓\x1b[0m' : '✓'
const failed = color ? '\x1b[31m✗\x1b[0m' : '✗'
const sourceExtensions = new Set(['.ts', '.tsx', '.js', '.mjs', '.css', '.html', '.py', '.cpp', '.hpp', '.h', '.cl'])
const codeExtensions = new Set(['.ts', '.tsx', '.js', '.mjs'])

async function filesBelow(directory) {
  const output = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) output.push(...await filesBelow(path))
    else if (sourceExtensions.has(extname(entry.name))) output.push(path)
  }
  return output
}

function functionName(node, sourceFile) {
  if (node.name?.getText) return node.name.getText(sourceFile)
  if (ts.isVariableDeclaration(node.parent)) return node.parent.name.getText(sourceFile)
  if (ts.isPropertyAssignment(node.parent)) return node.parent.name.getText(sourceFile)
  return '<anonymous>'
}

function complexityOf(node) {
  let complexity = 1
  const visit = (child) => {
    if (child !== node && ts.isFunctionLike(child)) return
    if (
      ts.isIfStatement(child)
      || ts.isForStatement(child)
      || ts.isForInStatement(child)
      || ts.isForOfStatement(child)
      || ts.isWhileStatement(child)
      || ts.isDoStatement(child)
      || ts.isCatchClause(child)
      || ts.isConditionalExpression(child)
      || (ts.isCaseClause(child) && child.parent.clauses[0] !== child)
      || (ts.isBinaryExpression(child) && ['&&', '||', '??'].includes(child.operatorToken.getText()))
    ) complexity += 1
    ts.forEachChild(child, visit)
  }
  ts.forEachChild(node, visit)
  return complexity
}

// CRAP uses the share of a function's own statements that ran, not whether it was entered. Every statement and
// function entry of the report belongs to the innermost function whose source range holds its start offset: owning by
// line would credit a never-called one-line callback with its caller's statement beside it. A function the report saw
// called zero times has 0 % coverage whatever maps to it, and one the report does not know at all has 0 % too.
function coverageOf(functions, sourceFile, coverage) {
  if (!coverage) return functions.map(() => 0)
  const lineStarts = sourceFile.getLineStarts()
  const offset = ({ line, column }) => (lineStarts[line - 1] ?? Infinity) + (column ?? 0)
  const counts = new Map(functions.map((fn) => [fn, { statements: 0, ran: 0, calls: undefined }]))
  // Pre-order: of the functions that hold a position, the innermost one comes last.
  const owner = (position) => counts.get(functions.findLast(({ start, end }) => start <= position && position < end))
  for (const [id, item] of Object.entries(coverage.statementMap ?? {})) {
    const own = owner(offset(item.start))
    if (!own) continue
    own.statements += 1
    if (coverage.s[id] > 0) own.ran += 1
  }
  for (const [id, item] of Object.entries(coverage.fnMap ?? {})) {
    const own = owner(offset(item.loc.start))
    if (own) own.calls = (own.calls ?? 0) + (coverage.f[id] ?? 0)
  }
  return functions.map((fn) => {
    const { statements, ran, calls } = counts.get(fn)
    if (calls === 0) return 0
    if (statements) return ran / statements
    return calls > 0 ? 1 : 0
  })
}

function functionsIn(path, text, coverage) {
  const kind = path.endsWith('x') ? ts.ScriptKind.TSX : path.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS
  const sourceFile = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, kind)
  const functions = []
  const visit = (node) => {
    if (ts.isFunctionLike(node) && node.body) functions.push({ node, start: node.getStart(sourceFile), end: node.end })
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  const covered = coverageOf(functions, sourceFile, coverage)
  return functions.map(({ node, start }, index) => {
    const complexity = complexityOf(node)
    return {
      name: functionName(node, sourceFile),
      line: sourceFile.getLineAndCharacterOfPosition(start).line + 1,
      complexity,
      coverage: covered[index] * 100,
      crap: complexity ** 2 * (1 - covered[index]) ** 3 + complexity
    }
  })
}

async function readJson(path, fallback) {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if (error?.code === 'ENOENT') return fallback
    throw error
  }
}

const appFiles = await filesBelow(resolve(root, 'src'))
const sourceFiles = [
  ...appFiles,
  ...await filesBelow(resolve(root, 'scripts')),
  ...await filesBelow(resolve(root, 'tests')),
  ...await filesBelow(resolve(root, 'native'))
]
// Files that were over a limit when it came in are listed with their counts. An entry must match the file exactly,
// so a listed file cannot grow and the list only shrinks. Generated files say so on their first line and are skipped.
const baseline = await readJson(resolve(root, 'scripts/quality-baseline.json'), {})
const sizes = []
for (const path of sourceFiles) {
  const text = await readFile(path, 'utf8')
  if (/Generated by .*do not edit/i.test(text.split('\n', 1)[0])) continue
  // A final newline ends the last line; it does not start another one.
  const lines = text.split(/\r?\n/).slice(0, text.endsWith('\n') ? -1 : undefined)
  sizes.push({ path: relative(root, path), lines: lines.length, long: lines.filter((line) => line.length > maximumLineLength).length })
}

// Text after the count, or undefined when the file keeps the limit and its baseline entry, if any, is exact.
function limitProblem(count, listed, limit) {
  if (listed === undefined) return count > limit ? '' : undefined
  if (count > listed) return `, baseline ${listed}`
  if (count <= limit) return '; remove it from the baseline'
  return count < listed ? `; lower its baseline from ${listed}` : undefined
}

function overLimit(key, unit, limit) {
  const allowed = baseline[key] ?? {}
  const problems = []
  for (const { path, [key]: count } of sizes) {
    const problem = limitProblem(count, allowed[path], limit)
    if (problem !== undefined) problems.push(`${path}: ${count} ${unit}${problem}`)
  }
  const found = new Set(sizes.map(({ path }) => path))
  for (const path of Object.keys(allowed)) if (!found.has(path)) problems.push(`${path}: in the baseline but not found`)
  return problems
}

// The baseline only shrinks: against the baseline at the merge base with main, no entry may be added or raised. On
// main itself (the merge base is HEAD) the reference is HEAD's first parent, so a commit or merge that raised it fails
// there. A rename git detects keeps the old path's entry. CI checks out pull requests and tags with origin/main only.
// Without a work tree, a main branch or that commit (an archive, a shallow clone) the check is skipped. Returns the
// problems, or undefined when skipped.
function baselineRaises() {
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
    return result.status === 0 ? result.stdout : undefined
  }
  const top = git('rev-parse', '--show-toplevel')?.trim()
  if (!top || realpathSync(top) !== realpathSync(root)) return undefined
  const head = git('rev-parse', '--verify', '-q', 'HEAD')?.trim()
  const base = (git('merge-base', 'HEAD', 'main') ?? git('merge-base', 'HEAD', 'origin/main'))?.trim()
  const reference = base === head ? git('rev-parse', '--verify', '-q', 'HEAD^')?.trim() : base
  if (!head || !reference) return undefined
  const earlierText = git('show', `${reference}:scripts/quality-baseline.json`)
  // A reference commit that predates the baseline file (e.g. v0.4.2) has nothing to compare against.
  if (earlierText === undefined) return undefined
  const earlier = JSON.parse(earlierText)
  const renamedFrom = new Map()
  const renames = (git('diff', '-M', '--name-status', '-z', '--diff-filter=R', reference) ?? '').split('\0')
  for (let index = 0; index + 2 < renames.length; index += 3) renamedFrom.set(renames[index + 2], renames[index + 1])
  const since = `since ${reference.slice(0, 10)}${base === head ? ' (HEAD^)' : ' (merge base with main)'}`
  const problems = []
  for (const [key, entries] of Object.entries(baseline)) {
    for (const [path, ceiling] of Object.entries(entries)) {
      const before = earlier[key]?.[path] ?? earlier[key]?.[renamedFrom.get(path)]
      if (before === undefined) problems.push(`${key} ${path}: ${ceiling} added ${since}`)
      else if (ceiling > before) problems.push(`${key} ${path}: raised from ${before} to ${ceiling} ${since}`)
    }
  }
  return problems
}

// Missing coverage counts as zero coverage.
const coverageData = await readJson(resolve(root, 'coverage/coverage-final.json'), {})

const metrics = []
for (const path of appFiles.filter((file) => codeExtensions.has(extname(file)) && !/\.(test|spec)\.[^.]+$/.test(file))) {
  const text = await readFile(path, 'utf8')
  const coverage = coverageData[resolve(path)]
  for (const metric of functionsIn(path, text, coverage)) metrics.push({ ...metric, path })
}
// Every function keeps the limit; there is no CRAP baseline to excuse one.
const crapProblems = metrics.filter((item) => item.crap > maximumCrap + Number.EPSILON).toSorted((a, b) => b.crap - a.crap)
  .map((item) => `${relative(root, item.path)}:${item.line} ${item.name}: CRAP ${item.crap.toFixed(2)}, ` +
    `complexity ${item.complexity}, coverage ${item.coverage.toFixed(0)}%`)
if ('crap' in baseline) crapProblems.unshift('scripts/quality-baseline.json: CRAP entries are not accepted; remove "crap"')

// Check action refs locally too: a truncated pin otherwise fails only when publishing finally runs.
const workflowDirectory = resolve(root, '.github/workflows')
const unpinnedActions = []
for (const name of await readdir(workflowDirectory)) {
  if (!/\.ya?ml$/.test(name)) continue
  const text = await readFile(join(workflowDirectory, name), 'utf8')
  for (const [, action] of text.matchAll(/^\s*(?:-\s+)?uses:\s*["']?([^\s"'#]+)/gm)) {
    if (action.startsWith('./') || action.startsWith('docker://')) continue
    if (!/^[^@]+@[a-f0-9]{40}$/.test(action)) unpinnedActions.push(`${name}: ${action}`)
  }
}

const checks = [
  [`Source files are at most ${maximumLines} lines`, overLimit('lines', 'lines', maximumLines)],
  [`Source lines are at most ${maximumLineLength} characters`, overLimit('long', `lines over ${maximumLineLength} characters`, 0)],
  [`Every function has CRAP ≤ ${maximumCrap}`, crapProblems],
  ['GitHub actions use full immutable commit refs', unpinnedActions],
  ['The baseline adds and raises no entry against main', baselineRaises()]
]
process.stdout.write('Maintainability\n')
for (const [title, problems] of checks) {
  if (!problems) {
    process.stdout.write(`  - ${title}: skipped, no git work tree with a main branch here\n`)
    continue
  }
  if (!problems.length) {
    process.stdout.write(`  ${passed} ${title}\n`)
    continue
  }
  process.stderr.write(`  ${failed} ${title}\n`)
  for (const problem of problems) process.stderr.write(`    ${problem}\n`)
}
const failures = checks.filter(([, problems]) => problems?.length).length
const skipped = checks.filter(([, problems]) => !problems).length
if (failures) process.exitCode = 1
process.stdout.write(`Results: ${checks.length - failures - skipped} passed, ${failures} failed, ${skipped} skipped\n`)
