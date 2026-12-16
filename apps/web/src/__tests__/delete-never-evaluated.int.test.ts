/**
 * The one-shot removal of the never-evaluated postings (prisma/delete-never-evaluated-384.mjs,
 * #384), run as the real script on temporary databases. It runs on an install before the
 * schema push that drops job_postings.source_content_hash (#407), so they are built from
 * schema.prisma with that column put back. Deleted with the script.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
// @ts-ignore -- @types/node 20 has no node:sqlite; the test runs on Node 24
import { DatabaseSync } from 'node:sqlite'

const WEB = join(__dirname, '..', '..')
const SCRIPT = join(WEB, 'prisma', 'delete-never-evaluated-384.mjs')
const OLD = 'not_evaluated'

let root: string, path: string
beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'never-evaluated-'))
    execFileSync('npx', ['prisma', 'db', 'push', '--skip-generate'], {
        cwd: WEB, env: { ...process.env, DATABASE_URL: `file:${join(root, 'empty.db')}` }, stdio: 'ignore' })
    const db = new DatabaseSync(join(root, 'empty.db'))
    db.exec('ALTER TABLE job_postings ADD COLUMN source_content_hash TEXT')
    db.close()
    path = join(root, 'applications.db')
})
beforeEach(() => {
    for (const side of ['', '-wal', '-shm']) rmSync(path + side, { force: true })
    copyFileSync(join(root, 'empty.db'), path)
})
afterAll(() => rmSync(root, { recursive: true, force: true }))

function sql<T>(fn: (db: any) => T): T {
    const db = new DatabaseSync(path)
    try { return fn(db) } finally { db.close() }
}

// `preload`: code run in the script's process before it starts, to break it from outside.
function script(args: string[] = [], preload?: string) {
    const inject = preload ? ['--import', `data:text/javascript,${encodeURIComponent(preload)}`] : []
    const out = spawnSync(process.execPath, ['--no-warnings', ...inject, SCRIPT, path, ...args], { encoding: 'utf8' })
    return { status: out.status, signal: out.signal, stdout: out.stdout, stderr: out.stderr }
}

// Every row of every table.
const dump = () => sql((db) => Object.fromEntries((db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[])
    .map(({ name }) => [name, db.prepare(`SELECT * FROM "${name}" ORDER BY 1`).all().map((r: object) => ({ ...r }))])))

function insert(db: any, table: string, row: Record<string, unknown>) {
    const keys = Object.keys(row)
    db.prepare(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...Object.values(row))
}
const addPosting = (db: any, id: number, verdict: string, over: object = {}) => insert(db, 'job_postings', {
    id, source: 'greenhouse', external_id: `e${id}`, company_name: 'Acme', job_title: `Role ${id}`,
    job_url: `https://jobs.test/${id}`, description: `text ${id}`, source_content_hash: id % 2 ? `hash ${id}` : null, verdict, created_at: 'c', updated_at: 'u',
    verdict_at: verdict === 'in_progress' ? null : 'v', ...over })
const addApplication = (db: any, id: number, url: string | null = null) => {
    insert(db, 'applications', { id, company_name: 'Acme', job_title: `App ${id}`, date_applied: '2026-01-01',
        status: 'Applied', notes: `note ${id}`, application_url: url })
    insert(db, 'status_history', { application_id: id, status: 'Applied', timestamp: 't' })
}
const addVerdicts = (db: any, posting: number) => {
    insert(db, 'requirements_verdicts', { job_posting_id: posting, state: 'complete', result_json: '{}', backend: 'api',
        evaluator_version: 'v', last_attempted_at: 'x', created_at: 'x' })
    insert(db, 'triage_verdicts', { job_posting_id: posting, state: 'provider_error', last_attempted_at: 'x', created_at: 'x' })
}
const addOverride = (db: any, posting: number) =>
    insert(db, 'overrides', { job_posting_id: posting, decision: 'kept', actor: 'web', created_at: 'x' })

// Old rows 1-2 (no application, without and with verdict rows) and 3-4 (an application,
// with and without verdict rows and an override); 5-9 hold the three current verdicts.
function seed() {
    sql((db) => {
        for (const id of [1, 2]) addApplication(db, id)
        addApplication(db, 3, 'https://jobs.test/5')   // unlinked, matches a posting that stays
        addApplication(db, 4, 'https://elsewhere.test/1')
        addApplication(db, 5)
        addPosting(db, 1, OLD)
        addPosting(db, 2, OLD, { source_state: 'closed' })
        addPosting(db, 3, OLD, { application_id: 1 })
        addPosting(db, 4, OLD, { application_id: 2 })
        addPosting(db, 5, 'in_progress')
        addPosting(db, 6, 'kept')
        addPosting(db, 7, 'cut')
        addPosting(db, 8, 'kept', { source_state: 'closed' })
        addPosting(db, 9, 'kept', { application_id: 5 })
        for (const id of [2, 3, 6, 7]) addVerdicts(db, id)
        for (const id of [3, 7]) addOverride(db, id)
        for (const id of [1, 7]) {
            insert(db, 'audit_log', { at: 'x', actor: 'web', action: 'add', entity: 'overrides', entity_id: id, payload: '{"decision":"kept"}' })
        }
        insert(db, 'worker_runs', { started_at: 'x', status: 'ok', config_json: '{}', counts_json: '{}' })
    })
}

const FIGURES = /application \(verdict -> in_progress\): (\d+)\n.*by URL \(must be 0\): (\d+)\n.*to delete: (\d+), with (\d+) requirements_verdicts and (\d+) triage_verdicts rows; with an override \(must be 0\): (\d+)\n/
const figures = (stdout: string) => stdout.match(FIGURES)?.slice(1).map(Number)

test('the dry run prints the figures and writes nothing', () => {
    seed()
    const before = dump()
    const out = script()
    expect([out.status, out.stderr, figures(out.stdout)]).toEqual([0, '', [2, 0, 2, 1, 1, 0]])
    expect(out.stdout).toContain('DRY RUN')
    expect(dump()).toEqual(before)
})

test('--apply deletes the ones with no application, keeps the others in progress, and changes nothing else; a second run is a no-op', () => {
    seed()
    const before = dump()
    const out = script(['--apply'])
    expect([out.status, out.stderr, figures(out.stdout)]).toEqual([0, '', [2, 0, 2, 1, 1, 0]])
    expect(out.stdout).toContain('APPLIED')
    const gone = (r: any) => ![1, 2].includes(r.job_posting_id)
    const after = dump()
    expect(after).toEqual({
        ...before,
        job_postings: before.job_postings.filter((p: any) => ![1, 2].includes(p.id))
            .map((p: any) => (p.verdict === OLD ? { ...p, verdict: 'in_progress', verdict_at: null } : p)),
        requirements_verdicts: before.requirements_verdicts.filter(gone),
        triage_verdicts: before.triage_verdicts.filter(gone),
    })
    expect(after.job_postings.map((p: any) => p.id)).toEqual([3, 4, 5, 6, 7, 8, 9])

    for (const args of [['--apply'], []]) {
        const again = script(args)
        expect([again.status, again.stderr, figures(again.stdout)]).toEqual([0, '', [0, 0, 0, 0, 0, 0]])
        expect(again.stdout).toContain('Nothing to do')
    }
    expect(dump()).toEqual(after)
})

test('refuses a posting an unlinked application matches by URL, as the app matches URLs', () => {
    seed()
    // Another scheme, a trailing slash and a tracking parameter: the same page to the app.
    sql((db) => db.prepare("UPDATE applications SET application_url = 'http://jobs.test/1/?utm_source=x' WHERE id = 4").run())
    const before = dump()
    for (const args of [[], ['--apply']]) {
        const out = script(args)
        expect([out.status, figures(out.stdout)]).toEqual([1, [2, 1, 2, 1, 1, 0]])
        expect(out.stderr).toContain('posting 1 <- application 4')
    }
    expect(dump()).toEqual(before)
    // Once they are linked, the posting is kept.
    sql((db) => db.prepare('UPDATE job_postings SET application_id = 4 WHERE id = 1').run())
    expect(figures(script(['--apply']).stdout)).toEqual([3, 0, 1, 1, 1, 0])
    expect(sql((db) => db.prepare('SELECT verdict FROM job_postings WHERE id = 1').get().verdict)).toBe('in_progress')
})

test('refuses to delete a posting with an override', () => {
    seed()
    sql((db) => addOverride(db, 1))
    const before = dump()
    for (const args of [[], ['--apply']]) {
        const out = script(args)
        expect([out.status, figures(out.stdout)]).toEqual([1, [2, 0, 2, 1, 1, 1]])
        expect(out.stderr).toContain('have an override, which would be deleted with them: 1')
    }
    expect(dump()).toEqual(before)
})

test('a statement that fails after the delete rolls the delete back', () => {
    seed()
    // The second kept posting breaks this index, in the statement after the DELETE.
    sql((db) => db.exec("CREATE UNIQUE INDEX one ON job_postings (verdict) WHERE verdict = 'in_progress' AND application_id IS NOT NULL"))
    const before = dump()
    const out = script(['--apply'])
    expect(out.status).toBe(1)
    expect(out.stderr).toMatch(/^FAILED, nothing was changed: UNIQUE constraint failed/)
    expect(dump()).toEqual(before)
})

// Runs `then` in the script's own connection right after its DELETE.
const afterDelete = (then: string) => `import { DatabaseSync } from 'node:sqlite'
    const prepare = DatabaseSync.prototype.prepare
    DatabaseSync.prototype.prepare = function (text) {
        const statement = prepare.call(this, text)
        if (!text.startsWith('DELETE FROM job_postings')) return statement
        return { run: () => { const r = statement.run(); const db = this; ${then}; return r } }
    }`

test.each([
    ['applications', "UPDATE applications SET notes = 'x' WHERE id = 3"],
    ['status_history', 'DELETE FROM status_history WHERE id = 1'],
    ['overrides', "UPDATE overrides SET decision = 'cut' WHERE job_posting_id = 7"],
    ['audit_log', "UPDATE audit_log SET payload = '{}' WHERE id = 1"],
    ['postings with another verdict', "UPDATE job_postings SET description = '' WHERE id = 6"],
    ['kept postings, apart from the verdict', 'UPDATE job_postings SET application_id = NULL WHERE id = 3'],
    ['requirements_verdicts of other postings', "UPDATE requirements_verdicts SET state = 'x' WHERE job_posting_id = 7"],
    ['triage_verdicts of other postings', "UPDATE triage_verdicts SET state = 'x' WHERE job_posting_id = 7"],
    ['worker_runs', 'DELETE FROM worker_runs'],
    ['rows with the old verdict', undefined],
])('the check before the commit rolls back an unexpected change: %s', (what, statement) => {
    seed()
    const before = dump()
    const out = script(['--apply'], afterDelete(statement ? `db.exec(${JSON.stringify(statement)})`
        // The UPDATE reports its rows and changes none.
        : `const p = db.prepare; db.prepare = function (t) { return t.startsWith('UPDATE job_postings')
            ? { run: () => ({ changes: 2 }) } : p.call(this, t) }`))
    expect(out.status).toBe(1)
    expect(out.stderr).toContain(`FAILED, nothing was changed: ${what}: expected`)
    expect(dump()).toEqual(before)
})

test('a process killed after the delete leaves the database as it was', () => {
    seed()
    const before = dump()
    expect(script(['--apply'], afterDelete("process.kill(process.pid, 'SIGKILL')")).signal).toBe('SIGKILL')
    expect(dump()).toEqual(before)
})

// Runs `then` in the script's process right after it begins its transaction.
const afterBegin = (then: string) => `import { DatabaseSync } from 'node:sqlite'
    const exec = DatabaseSync.prototype.exec
    DatabaseSync.prototype.exec = function (text) {
        exec.call(this, text)
        if (text.startsWith('BEGIN')) { const db = this; ${then} }
    }`

test('the dry run cannot write: its connection is read-only', () => {
    seed()
    const before = dump()
    const out = script([], afterBegin("db.prepare('DELETE FROM job_postings').run()"))
    expect([out.status, out.stderr]).toEqual([1, expect.stringContaining('attempt to write a readonly database')])
    expect(dump()).toEqual(before)
})

test('--apply holds the write lock before it reads anything', () => {
    seed()
    const out = script(['--apply'], afterBegin(`const other = new DatabaseSync(process.argv[2], { timeout: 0 })
        try { exec.call(other, 'BEGIN IMMEDIATE'); console.log('another writer got in') }
        catch (e) { console.log('another writer: ' + e.message) }
        other.close()`))
    expect([out.status, out.stdout]).toEqual([0, expect.stringContaining('another writer: database is locked')])
})

test('says the database is busy while another process holds the write lock', () => {
    seed()
    const before = dump()
    const writer = new DatabaseSync(path)
    writer.exec('BEGIN IMMEDIATE')
    try {
        const out = script(['--apply'])
        expect([out.status, out.stderr]).toEqual([1, expect.stringMatching(/^BUSY: .*Nothing was changed/)])
    } finally {
        writer.exec('ROLLBACK')
        writer.close()
    }
    expect(dump()).toEqual(before)
}, 20_000)

test.each([
    ['a missing table', 'DROP TABLE overrides', 'no table overrides'],
    ['the schema after the #407 push', 'ALTER TABLE job_postings DROP COLUMN source_content_hash', 'the columns of job_postings are'],
    ['another column', 'ALTER TABLE job_postings ADD COLUMN extra TEXT', 'the columns of job_postings are'],
    ['another reference to a posting', 'CREATE TABLE more (p INTEGER REFERENCES job_postings (id) ON DELETE CASCADE)', 'more.p -> job_postings CASCADE'],
    ['a trigger', 'CREATE TRIGGER t AFTER DELETE ON job_postings BEGIN DELETE FROM applications; END', 'it has triggers (t)'],
    ['foreign keys that are already broken', "PRAGMA foreign_keys = OFF; INSERT INTO status_history (application_id, status, timestamp) VALUES (99, 'Applied', 't')",
        'the foreign key check fails on 1 rows before any change'],
    ['an unknown verdict', "UPDATE job_postings SET verdict = 'skip' WHERE id = 7", 'unknown verdict in job_postings: skip'],
])('refuses %s', (_name, change, message) => {
    seed()
    sql((db) => db.exec(change))
    const before = dump()
    for (const args of [[], ['--apply']]) {
        const out = script(args)
        expect([out.status, out.stderr]).toEqual([1, expect.stringContaining(message)])
        expect(out.stderr).toMatch(/^REFUSED/)
    }
    expect(dump()).toEqual(before)
})

test('needs one path and knows one flag', () => {
    const bare = (...args: string[]) => spawnSync(process.execPath, ['--no-warnings', SCRIPT, ...args], { encoding: 'utf8' })
    for (const args of [[], ['--apply'], [path, '--aply'], [path, path]]) {
        expect([args, bare(...args).status]).toEqual([args, 2])
    }
    const missing = bare(join(root, 'no.db'), '--apply')
    expect([missing.status, missing.stderr]).toEqual([1, expect.stringContaining('does not exist')])
})
