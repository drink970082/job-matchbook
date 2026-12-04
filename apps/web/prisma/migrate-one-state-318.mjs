#!/usr/bin/env node
// One-shot migration of an existing database to one posting state (#318, A17). Run it
// once, with the worker and the web stopped, after a backup and before `prisma db push`;
// the runbook is the CHANGELOG upgrade note. Node 24's built-in node:sqlite, no
// dependency:
//
//   node apps/web/prisma/migrate-one-state-318.mjs /abs/path/applications.db           # dry run
//   node apps/web/prisma/migrate-one-state-318.mjs /abs/path/applications.db --apply
//
// `prisma db push` cannot do this: it does not rename, it drops the old table and creates
// a new one, and the stored verdicts cannot be regenerated. So this script renames the
// tables and columns in SQL and rewrites the values; the push after it must report no
// change.
//
// - Dry run (default): runs the whole migration on a temporary copy and prints the rows
//   per transition. The database itself is opened read-only.
// - Refuses, writing nothing, while a pass holds the worker's pass lock (checked before
//   the dry run and again inside the write transaction), on any value it does not know,
//   when two postings are linked to one application (the operator unlinks one first; the
//   script never picks), and on a legacy `removed` or `expired` posting the new
//   derivation would bring back into a list.
// - Idempotent: on a database already in the new shape it prints the state counts and
//   changes nothing.
// - --apply: one transaction with foreign keys off (asserted, so dropping the old
//   job_postings cannot cascade to its verdict rows); before COMMIT every table keeps its
//   row count, the foreign key check is clean and the state counts equal the dry run's.
import { DatabaseSync } from 'node:sqlite'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { POSTING_STATES, STATE_SQL } from '../src/lib/posting-state.mjs'

const VERDICTS = { pending: 'in_progress', keep: 'kept', skip: 'cut', discarded: 'cut', not_evaluated: 'not_evaluated' }
const DECISIONS = { keep: 'kept', skip: 'cut' }
const KNOWN = {
    'job_postings.verdict': Object.keys(VERDICTS),
    // `applied` is the one value a live writer set; the rest are the retired fit scorer's
    // and the retired bulk Remove's. All of them leave with the column.
    'job_postings.pipeline_status': ['new', 'applied', 'scored', 'notified', 'failed', 'removed', 'expired', 'discarded'],
    'job_postings.source_state': ['unknown', 'available', 'closed'],
    'job_screenings.state': ['complete', 'provider_error'],
    'job_jev_assessments.state': ['complete', 'provider_error', 'given_up'],
    'job_jev_assessments.verdict': [...Object.keys(DECISIONS), null],
    'job_triage_overrides.decision': Object.keys(DECISIONS),
}

// The tables whose rows must all survive, by their old name -> new name.
const TABLES = {
    job_postings: 'job_postings',
    job_screenings: 'requirements_verdicts',
    job_jev_assessments: 'triage_verdicts',
    job_triage_overrides: 'overrides',
    applications: 'applications',
    audit_log: 'audit_log',
    worker_runs: 'worker_runs',
}

// job_postings in the new shape, as `prisma migrate diff --from-empty` prints it for
// prisma/schema.prisma. SQLite cannot drop an indexed column or change a default in
// place, so the table is rebuilt; the migration test fails if this drifts.
const JOB_POSTINGS_DDL = `CREATE TABLE "new_job_postings" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "source" TEXT NOT NULL,
    "external_id" TEXT NOT NULL,
    "company_slug" TEXT,
    "company_name" TEXT NOT NULL,
    "job_title" TEXT NOT NULL,
    "location" TEXT,
    "job_url" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "verdict" TEXT NOT NULL DEFAULT 'in_progress',
    "verdict_at" TEXT,
    "application_id" INTEGER,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT,
    "posted_at" TEXT,
    "source_state" TEXT NOT NULL DEFAULT 'unknown',
    "source_last_seen_at" TEXT,
    "source_absent_count" INTEGER NOT NULL DEFAULT 0,
    "source_last_check_attempted_at" TEXT,
    "source_last_checked_at" TEXT,
    "source_last_check_outcome" TEXT NOT NULL DEFAULT 'not_checked',
    "source_last_check_error_category" TEXT,
    "source_content_hash" TEXT,
    CONSTRAINT "job_postings_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "applications" ("id") ON DELETE SET NULL ON UPDATE CASCADE
)`
const JOB_POSTINGS_COLUMNS = [
    'id', 'source', 'external_id', 'company_slug', 'company_name', 'job_title', 'location', 'job_url',
    'description', 'verdict', 'verdict_at', 'application_id', 'created_at', 'updated_at', 'posted_at',
    'source_state', 'source_last_seen_at', 'source_absent_count', 'source_last_check_attempted_at',
    'source_last_checked_at', 'source_last_check_outcome', 'source_last_check_error_category',
    'source_content_hash',
].map((c) => `"${c}"`).join(', ')

// The old web stage (the derivation this migration retires), for the report only.
const OLD_STAGE_SQL = `CASE WHEN p.pipeline_status = 'removed' THEN '(removed, in no stage)'
    WHEN p.source_state = 'closed' THEN 'closed'
    WHEN p.pipeline_status <> 'new' THEN 'other'
    ELSE COALESCE(o.decision, p.verdict) END`

class Refusal extends Error {}

const tables = (db) => new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name))
const columns = (db, table) => new Set(db.prepare(`PRAGMA table_info("${table}")`).all().map((r) => r.name))
const count = (db, sql, ...args) => Number(db.prepare(sql).get(...args).n)

// 'old', 'new', or a refusal naming what is mixed.
function shape(db) {
    const t = tables(db)
    const old = ['job_screenings', 'job_jev_assessments', 'job_triage_overrides'].filter((n) => t.has(n))
    const fresh = ['requirements_verdicts', 'triage_verdicts', 'overrides'].filter((n) => t.has(n))
    const pipeline = t.has('job_postings') && columns(db, 'job_postings').has('pipeline_status')
    if (old.length === 3 && fresh.length === 0 && pipeline) return 'old'
    if (old.length === 0 && fresh.length === 3 && !pipeline) return 'new'
    throw new Refusal(`the database is in neither shape: old tables [${old}], new tables [${fresh}], ` +
        `job_postings.pipeline_status ${pipeline ? 'present' : 'absent'}. Restore the backup.`)
}

// The pass lock (`<db>.pass.lock`, apps/worker run.py) is an flock: held means a pass is
// running. Node has no flock, so util-linux's `flock -n` tries it. `dbPath` is the real
// path (symlinks resolved), as the worker's Path.resolve() names it.
function passRunning(dbPath) {
    const lock = `${dbPath}.pass.lock`
    if (!existsSync(lock)) return false
    try {
        execFileSync('flock', ['--nonblock', '--conflict-exit-code', '75', lock, 'true'], { stdio: 'ignore' })
        return false
    } catch (e) {
        if (e.status === 75) return true
        throw new Refusal(`cannot check the pass lock ${lock} with flock (${e.code ?? e.status}); ` +
            'install util-linux or run this where the worker runs')
    }
}

// Every refusal the old shape can earn, before anything is written.
function refusals(db) {
    const problems = []
    for (const [field, known] of Object.entries(KNOWN)) {
        const [table, column] = field.split('.')
        const values = db.prepare(`SELECT "${column}" AS v, COUNT(*) AS n FROM "${table}" GROUP BY 1`).all()
        const unknown = values.filter((r) => !known.includes(r.v))
        if (unknown.length) problems.push(`${field} has values this migration does not know: ` +
            unknown.map((r) => `${JSON.stringify(r.v)} (${r.n})`).join(', '))
    }
    const shared = db.prepare(`SELECT application_id, GROUP_CONCAT(id) AS ids FROM job_postings
        WHERE application_id IS NOT NULL GROUP BY application_id HAVING COUNT(*) > 1 ORDER BY application_id`).all()
    if (shared.length) problems.push('one application, one posting: these applications are linked to more than one ' +
        'posting; unlink all but one (UPDATE job_postings SET application_id=NULL, pipeline_status=\'new\' ' +
        'WHERE id=...) and run again: ' + shared.map((r) => `application ${r.application_id} <- postings ${r.ids}`).join('; '))
    // `removed` and `expired` hid a posting; the new derivation reads only the verdict, the
    // override and the source state, so one that would come back kept or in progress is
    // the operator's call (a cut override, or closing it), never this script's.
    const revived = db.prepare(`SELECT GROUP_CONCAT(p.id) AS ids FROM job_postings p
        LEFT JOIN job_triage_overrides o ON o.job_posting_id = p.id
        WHERE p.pipeline_status IN ('removed', 'expired') AND p.application_id IS NULL AND p.source_state <> 'closed'
          AND COALESCE(o.decision, CASE WHEN p.verdict IN ('keep', 'pending') THEN 'keep' END) = 'keep'`).get().ids
    if (revived) problems.push(`legacy removed or expired postings would come back kept or in progress: ${revived}; ` +
        "cut each (INSERT INTO job_triage_overrides (job_posting_id, decision, reason, actor, created_at) VALUES " +
        "(<id>, 'skip', 'removed before #318', 'web', '<now>')) or close it (UPDATE job_postings SET " +
        "source_state='closed' WHERE id=<id>), then run again")
    return problems
}

function rowCounts(db, names) {
    return Object.fromEntries(names.map((n) => [n, count(db, `SELECT COUNT(*) AS n FROM "${n}"`)]))
}

function stateCounts(db) {
    const rows = db.prepare(`SELECT ${STATE_SQL} AS state, COUNT(*) AS n FROM job_postings p
        LEFT JOIN overrides o ON o.job_posting_id = p.id GROUP BY 1`).all()
    const counts = Object.fromEntries([...POSTING_STATES, 'none'].map((s) => [s, 0]))
    for (const r of rows) counts[r.state ?? 'none'] = Number(r.n)
    return counts
}

const CASE = (column, map) => `CASE "${column}" ${Object.entries(map)
    .map(([from, to]) => `WHEN '${from}' THEN '${to}'`).join(' ')} ELSE "${column}" END`

// The migration on an open connection in the old shape. Writes inside the caller's
// transaction; returns the report.
function migrate(db) {
    const before = rowCounts(db, Object.keys(TABLES))
    const seq = db.prepare("SELECT seq FROM sqlite_sequence WHERE name='job_postings'").get()?.seq ?? null
    const report = {
        verdict: db.prepare('SELECT verdict AS v, COUNT(*) AS n FROM job_postings GROUP BY 1 ORDER BY 1').all(),
        pipeline_status: db.prepare('SELECT pipeline_status AS v, COUNT(*) AS n FROM job_postings GROUP BY 1 ORDER BY 1').all(),
        triage_verdict: db.prepare('SELECT verdict AS v, COUNT(*) AS n FROM job_jev_assessments GROUP BY 1 ORDER BY 1').all(),
        override_decision: db.prepare('SELECT decision AS v, COUNT(*) AS n FROM job_triage_overrides GROUP BY 1 ORDER BY 1').all(),
        applied_without_application: count(db, "SELECT COUNT(*) AS n FROM job_postings WHERE pipeline_status='applied' AND application_id IS NULL"),
        application_not_applied: count(db, "SELECT COUNT(*) AS n FROM job_postings WHERE pipeline_status<>'applied' AND application_id IS NOT NULL"),
        audit_override_rows: count(db, "SELECT COUNT(*) AS n FROM audit_log WHERE entity='job_triage_overrides'"),
    }
    db.exec(`CREATE TEMP TABLE _old_stage AS SELECT p.id AS id, ${OLD_STAGE_SQL} AS stage
        FROM job_postings p LEFT JOIN job_triage_overrides o ON o.job_posting_id = p.id`)

    // 1. Values: the state words.
    db.exec(`UPDATE job_postings SET verdict = ${CASE('verdict', VERDICTS)}`)
    db.exec(`UPDATE job_jev_assessments SET verdict = ${CASE('verdict', DECISIONS)}`)
    db.exec(`UPDATE job_triage_overrides SET decision = ${CASE('decision', DECISIONS)}`)
    db.exec("UPDATE audit_log SET entity = 'overrides' WHERE entity = 'job_triage_overrides'")
    // An override's audit payload is the row (`$`) or {before, after}: its decision too.
    for (const path of ['$.decision', '$.before.decision', '$.after.decision']) {
        db.exec(`UPDATE audit_log SET payload = json_set(payload, '${path}',
            CASE json_extract(payload, '${path}') WHEN 'keep' THEN 'kept' ELSE 'cut' END)
            WHERE entity = 'overrides' AND json_valid(payload) AND json_extract(payload, '${path}') IN ('keep', 'skip')`)
    }

    // 2. The three verdict tables: renamed with their rows, indexes under Prisma's names.
    db.exec(`
        DROP INDEX IF EXISTS "job_screenings_job_posting_id_key";
        DROP INDEX IF EXISTS "job_screenings_state_last_attempted_at_idx";
        ALTER TABLE "job_screenings" RENAME TO "requirements_verdicts";
        ALTER TABLE "requirements_verdicts" DROP COLUMN "source_content_revision";
        CREATE UNIQUE INDEX "requirements_verdicts_job_posting_id_key" ON "requirements_verdicts"("job_posting_id");
        CREATE INDEX "requirements_verdicts_state_last_attempted_at_idx" ON "requirements_verdicts"("state", "last_attempted_at");

        DROP INDEX IF EXISTS "job_jev_assessments_job_posting_id_key";
        DROP INDEX IF EXISTS "job_jev_assessments_state_last_attempted_at_idx";
        ALTER TABLE "job_jev_assessments" RENAME TO "triage_verdicts";
        ALTER TABLE "triage_verdicts" DROP COLUMN "source_content_revision";
        CREATE UNIQUE INDEX "triage_verdicts_job_posting_id_key" ON "triage_verdicts"("job_posting_id");
        CREATE INDEX "triage_verdicts_state_last_attempted_at_idx" ON "triage_verdicts"("state", "last_attempted_at");

        DROP INDEX IF EXISTS "job_triage_overrides_job_posting_id_key";
        ALTER TABLE "job_triage_overrides" RENAME TO "overrides";
        ALTER TABLE "overrides" DROP COLUMN "source_content_revision";
        CREATE UNIQUE INDEX "overrides_job_posting_id_key" ON "overrides"("job_posting_id");

        ALTER TABLE "worker_runs" RENAME COLUMN "jev_enabled" TO "triage_enabled";
    `)

    // 3. job_postings rebuilt without pipeline_status and the content revision, with the
    // new verdict default and one posting per application.
    db.exec(`
        ${JOB_POSTINGS_DDL};
        INSERT INTO "new_job_postings" (${JOB_POSTINGS_COLUMNS}) SELECT ${JOB_POSTINGS_COLUMNS} FROM "job_postings";
        DROP TABLE "job_postings";
        ALTER TABLE "new_job_postings" RENAME TO "job_postings";
        CREATE UNIQUE INDEX "job_postings_application_id_key" ON "job_postings"("application_id");
        CREATE INDEX "job_postings_verdict_idx" ON "job_postings"("verdict");
        CREATE INDEX "job_postings_source_source_last_check_attempted_at_idx" ON "job_postings"("source", "source_last_check_attempted_at");
        CREATE UNIQUE INDEX "job_postings_source_external_id_key" ON "job_postings"("source", "external_id");
    `)
    // The rebuild restarts AUTOINCREMENT at the highest id; keep the old high-water mark
    // so a deleted posting's id is never reused.
    if (seq !== null) db.prepare("UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'job_postings'").run(seq)

    // 4. Checks before the caller commits.
    const after = rowCounts(db, Object.values(TABLES))
    for (const [from, to] of Object.entries(TABLES)) {
        if (before[from] !== after[to]) throw new Error(`${from} had ${before[from]} rows, ${to} has ${after[to]}: rolled back`)
    }
    const fk = db.prepare('PRAGMA foreign_key_check').all()
    if (fk.length) throw new Error(`foreign key check failed on ${fk.length} rows: rolled back`)
    report.rows = after
    report.transitions = db.prepare(`SELECT s.stage AS old_stage, ${STATE_SQL} AS state, COUNT(*) AS n
        FROM job_postings p LEFT JOIN overrides o ON o.job_posting_id = p.id JOIN temp._old_stage s ON s.id = p.id
        GROUP BY 1, 2 ORDER BY 1, 2`).all()
    report.states = stateCounts(db)
    db.exec('DROP TABLE temp._old_stage')
    return report
}

function open(path, readOnly) {
    // Foreign keys OFF: with them on, DROP TABLE job_postings would delete every verdict
    // row by cascade. node:sqlite turns them on by default.
    const db = new DatabaseSync(path, { readOnly, enableForeignKeyConstraints: false, timeout: 5000 })
    db.exec('PRAGMA foreign_keys = OFF')
    if (Number(db.prepare('PRAGMA foreign_keys').get().foreign_keys) !== 0) {
        throw new Error('foreign keys are still on; refusing to rebuild job_postings')
    }
    return db
}

function inTransaction(db, fn) {
    db.exec('BEGIN IMMEDIATE')
    try {
        const result = fn()
        db.exec('COMMIT')
        return result
    } catch (e) {
        // SQLite may have rolled back already (disk full): keep the error that caused it.
        try { db.exec('ROLLBACK') } catch { /* already rolled back */ }
        throw e
    }
}

// Dry run: the migration on a temporary copy (VACUUM INTO from a read-only connection).
function dryRun(db) {
    const dir = mkdtempSync(join(tmpdir(), 'migrate-318-'))
    try {
        const copy = join(dir, 'copy.db')
        db.prepare('VACUUM INTO ?').run(copy)
        const c = open(copy, false)
        try {
            return inTransaction(c, () => migrate(c))
        } finally {
            c.close()
        }
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
}

// The whole run for one database: {status, report}. Throws Refusal when it must not run.
function run(given, { apply = false } = {}) {
    if (!existsSync(given)) throw new Refusal(`${given} does not exist`)
    const dbPath = realpathSync(given)
    const ro = open(dbPath, true)
    let kind
    try {
        kind = shape(ro)
        if (kind === 'new') return { status: 'already_migrated', states: stateCounts(ro) }
        const problems = refusals(ro)
        if (problems.length) throw new Refusal(problems.join('\n'))
    } finally {
        ro.close()
    }
    if (passRunning(dbPath)) throw new Refusal('a worker pass holds the pass lock: stop the worker (and wait for the pass) first')
    const ro2 = open(dbPath, true)
    let report
    try {
        report = dryRun(ro2)
        report.running_pass_rows = count(ro2, "SELECT COUNT(*) AS n FROM worker_runs WHERE status='running'")
    } finally {
        ro2.close()
    }
    if (!apply) return { status: 'dry_run', report }
    const db = open(dbPath, false)
    try {
        const applied = inTransaction(db, () => {
            // A pass that took the lock after the first check: the write lock is held now,
            // so a pass starting later blocks on its first write until this commits.
            if (passRunning(dbPath)) throw new Refusal('a worker pass holds the pass lock: stop the worker (and wait for the pass) first')
            if (shape(db) !== 'old') throw new Refusal('the database changed shape since the dry run')
            const problems = refusals(db)
            if (problems.length) throw new Refusal(problems.join('\n'))
            const r = migrate(db)
            if (JSON.stringify(r.states) !== JSON.stringify(report.states)) {
                throw new Error('the state counts differ from the dry run (a writer is running?): rolled back')
            }
            return r
        })
        return { status: 'migrated', report: { ...applied, running_pass_rows: report.running_pass_rows } }
    } finally {
        db.close()
    }
}

function print({ status, report, states }) {
    if (status === 'already_migrated') {
        console.log('Already migrated: the database is in the new shape. Nothing changed.')
        console.log('States:', JSON.stringify(states))
        return
    }
    const list = (rows) => rows.map((r) => `${r.v ?? 'NULL'} ${r.n}`).join(', ') || '(none)'
    console.log(status === 'migrated' ? 'MIGRATED.' : 'DRY RUN (nothing written; --apply to migrate).')
    console.log(`job_postings.verdict: ${list(report.verdict)}`)
    console.log('  rewrite: pending -> in_progress, keep -> kept, skip -> cut, discarded -> cut; not_evaluated stays')
    console.log(`job_postings.pipeline_status (dropped): ${list(report.pipeline_status)}`)
    console.log(`  applied with no application: ${report.applied_without_application} (they return to their state)`)
    console.log(`  an application but not applied: ${report.application_not_applied} (they leave the lists)`)
    console.log(`job_jev_assessments.verdict -> triage_verdicts: ${list(report.triage_verdict)} (keep -> kept, skip -> cut)`)
    console.log(`job_triage_overrides.decision -> overrides: ${list(report.override_decision)} (keep -> kept, skip -> cut)`)
    console.log(`audit_log rows renamed to entity overrides: ${report.audit_override_rows}`)
    console.log('Rows per transition (old web stage -> state):')
    for (const t of report.transitions) console.log(`  ${t.old_stage} -> ${t.state ?? '(none)'}: ${t.n}`)
    console.log('States after:', JSON.stringify(report.states))
    console.log('Rows kept per table:', JSON.stringify(report.rows))
    if (report.running_pass_rows) {
        console.log(`Note: ${report.running_pass_rows} worker_runs row(s) still 'running' with the pass lock free: ` +
            'a killed pass; the next pass marks it abandoned.')
    }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    const args = process.argv.slice(2)
    const path = args.find((a) => !a.startsWith('--'))
    const unknownFlags = args.filter((a) => a.startsWith('--') && a !== '--apply' && a !== '--json')
    if (!path || unknownFlags.length) {
        console.error('usage: migrate-one-state-318.mjs <path to applications.db> [--apply] [--json]')
        process.exit(2)
    }
    try {
        const result = run(path.replace(/^file:/, ''), { apply: args.includes('--apply') })
        // --json: the result as one line, for the migration's test.
        if (args.includes('--json')) console.log(JSON.stringify(result))
        else print(result)
    } catch (e) {
        console.error(e instanceof Refusal ? `REFUSED: ${e.message}` : `FAILED: ${e.message}`)
        process.exit(1)
    }
}
