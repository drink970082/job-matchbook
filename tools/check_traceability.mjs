#!/usr/bin/env node
// Fail if SPEC's invariant -> test traceability table names a test that does not exist.
// The table is docs/SPEC.md section 9, "Invariant → test traceability": one row per
// section 9 invariant, one test per row. A Test cell is exactly one of
//   `path::name`  a test that runs, in a tracked file: a pytest `def name(` with no
//                 `@pytest.mark.skip` decorator, or a jest `test('name'` / `it('name'`
//                 (exact string, any quote; test.skip, it.skip, xit and test.todo do not count)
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
    const found = path.endsWith('.py') ? pytestRuns(text, name)
        // Plain test( / it( only: no modifier, so .skip, .todo and xit never match.
        // ponytail: a describe.skip around a test is not seen; read the block if that appears.
        : new RegExp(`(?<![.\\w])(?:test|it)\\(\\s*(['"\`])${escape(name)}\\1`).test(text)
    return found ? null : `${path} has no running test named "${name}"`
}

// The pytest function exists and no decorator directly above it is @pytest.mark.skip
// (skipif is a condition, so it counts as running).
// ponytail: a module-level `pytestmark = pytest.mark.skip` is not seen.
function pytestRuns(text, name) {
    const lines = text.split('\n')
    const at = lines.findIndex((l) => new RegExp(`^\\s*(?:async\\s+)?def\\s+${escape(name)}\\s*\\(`).test(l))
    if (at < 0) return false
    for (let i = at - 1; i >= 0 && /^\s*@/.test(lines[i]); i--) {
        if (/^\s*@pytest\.mark\.skip\b(?!if)/.test(lines[i])) return false
    }
    return true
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
        ['a/test_x.py', 'def test_real(tmp_path):\n    pass\n'
            + '@pytest.mark.skip(reason="x")\ndef test_skipped():\n    pass\n'
            + '@pytest.mark.skipif(True, reason="x")\n@pytest.mark.slow\ndef test_conditional():\n    pass\n'
            + '@pytest.mark.slow\n@pytest.mark.skip\ndef test_skipped_under_another():\n    pass\n'],
        ['a/x.test.ts', "it('does the thing', () => {})\ntest.skip('skipped one', () => {})\n"
            + "it.skip('skipped two', () => {})\nxit('skipped three', () => {})\ntest.todo('todo one')\n"],
        ['tools/guard.mjs', ''],
    ])
    const table = (cell) => `### Invariant → test traceability\n\n${HEADER}\n|---|---|\n| x | ${cell} |\n`
    const run = (cell) => check(table(cell), new Set(fake.keys()), (p) => fake.get(p)).failures.length
    const cases = [
        ['`a/test_x.py::test_real`', 0], ['`a/x.test.ts::does the thing`', 0],
        ['`tools/guard.mjs`', 0], [NO_TEST, 0],
        ['`a/test_x.py::test_made_up`', 1], ['`a/x.test.ts::does another thing`', 1],
        ['`a/missing.py::test_real`', 1], ['`a/test_x.py`', 1], ['test_real', 1],
        ['`a/test_x.py::test_skipped`', 1], ['`a/test_x.py::test_conditional`', 0],
        ['`a/test_x.py::test_skipped_under_another`', 1],
        ['`a/x.test.ts::skipped one`', 1], ['`a/x.test.ts::skipped two`', 1],
        ['`a/x.test.ts::skipped three`', 1], ['`a/x.test.ts::todo one`', 1],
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
