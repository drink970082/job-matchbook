#!/usr/bin/env node
// Fail if any private file is tracked by git. .gitignore already keeps these out,
// but it only guards the happy path: `git add -f`, a loosened ignore rule, or a
// file committed before its rule existed all slip through. This asserts the real
// invariant instead — the repo ships ONLY *.example templates (see .gitignore,
// SPEC §11). Like check_schema_drift.mjs: Node-only, no deps.
// Run: node tools/check_privacy.mjs [--self-test]
import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

// ponytail: path deny-list only — no content/entropy scan for stray API keys.
// Add one if a key ever lands in source; a path list has no false positives.
const RULES = [
    // `.env` followed by end-or-a-dot: catches every suffixed variant (.env.local,
    // .env.bak, .env.production) without matching `.environment` or `setEnv.ts`.
    // ALLOW exempts *.example, which is the only one the repo ships.
    [/(^|\/)\.env($|\.)/, 'secrets file (commit .env.example instead)'],
    [/(^|\/)config\.ya?ml($|\.)/, 'a legacy per-user worker config (the worker reads none; settings live in the DB)'],
    // Any suffix: sidecars (-wal, -journal) and backups (.backup-*) hold the same rows.
    // `db.` at the root: a copy or an archive of the folder (db.bak-1/, db.tar.gz).
    [/\.(db|sqlite)|^db[/.]/i, 'the SQLite database or a copy of it'],
    // A retired folder: no exemption, not even a README or an *.example.
    [/^apps\/worker\/resume\//i, 'a private resume or profile (the folder is retired)', { noAllow: true }],
    [/^apps\/worker\/eval\//, 'eval data (real postings + resume context)'],
    [/^resumes\//, 'tailored resume PDFs'],
    [/^job_search_profile_[^/]*_with_evidence\//, 'private candidate-profile source evidence'],
    [/^apps\/worker\/quant_job_boards\.txt$/, 'board research keyed to the operator\'s watchlist'],
]
const ALLOW = /\.example$|(^|\/)README\.md$/

const offenders = (paths) => paths.flatMap((p) => {
    // Every matching rule counts: a file in the retired folder named like another rule's
    // (resume/.env.example) is still in that folder.
    const hits = RULES.filter(([re]) => re.test(p))
    const hit = hits.find(([, , opts]) => opts?.noAllow) ?? hits[0]
    if (!hit || (ALLOW.test(p) && !hit[2]?.noAllow)) return []
    return [[p, hit[1]]]
})

if (process.argv.includes('--self-test')) {
    const flagged = new Set(offenders([
        'apps/worker/resume/resume.txt',
        'apps/worker/resume/resume.txt.example',
        'apps/worker/resume/README.md',
        'apps/worker/resume/.env.example',
        'apps/worker/resume/old.sqlite/README.md',
        'apps/worker/Resume/resume.txt',
        'apps/worker/.env',
        'apps/worker/.env.example',
        '.env.bak-tsserve',
        'apps/worker/.env.production',
        'apps/web/src/environment.ts',
        'apps/worker/config.yaml',
        'apps/worker/config.yaml.bak-20261118-pre-jev',
        'apps/worker/config.yaml.example',
        'job_search_profile_1.0.2_draft_with_evidence/evidence/manifest.sha256',
        'db/applications.db-wal',
        'db/notes.txt',
        'db.bak-20261201/notes.txt',
        'db.tar.gz',
        'db.zip',
        'db.bak-1.tar.gz',
        'applications.db.backup-20261201',
        'apps/web/prisma/dev.db-journal',
        'apps/worker/cache.sqlite',
        'apps/worker/cache.sqlite3-wal',
        'apps/web/src/lib/db.ts',
        'apps/worker/ats_worker/db.py',
        'apps/worker/quant_job_boards.txt',
        'apps/web/src/lib/job-actions.ts',
    ]).map(([p]) => p))
    // The .env.<suffix> rows are the 2026-07-29 gap: the rule used to be a literal
    // `.env`, so a backup was invisible here AND unignored by .gitignore.
    const want = ['apps/worker/resume/resume.txt', 'apps/worker/resume/resume.txt.example', 'apps/worker/resume/README.md', 'apps/worker/resume/.env.example', 'apps/worker/resume/old.sqlite/README.md', 'apps/worker/Resume/resume.txt', 'apps/worker/.env', '.env.bak-tsserve', 'apps/worker/.env.production', 'apps/worker/config.yaml', 'apps/worker/config.yaml.bak-20261118-pre-jev', 'job_search_profile_1.0.2_draft_with_evidence/evidence/manifest.sha256', 'db/applications.db-wal', 'db/notes.txt', 'db.bak-20261201/notes.txt', 'db.tar.gz', 'db.zip', 'db.bak-1.tar.gz', 'applications.db.backup-20261201', 'apps/web/prisma/dev.db-journal', 'apps/worker/cache.sqlite', 'apps/worker/cache.sqlite3-wal', 'apps/worker/quant_job_boards.txt']
    const wantNot = ['apps/web/src/lib/db.ts', 'apps/worker/ats_worker/db.py', 'apps/worker/config.yaml.example', 'apps/worker/.env.example', 'apps/web/src/environment.ts', 'apps/web/src/lib/job-actions.ts']
    const bad = [...want.filter((p) => !flagged.has(p)), ...wantNot.filter((p) => flagged.has(p))]
    if (bad.length) { console.error('SELF-TEST FAILED: ' + bad.join(', ')); process.exit(1) }
    console.log('self-test ok')
    process.exit(0)
}

// -z: without it git quotes a non-ASCII path, and the leading quote defeats every `^` rule.
const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean)
const found = offenders(tracked)
for (const [path, why] of found) console.error(`PRIVATE FILE TRACKED: ${path} — ${why}`)
if (found.length) {
    console.error('\nThese must never be committed. `git rm --cached <path>`, then confirm .gitignore covers it.')
    process.exit(1)
}
console.log(`no private files tracked (${tracked.length} files checked)`)
