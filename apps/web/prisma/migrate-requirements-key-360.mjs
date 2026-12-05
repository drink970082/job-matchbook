#!/usr/bin/env node
// One-shot rename of the words the requirements stage stored before #360: the `screen`
// key of `requirements_verdicts.result_json`, `worker_runs.counts_json` and
// `worker_runs.config_json` -> `requirements`; the evaluator version `screen-v1` ->
// `requirements-v1`; the error category `screen_error` -> `requirements_error` (in
// `requirements_verdicts.error_category` and the pass record's `errors_by_category`); and
// the fixed error message. Run it once, with the worker stopped, after a backup; the
// runbook is the CHANGELOG upgrade note. No schema change. Node 24's built-in
// node:sqlite, no dependency:
//
//   node apps/web/prisma/migrate-requirements-key-360.mjs /abs/path/applications.db           # dry run
//   node apps/web/prisma/migrate-requirements-key-360.mjs /abs/path/applications.db --apply
//
// - Dry run (default): runs the whole rewrite on a temporary copy and prints the rows
//   per rewrite. The database itself is opened read-only.
// - Refuses, writing nothing, while a pass holds the worker's pass lock (checked before
//   the dry run and again inside the write transaction), on a database from before #318,
//   and on a shape it does not know: a `result_json` that is not a JSON object, a
//   completed verdict with neither key, a `screen` value that is not an object, an
//   unknown evaluator version or error message, or one object holding both an old key
//   and its new one. A pass record that is not a JSON object is left as stored (the web
//   reads it as empty either way).
// - Idempotent: on a database with no old word it prints `Nothing to do` and changes
//   nothing.
// - --apply: one transaction; before COMMIT every table keeps its row count, no old word
//   is left and the rows rewritten equal the dry run's.
import { DatabaseSync } from 'node:sqlite'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const OLD = { key: 'screen', version: 'screen-v1', category: 'screen_error',
    message: 'Screen provider failed; retry is pending.' }
const NEW = { key: 'requirements', version: 'requirements-v1', category: 'requirements_error',
    message: 'The requirements provider failed; retry is pending.' }
const TABLES = ['requirements_verdicts', 'worker_runs']

class Refusal extends Error {}

const count = (db, sql, ...args) => Number(db.prepare(sql).get(...args).n)
// The JSON type at `path` of `column`, NULL when the column is not valid JSON (json_type
// raises on invalid JSON; CASE evaluates lazily, AND does not promise to).
const type = (column, path) => `CASE WHEN json_valid(${column}) THEN json_type(${column}, '${path}') END`
// Renames the key at `from` to `to` (same parent) where `from` exists. `->` hands json_set
// the value as JSON, not as a quoted string.
const rename = (table, column, from, to) => `UPDATE ${table}
    SET ${column} = json_set(json_remove(${column}, '${from}'), '${to}', ${column} -> '${from}')
    WHERE ${type(column, from)} IS NOT NULL`

// Every refusal the database can earn, before anything is written.
function refusals(db) {
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name))
    if (tables.has('job_screenings')) return ['the database is from before #318: run apps/web/prisma/migrate-one-state-318.mjs first']
    const missing = TABLES.filter((t) => !tables.has(t))
    if (missing.length) return [`the database has no ${missing.join(', ')}: this is not an applications.db`]
    const problems = []
    const ids = (sql) => db.prepare(`SELECT GROUP_CONCAT(id) AS ids FROM (${sql} ORDER BY id)`).get().ids
    const check = (what, sql) => { const found = ids(sql); if (found) problems.push(`${what}: ${found}`) }
    const RV = 'SELECT id FROM requirements_verdicts WHERE'
    check('requirements_verdicts.result_json is not a JSON object',
        `${RV} result_json IS NOT NULL AND ${type('result_json', '$')} IS NOT 'object'`)
    check(`requirements_verdicts.result_json holds both \`${OLD.key}\` and \`${NEW.key}\``,
        `${RV} ${type('result_json', `$.${OLD.key}`)} IS NOT NULL AND ${type('result_json', `$.${NEW.key}`)} IS NOT NULL`)
    check(`requirements_verdicts.result_json.${OLD.key} is not an object`,
        `${RV} ${type('result_json', `$.${OLD.key}`)} NOT IN ('object')`)
    check(`a complete requirements verdict holds neither \`${OLD.key}\` nor \`${NEW.key}\``,
        `${RV} state = 'complete' AND ${type('result_json', `$.${OLD.key}`)} IS NULL AND ${type('result_json', `$.${NEW.key}`)} IS NULL`)
    check(`requirements_verdicts.evaluator_version is neither ${OLD.version} nor ${NEW.version}`,
        `${RV} evaluator_version NOT IN ('${OLD.version}', '${NEW.version}')`)
    check('requirements_verdicts.error_message is not the fixed message',
        `${RV} error_message IS NOT NULL AND error_message NOT IN ('${OLD.message}', '${NEW.message}')`)
    for (const column of ['counts_json', 'config_json']) {
        check(`worker_runs.${column} holds both \`${OLD.key}\` and \`${NEW.key}\``,
            `SELECT id FROM worker_runs WHERE ${type(column, `$.${OLD.key}`)} IS NOT NULL AND ${type(column, `$.${NEW.key}`)} IS NOT NULL`)
    }
    for (const key of [OLD.key, NEW.key]) {
        const path = `$.${key}.errors_by_category`
        check(`worker_runs.counts_json ${key}.errors_by_category holds both ${OLD.category} and ${NEW.category}`,
            `SELECT id FROM worker_runs WHERE ${type('counts_json', `${path}.${OLD.category}`)} IS NOT NULL
                AND ${type('counts_json', `${path}.${NEW.category}`)} IS NOT NULL`)
    }
    return problems
}

// The rows still holding an old word, per place.
function leftovers(db) {
    return {
        result_json: count(db, `SELECT COUNT(*) AS n FROM requirements_verdicts WHERE ${type('result_json', `$.${OLD.key}`)} IS NOT NULL`),
        evaluator_version: count(db, 'SELECT COUNT(*) AS n FROM requirements_verdicts WHERE evaluator_version = ?', OLD.version),
        error_category: count(db, 'SELECT COUNT(*) AS n FROM requirements_verdicts WHERE error_category = ?', OLD.category),
        error_message: count(db, 'SELECT COUNT(*) AS n FROM requirements_verdicts WHERE error_message = ?', OLD.message),
        counts_json: count(db, `SELECT COUNT(*) AS n FROM worker_runs WHERE ${type('counts_json', `$.${OLD.key}`)} IS NOT NULL`),
        counts_errors_by_category: count(db, `SELECT COUNT(*) AS n FROM worker_runs WHERE
            ${type('counts_json', `$.${OLD.key}.errors_by_category.${OLD.category}`)} IS NOT NULL
            OR ${type('counts_json', `$.${NEW.key}.errors_by_category.${OLD.category}`)} IS NOT NULL`),
        config_json: count(db, `SELECT COUNT(*) AS n FROM worker_runs WHERE ${type('config_json', `$.${OLD.key}`)} IS NOT NULL`),
    }
}

const rowCounts = (db) => Object.fromEntries(TABLES.map((t) => [t, count(db, `SELECT COUNT(*) AS n FROM "${t}"`)]))

// The rewrite on an open connection, inside the caller's transaction; returns the report.
function migrate(db) {
    const before = rowCounts(db)
    const changes = (sql, ...args) => Number(db.prepare(sql).run(...args).changes)
    const rewritten = {
        result_json: changes(rename('requirements_verdicts', 'result_json', `$.${OLD.key}`, `$.${NEW.key}`)),
        evaluator_version: changes('UPDATE requirements_verdicts SET evaluator_version = ? WHERE evaluator_version = ?', NEW.version, OLD.version),
        error_category: changes('UPDATE requirements_verdicts SET error_category = ? WHERE error_category = ?', NEW.category, OLD.category),
        error_message: changes('UPDATE requirements_verdicts SET error_message = ? WHERE error_message = ?', NEW.message, OLD.message),
        counts_json: changes(rename('worker_runs', 'counts_json', `$.${OLD.key}`, `$.${NEW.key}`)),
        // After the key above moved: the category inside the renamed tally.
        counts_errors_by_category: changes(rename('worker_runs', 'counts_json',
            `$.${NEW.key}.errors_by_category.${OLD.category}`, `$.${NEW.key}.errors_by_category.${NEW.category}`)),
        config_json: changes(rename('worker_runs', 'config_json', `$.${OLD.key}`, `$.${NEW.key}`)),
    }
    const after = rowCounts(db)
    for (const t of TABLES) {
        if (before[t] !== after[t]) throw new Error(`${t} had ${before[t]} rows, has ${after[t]}: rolled back`)
    }
    const left = Object.entries(leftovers(db)).filter(([, n]) => n)
    if (left.length) throw new Error(`old words left after the rewrite (${left.map(([k, n]) => `${k} ${n}`).join(', ')}): rolled back`)
    return { rows: after, rewritten,
        running: count(db, "SELECT COUNT(*) AS n FROM worker_runs WHERE status = 'running'") }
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
const LOCKED = 'a worker pass holds the pass lock: stop the worker (and wait for the pass) first'

function inTransaction(db, fn) {
    db.exec('BEGIN IMMEDIATE')
    try {
        const result = fn()
        db.exec('COMMIT')
        return result
    } catch (e) {
        try { db.exec('ROLLBACK') } catch { /* already rolled back */ }
        throw e
    }
}

// Dry run: the rewrite on a temporary copy (VACUUM INTO from a read-only connection).
function dryRun(db) {
    const dir = mkdtempSync(join(tmpdir(), 'migrate-360-'))
    try {
        const copy = join(dir, 'copy.db')
        db.prepare('VACUUM INTO ?').run(copy)
        const c = new DatabaseSync(copy)
        try {
            return inTransaction(c, () => migrate(c))
        } finally {
            c.close()
        }
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
}

const open = (path, readOnly) => new DatabaseSync(path, { readOnly, timeout: 5000 })

// The whole run for one database: {status, report}. Throws Refusal when it must not run.
function run(given, { apply = false } = {}) {
    if (!existsSync(given)) throw new Refusal(`${given} does not exist`)
    const dbPath = realpathSync(given)
    const ro = open(dbPath, true)
    try {
        const problems = refusals(ro)
        if (problems.length) throw new Refusal(problems.join('\n'))
        if (!Object.values(leftovers(ro)).some(Boolean)) return { status: 'nothing_to_do', rows: rowCounts(ro) }
    } finally {
        ro.close()
    }
    if (passRunning(dbPath)) throw new Refusal(LOCKED)
    const ro2 = open(dbPath, true)
    let report
    try {
        report = dryRun(ro2)
    } finally {
        ro2.close()
    }
    if (!apply) return { status: 'dry_run', report }
    const db = open(dbPath, false)
    try {
        const applied = inTransaction(db, () => {
            // A pass that took the lock after the first check: the write lock is held now,
            // so a pass starting later blocks on its first write until this commits.
            if (passRunning(dbPath)) throw new Refusal(LOCKED)
            const problems = refusals(db)
            if (problems.length) throw new Refusal(problems.join('\n'))
            const r = migrate(db)
            if (JSON.stringify(r.rewritten) !== JSON.stringify(report.rewritten)) {
                throw new Error('the rows rewritten differ from the dry run (a writer is running?): rolled back')
            }
            return r
        })
        return { status: 'migrated', report: applied }
    } finally {
        db.close()
    }
}

function print(result) {
    if (result.status === 'nothing_to_do') {
        console.log('Nothing to do: no row holds an old word.')
        console.log('Rows per table:', JSON.stringify(result.rows))
        return
    }
    const { report } = result
    console.log(result.status === 'migrated' ? 'MIGRATED.' : 'DRY RUN (nothing written; --apply to rewrite).')
    const r = report.rewritten
    console.log(`requirements_verdicts.result_json: ${r.result_json} (${OLD.key} -> ${NEW.key})`)
    console.log(`requirements_verdicts.evaluator_version: ${r.evaluator_version} (${OLD.version} -> ${NEW.version})`)
    console.log(`requirements_verdicts.error_category: ${r.error_category} (${OLD.category} -> ${NEW.category})`)
    console.log(`requirements_verdicts.error_message: ${r.error_message} (the fixed message)`)
    console.log(`worker_runs.counts_json: ${r.counts_json} (${OLD.key} -> ${NEW.key}); ` +
        `errors_by_category: ${r.counts_errors_by_category} (${OLD.category} -> ${NEW.category})`)
    console.log(`worker_runs.config_json: ${r.config_json} (${OLD.key} -> ${NEW.key})`)
    console.log('Rows kept per table:', JSON.stringify(report.rows))
    if (report.running) {
        console.log(`Note: ${report.running} worker_runs row(s) still 'running' with the pass lock free: ` +
            'a killed pass; the next pass marks it abandoned.')
    }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    const args = process.argv.slice(2)
    const path = args.find((a) => !a.startsWith('--'))
    const unknownFlags = args.filter((a) => a.startsWith('--') && a !== '--apply' && a !== '--json')
    if (!path || unknownFlags.length) {
        console.error('usage: migrate-requirements-key-360.mjs <path to applications.db> [--apply] [--json]')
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
