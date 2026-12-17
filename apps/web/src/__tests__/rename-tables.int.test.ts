/**
 * The one-shot rename of two tables and a column (prisma/rename-tables-389.mjs, #389, #414),
 * run as the real script on temporary databases. They are built from the schema fixture with
 * the old names put back. Deleted with the script.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
// @ts-ignore -- @types/node 20 has no node:sqlite; the test runs on Node 24
import { DatabaseSync } from 'node:sqlite'

const WEB = join(__dirname, '..', '..')
const SCRIPT = join(WEB, 'prisma', 'rename-tables-389.mjs')
const NEW_SCHEMA = readFileSync(join(WEB, '..', 'worker', 'tests', 'fixtures', 'schema.sql'), 'utf8')
const OLD_SCHEMA = NEW_SCHEMA.replace(/\bwatchlist/g, 'watched_companies').replace(/\bpass_records/g, 'worker_runs')
    .replace(/last_stored/g, 'last_kept')

let root: string, path: string
beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'rename-tables-'))
    path = join(root, 'applications.db')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function sql<T>(fn: (db: any) => T): T {
    const db = new DatabaseSync(path)
    try { return fn(db) } finally { db.close() }
}

// `preload`: code run in the script's process before it starts, to break it from outside.
function script(args: string[] = [], preload?: string) {
    const inject = preload ? ['--import', `data:text/javascript,${encodeURIComponent(preload)}`] : []
    const out = spawnSync(process.execPath, ['--no-warnings', ...inject, SCRIPT, path, ...args], { encoding: 'utf8' })
    return { status: out.status, stdout: out.stdout, stderr: out.stderr }
}

// Every object of the schema, every row of every table and the id counters.
const dump = () => sql((db) => {
    const objects = db.prepare('SELECT type, name, sql FROM sqlite_master ORDER BY type, name').all().map((o: object) => ({ ...o }))
    const tables = objects.filter((o: any) => o.type === 'table').map((o: any) => o.name) as string[]
    return { objects, rows: Object.fromEntries(tables.map((t) => [t, db.prepare(`SELECT * FROM "${t}" ORDER BY rowid`).all().map((r: object) => ({ ...r }))])) }
})

function insert(db: any, table: string, row: Record<string, unknown>) {
    const keys = Object.keys(row)
    db.prepare(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...Object.values(row) as any[])
}

// A name that looks like the key inside its own text, which must not change.
const NAME = 'Acme {"last_kept": 1}, "last_kept" worker_runs'
const removed = { id: 2, source: 'lever', slug: 'gone', name: NAME, recipe: '{"last_kept":1}', last_fetched: 9, last_kept: 4, last_new: 1 }
const PAYLOADS = {
    add: '{"id":1,"source":"greenhouse","slug":"acme","name":"Acme"}',            // from before the column
    spaced: '{"id": 3, "name": "Old", "last_kept": null}',                         // written by the retired Python server
    other: '{"before":{"notes":"last_kept"},"last_kept":1}',                       // not a watchlist row
}

function seed(schema = OLD_SCHEMA) {
    sql((db) => {
        db.exec(schema)
        for (const id of [1, 2, 3]) {
            insert(db, 'watched_companies', { id, source: 'greenhouse', slug: `b${id}`, name: `Board ${id}`, created_at: 'c',
                last_fetch_status: 'ok', last_fetched: 10 * id, last_kept: id, last_new: 0 })
            insert(db, 'worker_runs', { id, started_at: `s${id}`, status: 'ok', config_json: '{"browser_sources":true}', counts_json: '{"fetch":{"listed":3}}' })
        }
        db.exec('DELETE FROM watched_companies WHERE id = 3')   // the id counter stays at 3
        const audit = (id: number, action: string, entity: string, payload: string) =>
            insert(db, 'audit_log', { id, at: 'x', actor: 'web', action, entity, entity_id: id, payload })
        audit(1, 'add', 'watched_companies', PAYLOADS.add)
        audit(2, 'remove', 'watched_companies', JSON.stringify(removed))
        audit(3, 'remove', 'watched_companies', PAYLOADS.spaced)
        audit(4, 'update', 'applications', PAYLOADS.other)
        insert(db, 'applications', { id: 1, company_name: 'Acme', job_title: 'Dev', date_applied: 'd', status: 'Applied', notes: 'kept_zero' })
        insert(db, 'job_postings', { id: 1, source: 'greenhouse', external_id: 'e', company_name: 'Acme', job_title: 'Dev',
            job_url: 'u', description: 'text', created_at: 'c', application_id: 1 })
    })
}

test('the dry run prints the figures and writes nothing', () => {
    seed()
    const before = dump()
    const out = script()
    expect([out.status, out.stderr]).toEqual([0, ''])
    expect(out.stdout).toContain('Table watched_companies -> watchlist: 2 rows\nTable worker_runs -> pass_records: 3 rows\n')
    expect(out.stdout).toContain('Audit rows to rewrite: 3 with an old table name, 2 with the key last_kept\n')
    // The figures only: the text itself is the user's.
    expect(out.stdout).toContain('left as it is: applications.notes (1), audit_log.payload (2)\n')
    expect(out.stdout).toContain('--apply would go through')
    expect(dump()).toEqual(before)
})

test('--apply renames, rewrites the audit rows and changes nothing else; a second run has nothing to do; the push finds the schema in sync', () => {
    seed()
    const before = dump()
    const out = script(['--apply'])
    expect([out.status, out.stderr]).toEqual([0, ''])
    expect(out.stdout).toContain('APPLIED')
    const after = dump()

    const { watched_companies, worker_runs, audit_log, sqlite_sequence, ...others } = before.rows
    expect(after.rows).toEqual({ ...others,
        watchlist: watched_companies.map(({ last_kept, ...r }: any) => ({ ...r, last_stored: last_kept })),
        pass_records: worker_runs,
        audit_log: expect.anything(), sqlite_sequence: expect.anything() })
    const { last_kept, ...rest } = removed
    expect(after.rows.audit_log).toEqual(audit_log.map((r: any) => r.id > 3 ? r : { ...r, entity: 'watchlist',
        payload: [PAYLOADS.add, expect.any(String), PAYLOADS.spaced.replace('last_kept', 'last_stored')][r.id - 1] }))
    expect(JSON.parse(after.rows.audit_log[1].payload)).toEqual({ ...rest, last_stored: last_kept })
    const counters = (rows: any[]) => Object.fromEntries(rows.map((r) => [r.name, r.seq]))
    const { watched_companies: boards, worker_runs: passes, ...seqs } = counters(sqlite_sequence)
    expect(boards).toBe(3)
    expect(counters(after.rows.sqlite_sequence)).toEqual({ ...seqs, watchlist: boards, pass_records: passes })
    expect(JSON.stringify(after.objects)).not.toMatch(/watched_companies|worker_runs|last_kept/)

    const again = script(['--apply'])
    expect([again.status, again.stderr]).toEqual([0, ''])
    expect(again.stdout).toContain('Table watchlist (it has its new name): 2 rows\nTable pass_records (it has its new name): 3 rows\n')
    expect(again.stdout).toContain('Nothing to do')
    expect(dump()).toEqual(after)

    const push = execFileSync('npx', ['prisma', 'db', 'push', '--skip-generate'], {
        cwd: WEB, env: { ...process.env, DATABASE_URL: `file:${path}` }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    expect(push).toContain('The database is already in sync with the Prisma schema.')
    expect(dump()).toEqual(after)
})

// An accepted push drops the old tables and makes the new ones: the numbers show it.
test('tables that an accepted push emptied are shown as empty', () => {
    sql((db) => db.exec(NEW_SCHEMA))
    const out = script()
    expect(out.stdout).toContain('Table watchlist (it has its new name): 0 rows\nTable pass_records (it has its new name): 0 rows\n')
    expect(out.stdout).toContain('Nothing to do')
})

// A push on an install with no board and no pass makes the new tables itself.
test('audit rows with the old name on a database that has the new tables are rewritten', () => {
    sql((db) => {
        db.exec(NEW_SCHEMA)
        insert(db, 'audit_log', { at: 'x', actor: 'web', action: 'remove', entity: 'watched_companies', entity_id: 2, payload: JSON.stringify(removed) })
    })
    expect(script(['--apply']).stdout).toContain('APPLIED')
    const [row] = dump().rows.audit_log as any[]
    expect([row.entity, JSON.parse(row.payload).last_stored]).toEqual(['watchlist', 4])
})

test.each([
    ['a table missing', 'DROP TABLE board_checks', 'no table board_checks'],
    ['a table of an earlier version', 'CREATE TABLE feed_unresolved (id INTEGER)', 'a table it does not know: feed_unresolved'],
    ['a column of an earlier version', 'ALTER TABLE worker_runs ADD COLUMN fetch_only INTEGER', 'the columns of worker_runs are'],
    ['an empty new table beside the old one', 'CREATE TABLE watchlist (id INTEGER)', 'a table it does not know: watchlist'],
    ['half of the rename', 'ALTER TABLE watched_companies RENAME TO watchlist', 'no table watched_companies'],
    ['the new column in the old table', 'ALTER TABLE watched_companies RENAME COLUMN last_kept TO last_stored', 'the columns of watched_companies are'],
    ['an index missing', 'DROP INDEX worker_runs_started_at_idx', 'the indexes of'],
    ['a trigger', 'CREATE TRIGGER t AFTER INSERT ON worker_runs BEGIN SELECT 1; END', 'trigger t'],
    ['a view', 'CREATE VIEW v AS SELECT id FROM worker_runs', 'view v'],
])('refuses %s and changes nothing', (_what, ddl, why) => {
    seed()
    sql((db) => db.exec(ddl))
    const before = dump()
    for (const args of [[], ['--apply']]) {
        const out = script(args)
        expect(out.status).toBe(1)
        expect(out.stderr).toContain('REFUSED, nothing was changed: unknown schema')
        expect(out.stderr).toContain(why)
    }
    expect(dump()).toEqual(before)
})

const json = (tail: string) => `CAST('{"last_kept":1,"name":"' || ${tail} || '"}' AS TEXT)`
test.each([
    ['a NUL byte in a payload', `UPDATE audit_log SET payload = ${json('char(0)')} WHERE id = 2`, 'audit_log, row 2: payload is not clean text'],
    ['invalid UTF-8 in a payload', `UPDATE audit_log SET payload = ${json("x'ff'")} WHERE id = 3`, 'audit_log, row 3: payload is not clean text'],
    ['a BLOB as a payload', 'UPDATE audit_log SET payload = CAST(payload AS BLOB) WHERE id = 4', 'audit_log, row 4: payload is not clean text'],
    ['a NUL byte in an entity', "UPDATE audit_log SET entity = 'watched_companies' || char(0) || 'x' WHERE id = 1", 'audit_log, row 1: entity is not clean text'],
    ['an integer above 2^53', 'UPDATE watched_companies SET last_new = 9007199254740993 WHERE id = 2', 'watched_companies, row 2: last_new is an integer beyond 2^53'],
    ['an id above 2^53', 'UPDATE worker_runs SET id = 9007199254740993 WHERE id = 3', 'worker_runs, row 9007199254740993: id is an integer beyond 2^53'],
])('refuses %s, names the row and changes nothing', (_what, ddl, why) => {
    seed()
    // Compared inside SQLite: these are the values that JavaScript does not read as they are.
    const bytes = () => sql((db) => ['audit_log', 'watched_companies', 'worker_runs'].map((t) => {
        const columns = db.prepare('SELECT name FROM pragma_table_info(?)').all(t).map((c: any) => `typeof("${c.name}") || hex("${c.name}")`)
        return db.prepare(`SELECT ${columns.join(" || ' ' || ")} AS row FROM ${t} ORDER BY rowid`).all().map((r: any) => r.row)
    }))
    sql((db) => db.exec(ddl))
    const before = bytes()
    for (const args of [[], ['--apply']]) {
        const out = script(args)
        expect(out.status).toBe(1)
        expect(out.stderr).toContain(`REFUSED, nothing was changed: ${why}`)
    }
    expect(bytes()).toEqual(before)
})

// The check before the commit: another value changes while the rename runs.
test('a value that changes besides the names rolls everything back', () => {
    seed()
    const before = dump()
    const out = script(['--apply'], `import { DatabaseSync } from 'node:sqlite'
        const exec = DatabaseSync.prototype.exec
        DatabaseSync.prototype.exec = function (text) {
            exec.call(this, text)
            if (/RENAME COLUMN/.test(text)) exec.call(this, 'UPDATE watchlist SET last_new = 7 WHERE id = 1')
        }`)
    expect(out.status).toBe(1)
    expect(out.stderr).toContain('FAILED, nothing was changed: the rows of watchlist')
    expect(dump()).toEqual(before)
})

test('a database another process writes to is reported as busy; a wrong path and bad arguments are refused', () => {
    seed()
    sql((db) => {
        db.exec('BEGIN IMMEDIATE')
        const out = script(['--apply'])
        expect([out.status, out.stderr.startsWith('BUSY')]).toEqual([1, true])
        db.exec('ROLLBACK')
    })
    path = join(root, 'none.db')
    expect(script().stderr).toContain('does not exist')
    expect(spawnSync(process.execPath, ['--no-warnings', SCRIPT], { encoding: 'utf8' }).status).toBe(2)
}, 20_000)
