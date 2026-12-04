/**
 * The one-shot rename of the pass record's tally keys (prisma/migrate-pass-record-320.mjs,
 * #320): a fixture database holding old, new, partial and unreadable records, run through
 * the real script.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
// @ts-ignore -- @types/node 20 has no node:sqlite; the test runs on Node 24 (ponytail: drop with @types/node 22.13+)
import { DatabaseSync } from 'node:sqlite'

const SCRIPT = join(__dirname, '..', '..', 'prisma', 'migrate-pass-record-320.mjs')

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'migrate-320-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function migrate(path: string, apply = false) {
    const out = spawnSync(process.execPath, ['--no-warnings', SCRIPT, path, '--json', ...(apply ? ['--apply'] : [])], { encoding: 'utf8' })
    return { status: out.status, result: out.status === 0 ? JSON.parse(out.stdout) : null, stderr: out.stderr }
}

const OLD = {
    fetch: { listed: 4, discarded: 1, discarded_by_reason: { location: 1 }, inserted: 2 },
    feed: { simplify: { listings: 3, discarded: 0, inserted: 1 }, 'jobs.example': { discarded: 1 }, other: { download_failed: 'timeout' } },
    screen: { attempted: 2, would_discard: 0 },
    triage: { attempted: 3, keep: 2, skip: 1, spent_usd: '0.01' },
}
const NEW = {
    fetch: { listed: 4, cut: 1, cut_by_reason: { location: 1 }, inserted: 2 },
    feed: { simplify: { listings: 3, cut: 0, inserted: 1 }, 'jobs.example': { cut: 1 }, other: { download_failed: 'timeout' } },
    screen: { attempted: 2, would_discard: 0 },
    triage: { attempted: 3, kept: 2, cut: 1, spent_usd: '0.01' },
}

function fixture(rows: [string, string][]) {
    const path = join(dir, 'applications.db')
    const db = new DatabaseSync(path)
    db.exec(`CREATE TABLE worker_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, started_at TEXT NOT NULL,
        status TEXT NOT NULL, config_json TEXT NOT NULL, counts_json TEXT NOT NULL)`)
    const insert = db.prepare("INSERT INTO worker_runs (started_at, status, config_json, counts_json) VALUES ('t', ?, '{}', ?)")
    for (const [status, counts] of rows) insert.run(status, counts)
    db.close()
    return path
}

function stored(path: string): unknown[] {
    const db = new DatabaseSync(path, { readOnly: true })
    const rows = db.prepare('SELECT counts_json FROM worker_runs ORDER BY id').all() as { counts_json: string }[]
    db.close()
    return rows.map((r) => { try { return JSON.parse(r.counts_json) } catch { return r.counts_json } })
}

test('a dry run writes nothing; --apply renames every old key once; a second run changes nothing', () => {
    const path = fixture([
        ['ok', JSON.stringify(OLD)],
        ['ok', JSON.stringify(NEW)],
        ['failed', JSON.stringify({ fetch: OLD.fetch })],
        ['failed', 'not json'],
        ['running', '{}'],
    ])
    const before = stored(path)
    const dry = migrate(path)
    expect(dry.result).toEqual({ status: 'dry_run', rows: 5, rewritten: 2, running: [],
        keys: { 'fetch.discarded': 2, 'fetch.discarded_by_reason': 2, 'feed.*.discarded': 2, 'triage.keep': 1, 'triage.skip': 1 } })
    expect(stored(path)).toEqual(before)

    expect(migrate(path, true).result).toMatchObject({ status: 'migrated', rewritten: 2 })
    expect(stored(path)).toEqual([NEW, NEW, { fetch: NEW.fetch }, 'not json', {}])
    expect(migrate(path, true).result).toMatchObject({ status: 'nothing_to_do', rewritten: 0 })
    expect(stored(path)).toEqual([NEW, NEW, { fetch: NEW.fetch }, 'not json', {}])
})

test('refuses, writing nothing, when one record holds an old key and its new one', () => {
    const path = fixture([['ok', JSON.stringify(OLD)], ['ok', JSON.stringify({ triage: { keep: 1, kept: 1 } })]])
    const before = stored(path)
    const out = migrate(path, true)
    expect(out.status).toBe(1)
    expect(out.stderr).toContain('REFUSED: run 2 triage holds both `keep` and `kept`')
    expect(stored(path)).toEqual(before)
})
