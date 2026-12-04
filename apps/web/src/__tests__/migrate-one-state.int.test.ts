/**
 * The one-shot migration to one posting state (prisma/migrate-one-state-318.mjs, #318):
 * a fixture database in the old shape holding every old value, run through the real
 * script. After --apply, `prisma migrate diff` from the database to schema.prisma is
 * empty: the push that follows changes nothing.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
// @ts-ignore -- @types/node 20 has no node:sqlite; the test runs on Node 24 (ponytail: drop with @types/node 22.13+)
import { DatabaseSync } from 'node:sqlite'

const WEB = join(__dirname, '..', '..')
const SCRIPT = join(WEB, 'prisma', 'migrate-one-state-318.mjs')
const OLD_SHAPE = readFileSync(join(__dirname, 'fixtures', 'pre-318-schema.sql'), 'utf8')

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'migrate-318-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function migrate(path: string, apply = false) {
    const out = spawnSync(process.execPath, ['--no-warnings', SCRIPT, path, '--json', ...(apply ? ['--apply'] : [])], { encoding: 'utf8' })
    return { status: out.status, result: out.status === 0 ? JSON.parse(out.stdout) : null, stderr: out.stderr }
}

const posting = (id: number, verdict: string, pipeline: string, extra: Record<string, unknown> = {}) => ({
    id, source: 'greenhouse', external_id: `e${id}`, company_name: 'Acme', job_title: `Role ${id}`, job_url: `https://x/${id}`,
    description: 'd', created_at: '2026-12-01T00:00:00.000Z', verdict, pipeline_status: pipeline,
    source_state: 'available', source_content_revision: 1, ...extra,
})

// Every old value: five verdicts, the eight pipeline_status values, three source states,
// both override decisions, every triage state and verdict, an application link.
function oldDb(extra: (db: DatabaseSync) => void = () => {}) {
    const path = join(dir, 'applications.db')
    const db = new DatabaseSync(path)
    db.exec(OLD_SHAPE)
    db.exec(`INSERT INTO applications (id, company_name, job_title, date_applied, status) VALUES
        (1, 'Acme', 'Role 6', '2026-12-01', 'Applied'), (2, 'Acme', 'Role 7', '2026-12-01', 'Applied')`)
    const rows = [
        posting(1, 'pending', 'new'),
        posting(2, 'keep', 'new'),
        posting(3, 'skip', 'new'),
        posting(4, 'discarded', 'new', { source_state: 'unknown' }),
        posting(5, 'not_evaluated', 'new', { source_state: 'closed' }),
        posting(6, 'keep', 'applied', { application_id: 1 }),
        posting(7, 'skip', 'new', { application_id: 2 }),
        posting(8, 'keep', 'applied'),
        posting(9, 'discarded', 'removed'),
        posting(10, 'not_evaluated', 'scored'),
        posting(11, 'keep', 'notified', { source_state: 'closed' }),
        posting(12, 'skip', 'failed'),
        posting(13, 'keep', 'expired', { source_state: 'closed' }),
        posting(14, 'discarded', 'discarded'),
        posting(15, 'skip', 'new'),
        posting(16, 'discarded', 'new'),
    ]
    const insert = db.prepare(`INSERT INTO job_postings (id, source, external_id, company_name, job_title, job_url,
        description, created_at, verdict, pipeline_status, source_state, source_content_revision, application_id)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    for (const p of rows) {
        insert.run(p.id, p.source, p.external_id, p.company_name, p.job_title, p.job_url, p.description, p.created_at,
            p.verdict, p.pipeline_status, p.source_state as string, p.source_content_revision, ((p as { application_id?: number | null }).application_id ?? null) as number | null)
    }
    const screening = db.prepare(`INSERT INTO job_screenings (job_posting_id, state, result_json, backend, evaluator_version,
        last_attempted_at, created_at, source_content_revision) VALUES (?, ?, ?, 'codex', 'screen-v1', 't', 't', 1)`)
    for (const id of [1, 2, 3, 4, 15, 16]) {
        screening.run(id, id === 1 ? 'provider_error' : 'complete', id === 1 ? null : `{"screen":{},"disqualified":${id === 4 || id === 16}}`)
    }
    const triage = db.prepare(`INSERT INTO job_jev_assessments (job_posting_id, state, verdict, reasons_json,
        last_attempted_at, created_at, failed_attempts) VALUES (?, ?, ?, ?, 't', 't', ?)`)
    triage.run(2, 'complete', 'keep', '[]', 0)
    triage.run(3, 'complete', 'skip', '["preference_weak"]', 0)
    triage.run(1, 'provider_error', null, null, 1)
    triage.run(8, 'given_up', null, '["triage_given_up"]', 3)
    db.exec(`INSERT INTO job_triage_overrides (job_posting_id, decision, actor, created_at, source_content_revision) VALUES
        (15, 'keep', 'mcp', 't', 1), (2, 'skip', 'web', 't', 1)`)
    db.exec(`INSERT INTO audit_log (at, actor, action, entity, entity_id, payload) VALUES
        ('t', 'web', 'add', 'job_triage_overrides', 2, '{"decision":"skip"}'),
        ('t', 'web', 'add', 'watched_companies', 1, '{"decision":"keep"}'),
        ('t', 'mcp', 'update', 'job_triage_overrides', 15, '{"before":{"decision":"skip"},"after":{"decision":"keep"}}')`)
    db.exec(`INSERT INTO worker_runs (started_at, status, fetch_only, jev_enabled, config_json, counts_json) VALUES
        ('t', 'ok', 0, 1, '{}', '{}'), ('t2', 'running', 0, 1, '{}', '{}')`)
    extra(db)
    db.close()
    return path
}

const read = (path: string, sql: string) => {
    const db = new DatabaseSync(path, { readOnly: true })
    try { return db.prepare(sql).all() } finally { db.close() }
}

describe('migrate-one-state-318', () => {
    it('dry run reports every transition and writes nothing', () => {
        const path = oldDb()
        const before = readFileSync(path)
        const { status, result } = migrate(path)
        expect(status).toBe(0)
        expect(result.status).toBe('dry_run')
        const t = Object.fromEntries(result.report.transitions.map((r: any) => [`${r.old_stage} -> ${r.state}`, r.n]))
        expect(t).toEqual({
            'pending -> in_progress': 1,
            'skip -> cut': 2, // 3, and 2: the human cut a kept posting
            'discarded -> cut': 2, // 4 (source state unknown reads as not closed) and 16
            '(removed, in no stage) -> cut': 1,
            'keep -> kept': 1, // 15: a skip rescued by the override
            'closed -> closed': 2, // 11, and 13 (expired, closed at its source)
            'closed -> null': 1, // 5: never evaluated, closed: in no state
            'skip -> null': 1, // 7: an application without pipeline_status applied
            'other -> null': 2, // 6 (an application) and 10 (never evaluated)
            'other -> kept': 1, // 8 (applied with no application)
            'other -> cut': 2, // 12 (failed), 14
        })
        expect(result.report.states).toEqual({ in_progress: 1, kept: 2, cut: 7, closed: 2, none: 4 })
        expect(result.report.running_pass_rows).toBe(1)
        expect(readFileSync(path).equals(before)).toBe(true)
    })

    it('applies once: values, renames, every row kept, and the schema push changes nothing', () => {
        const path = oldDb()
        const { status, result } = migrate(path, true)
        expect(status).toBe(0)
        expect(result.status).toBe('migrated')
        expect(result.report.rows).toEqual({ job_postings: 16, requirements_verdicts: 6, triage_verdicts: 4, overrides: 2,
            applications: 2, audit_log: 3, worker_runs: 2 })
        expect(read(path, 'SELECT id, verdict FROM job_postings ORDER BY id').map((r: any) => r.verdict)).toEqual([
            'in_progress', 'kept', 'cut', 'cut', 'not_evaluated', 'kept', 'cut', 'kept', 'cut', 'not_evaluated',
            'kept', 'cut', 'kept', 'cut', 'cut', 'cut'])
        expect(read(path, 'SELECT job_posting_id AS id, state, verdict, failed_attempts FROM triage_verdicts ORDER BY job_posting_id')).toEqual([
            { id: 1, state: 'provider_error', verdict: null, failed_attempts: 1 },
            { id: 2, state: 'complete', verdict: 'kept', failed_attempts: 0 },
            { id: 3, state: 'complete', verdict: 'cut', failed_attempts: 0 },
            { id: 8, state: 'given_up', verdict: null, failed_attempts: 3 },
        ])
        expect(read(path, 'SELECT job_posting_id AS id, decision FROM overrides ORDER BY job_posting_id')).toEqual([
            { id: 2, decision: 'cut' }, { id: 15, decision: 'kept' }])
        // An override's audit payload carries the decision too; another entity's is untouched.
        expect(read(path, 'SELECT entity, payload FROM audit_log ORDER BY id')).toEqual([
            { entity: 'overrides', payload: '{"decision":"cut"}' },
            { entity: 'watched_companies', payload: '{"decision":"keep"}' },
            { entity: 'overrides', payload: '{"before":{"decision":"cut"},"after":{"decision":"kept"}}' }])
        expect(read(path, 'SELECT triage_enabled FROM worker_runs ORDER BY id')).toEqual([{ triage_enabled: 1 }, { triage_enabled: 1 }])
        expect(read(path, 'SELECT application_id FROM job_postings WHERE application_id IS NOT NULL ORDER BY id'))
            .toEqual([{ application_id: 1 }, { application_id: 2 }])
        // The push after it: no difference between the database and schema.prisma.
        const diff = execFileSync(join(WEB, 'node_modules', '.bin', 'prisma'), ['migrate', 'diff', '--from-url', `file:${path}`,
            '--to-schema-datamodel', join(WEB, 'prisma', 'schema.prisma'), '--script'], { encoding: 'utf8' })
        expect(diff.trim()).toBe('-- This is an empty migration.')
        // A second one-posting-per-application link is now refused by the database itself.
        const db = new DatabaseSync(path)
        expect(() => db.exec('UPDATE job_postings SET application_id = 1 WHERE id = 3')).toThrow(/UNIQUE/)
        db.close()
    })

    it('is idempotent: a second run changes nothing', () => {
        const path = oldDb()
        expect(migrate(path, true).status).toBe(0)
        const copy = join(dir, 'after-first.db')
        copyFileSync(path, copy)
        const again = migrate(path, true)
        expect(again.status).toBe(0)
        expect(again.result).toEqual({ status: 'already_migrated',
            states: { in_progress: 1, kept: 2, cut: 7, closed: 2, none: 4 } })
        expect(read(path, 'SELECT * FROM job_postings ORDER BY id')).toEqual(read(copy, 'SELECT * FROM job_postings ORDER BY id'))
    })

    it.each([
        ['an unknown verdict', "UPDATE job_postings SET verdict = 'maybe' WHERE id = 1", /job_postings\.verdict.*"maybe" \(1\)/],
        ['an unknown pipeline_status', "UPDATE job_postings SET pipeline_status = 'archived' WHERE id = 1", /pipeline_status.*"archived"/],
        ['an unknown source_state', "UPDATE job_postings SET source_state = 'gone' WHERE id = 1", /source_state.*"gone"/],
        ['an unknown triage verdict', "UPDATE job_jev_assessments SET verdict = 'maybe' WHERE job_posting_id = 2", /job_jev_assessments\.verdict/],
        ['an unknown triage state', "UPDATE job_jev_assessments SET state = 'not_run' WHERE job_posting_id = 8", /job_jev_assessments\.state/],
        ['an unknown requirements state', "UPDATE job_screenings SET state = 'odd' WHERE job_posting_id = 2", /job_screenings\.state/],
        ['an unknown override decision', "UPDATE job_triage_overrides SET decision = 'hide' WHERE job_posting_id = 2", /job_triage_overrides\.decision/],
        ['two postings on one application', 'UPDATE job_postings SET application_id = 1 WHERE id = 3',
            /application 1 <- postings 3,6/],
        ['a mixed shape', 'CREATE TABLE overrides (id INTEGER)', /neither shape/],
    ])('refuses %s and writes nothing', (_name, sql, message) => {
        const path = oldDb((db) => db.exec(sql))
        const before = readFileSync(path)
        for (const apply of [false, true]) {
            const out = migrate(path, apply)
            expect(out.status).toBe(1)
            expect(out.stderr).toMatch(/^REFUSED: /)
            expect(out.stderr).toMatch(message)
        }
        expect(readFileSync(path).equals(before)).toBe(true)
    })

    // A hidden legacy posting (removed, expired) the derivation would list again is the
    // operator's call. Closed, or cut, it migrates (fixture rows 9 and 13).
    it('refuses a legacy removed or expired posting that would come back, and writes nothing', () => {
        for (const [sql, id] of [
            ["UPDATE job_postings SET verdict = 'keep' WHERE id = 9", 9],
            ["UPDATE job_postings SET verdict = 'pending' WHERE id = 9", 9],
            ["UPDATE job_postings SET source_state = 'available' WHERE id = 13", 13],
            ["INSERT INTO job_triage_overrides (job_posting_id, decision, actor, created_at) VALUES (9, 'keep', 'web', 't')", 9],
        ] as const) {
            rmSync(join(dir, 'applications.db'), { force: true })
            const path = oldDb((db) => db.exec(sql))
            const before = readFileSync(path)
            const out = migrate(path, true)
            expect([sql, out.status]).toEqual([sql, 1])
            expect(out.stderr).toMatch(new RegExp(`^REFUSED: legacy removed or expired postings would come back kept or in progress: ${id};`))
            expect(readFileSync(path).equals(before)).toBe(true)
        }
    })

    // The lock is the worker's: `<real path>.pass.lock`. Given through a symlink (the live
    // apps/web/prisma/applications.db is one), the script must find the same lock.
    it('refuses while a pass holds the pass lock', async () => {
        const path = oldDb()
        const link = join(dir, 'link.db')
        symlinkSync(path, link)
        const holder = spawn('flock', [`${path}.pass.lock`, 'sleep', '30'], { stdio: 'ignore' })
        try {
            // Wait until the lock is held, with a dry run (it writes nothing), before --apply.
            for (let i = 0; i < 50 && !/pass lock/.test(migrate(path).stderr); i++) await new Promise((r) => setTimeout(r, 100))
            for (const given of [path, link]) {
                const out = migrate(given, true)
                expect([given, out.status]).toEqual([given, 1])
                expect(out.stderr).toMatch(/REFUSED: a worker pass holds the pass lock/)
            }
            expect(read(path, "SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'job_screenings'")).toEqual([{ n: 1 }])
        } finally {
            holder.kill()
        }
    })
})
