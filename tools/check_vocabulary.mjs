#!/usr/bin/env node
// Fail if a retired word (docs/GLOSSARY.md, "Retired words") appears in a tracked file.
// The glossary's bullets are the word list; this script holds no second copy. A word is
// matched on word boundaries, case-insensitive, in the listed form only ("ranks" is not
// "ranking"). Same shape as check_privacy.mjs: Node only, no deps, `git ls-files`.
// Run: node tools/check_vocabulary.mjs
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const GLOSSARY = 'docs/GLOSSARY.md'

// Files that must be able to name retired things. Add one only with its reason.
const SKIP = new Map([
    ['CHANGELOG.md', 'the record of what was removed and when'],
    ['docs/REJECTED.md', 'names the proposals it turns down'],
    [GLOSSARY, 'defines the retired words'],
    ['docs/superpowers/specs/2026-11-20-elimination-filter-positioning.md', 'the direction names what the product never does'],
    ['tools/check_vocabulary.mjs', 'this script: its pending list names the words'],
    ['apps/worker/tests/fixtures/bytedance.json', 'captured third-party posting text, not our vocabulary'],
])
// Sections skipped inside a file: the negative results name what was tried and failed.
const SKIP_SECTION = new Map([
    ['docs/SCORING.md', /^## .*Measured history/],
    ['docs/STAGES.md', /^## .*Measured history/],
])

// Uses that stay until the named issue removes them. The check fails when a listed path
// no longer holds the word, so this list can only shrink: delete the line with the use.
const PENDING = [
    // `scored` and `notified` are pipeline_status values the code still selects.
    ['scored', 'A17', [
        'apps/web/e2e/helpers/seed.mjs', 'apps/web/prisma/schema.prisma',
        'apps/web/src/__tests__/actions.int.test.ts', 'apps/web/src/__tests__/actions.test.ts',
        'apps/web/src/__tests__/inventory-contract.int.test.ts',
        'apps/web/src/components/__tests__/JobDetailModal.test.tsx',
        'apps/web/src/lib/job-stages.ts', 'apps/web/src/lib/triage-summary.ts',
        'apps/web/src/test-utils/factories.ts',
        'apps/worker/ats_worker/db.py', 'apps/worker/ats_worker/mcp/read_repository.py',
        'apps/worker/tests/_helpers.py', 'apps/worker/tests/fixtures/job_triage_contract.json',
        'apps/worker/tests/test_backfill_descriptions.py', 'apps/worker/tests/test_db.py',
        'apps/worker/tests/test_mcp_repository.py', 'apps/worker/tests/test_pipeline.py',
        'docs/ARCHITECTURE.md', 'docs/SPEC.md',
    ]],
    ['notified', 'A17', [
        'apps/web/prisma/schema.prisma', 'apps/web/src/__tests__/inventory-contract.int.test.ts',
        'apps/web/src/lib/job-stages.ts', 'apps/web/src/lib/triage-summary.ts',
        'apps/worker/ats_worker/db.py', 'apps/worker/ats_worker/mcp/read_repository.py',
        'apps/worker/tests/fixtures/job_triage_contract.json', 'apps/worker/tests/test_pipeline.py',
        'docs/ARCHITECTURE.md', 'docs/SPEC.md',
    ]],
    // A database keeps the column until its operator pushes the schema: the upgrade
    // refusal names it, and two tests prove a read does not return it.
    ['score_detail', 'A17', [
        'apps/worker/ats_worker/run.py', 'apps/worker/tests/test_mcp_repository.py',
        'apps/web/src/__tests__/inventory-contract.int.test.ts',
    ]],
    ['score_detail', 'A08', ['docs/SPEC.md']], // the upgrade path A08 cuts from SPEC
]

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function retiredWords() {
    const lines = readFileSync(join(root, GLOSSARY), 'utf8').split('\n')
    const start = lines.findIndex((l) => /^## Retired words/.test(l))
    if (start < 0) throw new Error(`${GLOSSARY} has no "## Retired words" section`)
    const words = []
    // A bullet is one line of backticked terms separated by commas; anything else under
    // the heading that starts with "- " is a bullet this parser cannot read, and fails.
    const BULLET = /^- `[^`]+`(, `[^`]+`)*$/
    for (const line of lines.slice(start + 1)) {
        if (line.startsWith('## ')) break
        if (!line.startsWith('- ')) continue
        if (!BULLET.test(line.trimEnd())) {
            throw new Error(`${GLOSSARY} "Retired words": unreadable bullet (want \`term\`, \`term\`): ${line}`)
        }
        for (const m of line.matchAll(/`([^`]+)`/g)) words.push(m[1])
    }
    if (!words.length) throw new Error(`${GLOSSARY} "Retired words" lists no word`)
    return words
}

// The checked text of a file, with skipped sections blanked so line numbers hold.
// A `## ` line inside a code fence is not a heading. A skip whose heading matches
// nothing fails: a renamed heading must not silently unskip the section.
function checkedText(path) {
    const text = readFileSync(join(root, path), 'utf8')
    const heading = SKIP_SECTION.get(path)
    if (!heading) return text
    let skipping = false, fenced = false, matched = false
    const out = text.split('\n').map((l) => {
        if (/^\s*(```|~~~)/.test(l)) fenced = !fenced
        else if (!fenced && l.startsWith('## ')) {
            skipping = heading.test(l)
            matched ||= skipping
        }
        return skipping ? '' : l
    }).join('\n')
    if (!matched) throw Object.assign(new Error(`STALE SKIP: no heading in ${path} matches ${heading}`), { code: 'SKIP' })
    return out
}

let words
try { words = retiredWords() } catch (e) { console.error(`GLOSSARY: ${e.message}`); process.exit(1) }
const patterns = words.map((w) => [w, new RegExp(`\\b${w.split(/\s+/).map(escape).join('\\s+')}\\b`, 'gi')])
const tracked = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean)
const pending = new Map() // "word\0path" -> issue
for (const [word, issue, paths] of PENDING) for (const p of paths) pending.set(`${word}\0${p}`, issue)

const errors = []
const present = new Set()
for (const path of tracked) {
    if (SKIP.has(path)) continue
    let text
    try {
        text = checkedText(path)
    } catch (e) {
        if (e.code === 'EISDIR') continue // a tracked symlink to a directory
        errors.push(e.code === 'SKIP' ? e.message : `UNREADABLE: ${path}: ${e.message}`)
        continue
    }
    if (text.includes('\0')) continue // binary
    for (const [word, re] of patterns) {
        for (const m of text.matchAll(re)) {
            const key = `${word}\0${path}`
            present.add(key)
            if (pending.has(key)) continue
            const line = text.slice(0, m.index).split('\n').length
            errors.push(`RETIRED WORD: ${path}:${line}: "${m[0]}" (${GLOSSARY}, "Retired words")`)
        }
    }
}
for (const [key, issue] of pending) {
    if (present.has(key)) continue
    const [word, path] = key.split('\0')
    errors.push(`STALE PENDING ENTRY: ${path} no longer holds "${word}" (${issue}); delete it from PENDING in tools/check_vocabulary.mjs`)
}
for (const e of errors) console.error(e)
if (errors.length) {
    console.error('\nReword or delete the use. A use that must stay until an issue removes it goes in PENDING with that issue.')
    process.exit(1)
}
console.log(`no retired word outside the pending list (${words.length} words, ${tracked.length} files checked)`)
