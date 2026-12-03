#!/usr/bin/env node
// Fail if SPEC's invariant -> test traceability table names a test that does not exist.
// The table is docs/SPEC.md section 9, "Invariant → test traceability": one row per
// section 9 invariant, one test per row. A Test cell is exactly one of
//   `path::name`  a test in a tracked file: a pytest `def name(` or a jest
//                 `test('name'` / `it('name'` (exact string, any quote)
//   `tools/x.mjs` a tracked CI guard script under tools/
//   (no test)     no automated check; the row says so instead of naming a near miss
// Same shape as check_privacy.mjs: Node only, no deps, `git ls-files`.
// Run: node tools/check_traceability.mjs [--self-test]
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const SPEC = 'docs/SPEC.md'
const HEADING = /^### Invariant .*traceability/
const HEADER = '| Invariant | Test |'
const NO_TEST = '(no test)'

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// The table's rows, as [line number, invariant, test cell]. A changed header fails, so a
// reshaped table cannot silently stop being checked.
function tableRows(text) {
    const lines = text.split('\n')
    const start = lines.findIndex((l) => HEADING.test(l))
    if (start < 0) throw new Error(`${SPEC}: no "### Invariant → test traceability" heading`)
    const head = lines.findIndex((l, i) => i > start && l.startsWith('|'))
    if (head < 0 || lines[head].trim() !== HEADER) {
        throw new Error(`${SPEC}: the traceability table header must be "${HEADER}"`)
    }
    const rows = []
    for (let i = head + 2; i < lines.length && lines[i].startsWith('|'); i++) {
        // Split on unescaped pipes: `\|` is how a cell holds a literal pipe.
        const cells = lines[i].trim().slice(1, -1).split(/(?<!\\)\|/).map((c) => c.trim())
        rows.push([i + 1, ...cells])
    }
    if (!rows.length) throw new Error(`${SPEC}: the traceability table has no rows`)
    return rows
}

// Why one row fails, or null. `files` is the set of tracked paths; `read` returns a
// tracked file's text.
function problem(cells, files, read) {
    if (cells.length !== 2) return `want 2 cells, found ${cells.length}`
    const cell = cells[1]
    if (cell === NO_TEST) return null
    const m = cell.match(/^`([^`]+)`$/)
    if (!m) return `the Test cell is one backticked \`path::name\`, a tools/ script, or ${NO_TEST}`
    const [path, name] = m[1].split('::')
    if (!files.has(path)) return `${path} is not a tracked file`
    if (name === undefined) {
        return path.startsWith('tools/') ? null : `${path} names no test (\`path::name\`)`
    }
    const text = read(path)
    const found = path.endsWith('.py')
        ? new RegExp(`^\\s*(?:async\\s+)?def\\s+${escape(name)}\\s*\\(`, 'm').test(text)
        : new RegExp(`\\b(?:test|it)(?:\\.\\w+)?\\(\\s*(['"\`])${escape(name)}\\1`).test(text)
    return found ? null : `${path} has no test named "${name}"`
}

function check(text, files, read) {
    const rows = tableRows(text)
    const failures = rows.flatMap(([line, ...cells]) => {
        const why = problem(cells, files, read)
        return why ? [`${SPEC}:${line}: ${why}`] : []
    })
    return { rows: rows.length, untested: rows.filter((r) => r[2] === NO_TEST).length, failures }
}

if (process.argv.includes('--self-test')) {
    const fake = new Map([
        ['a/test_x.py', 'def test_real(tmp_path):\n    pass\n'],
        ['a/x.test.ts', "it('does the thing', () => {})\n"],
        ['tools/guard.mjs', ''],
    ])
    const table = (cell) => `### Invariant → test traceability\n\n${HEADER}\n|---|---|\n| x | ${cell} |\n`
    const run = (cell) => check(table(cell), new Set(fake.keys()), (p) => fake.get(p)).failures.length
    const cases = [
        ['`a/test_x.py::test_real`', 0], ['`a/x.test.ts::does the thing`', 0],
        ['`tools/guard.mjs`', 0], [NO_TEST, 0],
        ['`a/test_x.py::test_made_up`', 1], ['`a/x.test.ts::does another thing`', 1],
        ['`a/missing.py::test_real`', 1], ['`a/test_x.py`', 1], ['test_real', 1],
    ]
    const wrong = cases.filter(([cell, want]) => run(cell) !== want)
    if (wrong.length) {
        console.error('check_traceability self-test FAILED:', wrong.map(([c]) => c).join(', '))
        process.exit(1)
    }
    console.log(`check_traceability self-test: ${cases.length} cases pass`)
}

const files = new Set(execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).split('\n'))
const { rows, untested, failures } = check(
    readFileSync(join(root, SPEC), 'utf8'), files, (p) => readFileSync(join(root, p), 'utf8'))
if (failures.length) {
    console.error(failures.join('\n'))
    console.error(`\n${failures.length} traceability row(s) name a test that does not exist. `
        + `Name the real test, or write ${NO_TEST}.`)
    process.exit(1)
}
console.log(`Traceability table: ${rows} rows, every named test exists (${untested} marked ${NO_TEST})`)
