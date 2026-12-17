/**
 * The one-shot that clears a posted date no source gave (prisma/clear-first-stored-dates-472.mjs,
 * #472), run as the real script on temporary databases. Deleted with the script.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
// @ts-ignore -- @types/node 20 has no node:sqlite; the test runs on Node 24
import { DatabaseSync } from 'node:sqlite'

const WEB = join(__dirname, '..', '..')
const SCRIPT = join(WEB, 'prisma', 'clear-first-stored-dates-472.mjs')
const SCHEMA = readFileSync(join(WEB, '..', 'worker', 'tests', 'fixtures', 'schema.sql'), 'utf8')
const DAY = '2026-06-04'

let root: string, path: string
beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'clear-dates-'))
    path = join(root, 'applications.db')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function sql<T>(fn: (db: any) => T): T {
    const db = new DatabaseSync(path)
    try { return fn(db) } finally { db.close() }
}
function script(...args: string[]) {
    const out = spawnSync(process.execPath, ['--no-warnings', SCRIPT, path, ...args], { encoding: 'utf8' })
    return { status: out.status, stdout: out.stdout, stderr: out.stderr }
}
const rows = () => sql((db) => db.prepare('SELECT * FROM job_postings ORDER BY id').all().map((r: object) => ({ ...r })))

// [source, board, posted_at, whether it is cleared]
const CASES: [string, string | null, string | null, boolean][] = [
    ['icims', 'a', DAY, true], ['oracle', 'a', DAY, true], ['pinpoint', null, DAY, true],
    ['smartrecruiters', 'a', DAY, true], ['workable', 'a', DAY, true],
    ['workable', 'a', '2026-05-01', false],     // not the stored day
    ['icims', 'a', null, false],
    ['greenhouse', 'a', DAY, false],            // may have been posted that day
    ['workday', 'a', DAY, false],
    ['custom', 'undated', DAY, true], ['browser', 'undated', DAY, true],
    ['custom', 'undated', '2026-05-01', false],
    ['custom', 'dated', DAY, false], ['custom', 'dated-detail', DAY, false],
    ['custom', 'broken', DAY, false], ['browser', 'none', DAY, false],
    ['custom', 'gone', DAY, false], ['custom', null, DAY, false],
    ['browser', 'dated', DAY, false],           // a board is its source and its slug
]
const RECIPES: [string, string, string | null][] = [
    ['custom', 'undated', '{"fields":{"title":"posted_at"},"detail":{"fields":{"description":"d"}}}'],
    ['browser', 'undated', '{"fields":{"title":"h1"}}'],
    ['custom', 'dated', '{"fields":{"title":"t","posted_at":"d"}}'],
    ['custom', 'dated-detail', '{"fields":{"title":"t"},"detail":{"fields":{"posted_at":"d"}}}'],
    ['custom', 'broken', '{"fields":'], ['browser', 'none', null],
]
function seed() {
    sql((db) => {
        db.exec(SCHEMA)
        CASES.forEach(([source, board, posted], i) => db.prepare(`INSERT INTO job_postings (source, external_id, company_slug, company_name,
            job_title, job_url, description, created_at, updated_at, posted_at) VALUES (?, ?, ?, 'Acme', 'Dev', 'u', 'd', ?, 'before', ?)`)
            .run(source, `e${i}`, board, `${DAY}T10:00:00.000Z`, posted))
        for (const [source, slug, recipe] of RECIPES) {
            db.prepare("INSERT INTO watchlist (source, slug, name, recipe, created_at) VALUES (?, ?, 'Acme', ?, 'c')").run(source, slug, recipe)
        }
    })
}

test('the dry run counts and writes nothing; --apply clears only dates no source gave; a second run has nothing to do', () => {
    seed()
    const before = rows()
    const dry = script()
    expect([dry.status, dry.stderr]).toEqual([0, ''])
    expect(dry.stdout).toContain('Dates to clear: 7 (browser 1, custom 1, icims 1, oracle 1, pinpoint 1, smartrecruiters 1, workable 1)\n')
    expect(dry.stdout).toContain('may have given them: 9\n')
    expect(dry.stdout).toContain('--apply would go through')
    expect(rows()).toEqual(before)

    const out = script('--apply')
    expect([out.status, out.stderr]).toEqual([0, ''])
    expect(out.stdout).toContain('APPLIED')
    const after = before.map((r: any, i: number) => (CASES[i][3] ? { ...r, posted_at: null } : r))
    expect(rows()).toEqual(after)

    const again = script('--apply')
    expect([again.status, again.stdout.includes('Dates to clear: 0\n'), again.stdout.includes('Nothing to do')]).toEqual([0, true, true])
    expect(rows()).toEqual(after)
})

test('it refuses a database from before the rename, a wrong path and bad arguments, and reports a writer', () => {
    seed()
    sql((db) => {
        db.exec('BEGIN IMMEDIATE')
        const out = script('--apply')
        expect([out.status, out.stderr.startsWith('BUSY')]).toEqual([1, true])
        db.exec('ROLLBACK')
        db.exec('ALTER TABLE watchlist RENAME TO watched_companies')
    })
    const before = rows()
    const out = script('--apply')
    expect([out.status, out.stderr]).toEqual([1, expect.stringContaining('REFUSED, nothing was changed: unknown schema')])
    expect(rows()).toEqual(before)
    path = join(root, 'none.db')
    expect(script().stderr).toContain('does not exist')
    expect(spawnSync(process.execPath, ['--no-warnings', SCRIPT], { encoding: 'utf8' }).status).toBe(2)
}, 20_000)
