#!/usr/bin/env node
// One-shot (#384): remove the retired verdict `not_evaluated` from a stored database.
// A posting that holds it is deleted, unless an application is linked to it: that one is
// kept, with the verdict `in_progress`.
//
//   node --no-warnings apps/web/prisma/delete-never-evaluated-384.mjs /abs/path/applications.db           # dry run
//   node --no-warnings apps/web/prisma/delete-never-evaluated-384.mjs /abs/path/applications.db --apply
//
// DELETE THIS FILE, its test (src/__tests__/delete-never-evaluated.int.test.ts) and its line
// in docs/PROGRESS.md once it has been applied to the one live install.
//
// Needs Node 24 (node:sqlite, and it imports a .ts file), run from a checkout: no npm
// install, and neither docker image carries it. Back up the database first and stop the
// worker, so a pass does not wait on the write lock.
//
// - The dry run opens the database read-only. Exit 0: --apply would go through; 1: it would
//   refuse, and why; 2: bad arguments.
// - It refuses a posting to delete that an unlinked application matches by URL (link them
//   first: the stored description goes with the posting) or that has an override (the
//   human's decision would go with it), a schema or a verdict it does not know, and a
//   database whose foreign keys are already broken.
// - --apply is one transaction. Everything is read again under the write lock, and before
//   COMMIT the rows that must not change are compared with what they were, in number and
//   content. Any difference or error rolls all of it back.
import { createHash } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
// The app's own rule for "the two URLs name the same posting" (the `url` match).
import { urlIdentity } from '../src/lib/application-match.ts'

const OLD = 'not_evaluated'
const VERDICTS = ['in_progress', 'kept', 'cut', OLD]

// The tables this script reads or that refer to a posting, as prisma/schema.prisma has them.
const COLUMNS = {
    applications: 'id company_name job_title application_url date_applied category status notes last_updated actor',
    status_history: 'id application_id status timestamp actor',
    audit_log: 'id at actor action entity entity_id payload',
    overrides: 'id job_posting_id decision reason actor created_at',
    job_postings: 'id source external_id company_slug company_name job_title location job_url description verdict ' +
        'verdict_at application_id created_at updated_at posted_at source_state source_last_seen_at source_absent_count ' +
        'source_last_check_attempted_at source_last_checked_at source_last_check_outcome ' +
        'source_last_check_error_category source_content_hash',
    requirements_verdicts: 'id job_posting_id state result_json error_category error_message backend model effort ' +
        'evaluator_version last_attempted_at completed_at profile_version created_at updated_at',
    triage_verdicts: 'id job_posting_id state verdict reasons_json result_json error_category failed_attempts model ' +
        'profile_version cost_usd last_attempted_at completed_at created_at updated_at',
}
// Every foreign key from or to job_postings, and what it does on delete.
const REFERENCES = [
    'job_postings.application_id -> applications SET NULL',
    'overrides.job_posting_id -> job_postings CASCADE',
    'requirements_verdicts.job_posting_id -> job_postings CASCADE',
    'triage_verdicts.job_posting_id -> job_postings CASCADE',
]

class Refusal extends Error {}

const all = (db, sql, ...args) => db.prepare(sql).all(...args)
const count = (db, sql) => Number(db.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get().n)
const tableNames = (db) => all(db, "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .map((r) => r.name)

function checkSchema(db) {
    const tables = tableNames(db)
    for (const [table, want] of Object.entries(COLUMNS)) {
        if (!tables.includes(table)) throw new Refusal(`unknown schema: no table ${table}`)
        const have = all(db, `PRAGMA table_info("${table}")`).map((c) => c.name).sort().join(' ')
        if (have !== want.split(' ').sort().join(' ')) throw new Refusal(`unknown schema: the columns of ${table} are ${have}`)
    }
    const refs = tables.flatMap((t) => all(db, `PRAGMA foreign_key_list("${t}")`)
        .filter((f) => t === 'job_postings' || f.table === 'job_postings')
        .map((f) => `${t}.${f.from} -> ${f.table} ${f.on_delete}`)).sort()
    if (refs.join('\n') !== REFERENCES.join('\n')) throw new Refusal(`unknown schema: the references of job_postings are ${refs.join('; ')}`)
    const triggers = all(db, "SELECT name FROM sqlite_master WHERE type='trigger'").map((r) => r.name)
    if (triggers.length) throw new Refusal(`unknown schema: it has triggers (${triggers.join(', ')})`)
    const unknown = all(db, 'SELECT DISTINCT verdict FROM job_postings').map((r) => r.verdict).filter((v) => !VERDICTS.includes(v))
    if (unknown.length) throw new Refusal(`unknown verdict in job_postings: ${unknown.join(', ')}`)
    const broken = all(db, 'PRAGMA foreign_key_check').length
    if (broken) throw new Refusal(`the foreign key check fails on ${broken} rows before any change`)
}

// What would happen, and the reasons it must not.
function plan(db) {
    const doomed = all(db, `SELECT id, job_url FROM job_postings WHERE verdict = '${OLD}' AND application_id IS NULL ORDER BY id`)
    const inDoomed = `job_posting_id IN (SELECT id FROM job_postings WHERE verdict = '${OLD}' AND application_id IS NULL)`
    const unlinked = new Map()
    for (const a of all(db, `SELECT id, application_url FROM applications
        WHERE id NOT IN (SELECT application_id FROM job_postings WHERE application_id IS NOT NULL) ORDER BY id`)) {
        const url = urlIdentity(a.application_url)
        if (url) unlinked.set(url, [...(unlinked.get(url) ?? []), a.id])
    }
    const matches = doomed.flatMap((p) => {
        const applications = unlinked.get(urlIdentity(p.job_url))
        return applications ? [{ posting: p.id, applications }] : []
    })
    return {
        kept_with_application: count(db, `job_postings WHERE verdict = '${OLD}' AND application_id IS NOT NULL`),
        deleted_matching_unlinked_application: matches.length,
        deleted: doomed.length,
        deleted_requirements_verdicts: count(db, `requirements_verdicts WHERE ${inDoomed}`),
        deleted_triage_verdicts: count(db, `triage_verdicts WHERE ${inDoomed}`),
        deleted_with_override: count(db, `overrides WHERE ${inDoomed}`),
        matches,
        overridden: all(db, `SELECT job_posting_id AS id FROM overrides WHERE ${inDoomed} ORDER BY 1`).map((r) => r.id),
    }
}

function blocked(p) {
    const reasons = []
    if (p.matches.length) reasons.push('link these applications to their postings first: ' +
        p.matches.map((m) => `posting ${m.posting} <- application ${m.applications.join(' or ')}`).join('; '))
    if (p.overridden.length) reasons.push(`these postings have an override, which would be deleted with them: ${p.overridden.join(', ')}`)
    return reasons
}

// Number and SHA-256 of the rows a query returns.
function digest(db, sql) {
    const hash = createHash('sha256')
    let n = 0
    for (const row of db.prepare(sql).iterate()) {
        hash.update(`${JSON.stringify(row)}\n`)
        n += 1
    }
    return `${n} rows ${hash.digest('hex')}`
}

// Everything that must be the same before and after. temp.old_rows holds the ids of the
// postings that had the old verdict when the transaction began, and whether each is linked.
function untouched(db) {
    const whole = ['applications', 'status_history', 'overrides', 'audit_log']
    const keptColumns = COLUMNS.job_postings.split(' ').filter((c) => c !== 'verdict' && c !== 'verdict_at').join(', ')
    const others = 'job_posting_id NOT IN (SELECT id FROM temp.old_rows WHERE NOT linked)'
    return {
        ...Object.fromEntries(whole.map((t) => [t, digest(db, `SELECT * FROM ${t} ORDER BY id`)])),
        'postings with another verdict': digest(db, 'SELECT * FROM job_postings WHERE id NOT IN (SELECT id FROM temp.old_rows) ORDER BY id'),
        'kept postings, apart from the verdict': digest(db, `SELECT ${keptColumns} FROM job_postings
            WHERE id IN (SELECT id FROM temp.old_rows WHERE linked) ORDER BY id`),
        'requirements_verdicts of other postings': digest(db, `SELECT * FROM requirements_verdicts WHERE ${others} ORDER BY id`),
        'triage_verdicts of other postings': digest(db, `SELECT * FROM triage_verdicts WHERE ${others} ORDER BY id`),
        ...Object.fromEntries(tableNames(db).filter((t) => !(t in COLUMNS)).map((t) => [t, count(db, `"${t}"`)])),
    }
}

// Runs inside the caller's transaction; throws on anything unexpected.
function change(db, p) {
    const expect = (what, got, want) => {
        if (got !== want) throw new Error(`${what}: expected ${want}, got ${got}`)
    }
    db.exec(`CREATE TEMP TABLE old_rows AS SELECT id, application_id IS NOT NULL AS linked FROM job_postings WHERE verdict = '${OLD}'`)
    const before = untouched(db)
    const total = count(db, 'job_postings')
    const verdicts = count(db, 'requirements_verdicts') + count(db, 'triage_verdicts')

    expect('postings deleted', Number(db.prepare(
        `DELETE FROM job_postings WHERE verdict = '${OLD}' AND application_id IS NULL`).run().changes), p.deleted)
    // verdict_at is when a verdict left in_progress, so it goes with the old verdict.
    expect('postings kept', Number(db.prepare(
        `UPDATE job_postings SET verdict = 'in_progress', verdict_at = NULL WHERE verdict = '${OLD}'`).run().changes), p.kept_with_application)

    expect('rows with the old verdict', count(db, `job_postings WHERE verdict = '${OLD}'`), 0)
    expect('kept postings in progress', count(db, `job_postings WHERE verdict = 'in_progress' AND verdict_at IS NULL
        AND id IN (SELECT id FROM temp.old_rows WHERE linked)`), p.kept_with_application)
    expect('postings left', count(db, 'job_postings'), total - p.deleted)
    expect('verdict rows left', count(db, 'requirements_verdicts') + count(db, 'triage_verdicts'),
        verdicts - p.deleted_requirements_verdicts - p.deleted_triage_verdicts)
    const after = untouched(db)
    for (const what of Object.keys(before)) expect(what, after[what], before[what])
    expect('foreign key violations', all(db, 'PRAGMA foreign_key_check').length, 0)
}

// One database: {status, plan}, or a throw that leaves it as it was. `report` gets the plan
// before any refusal, so the figures are printed either way.
function run(path, apply, report) {
    const db = new DatabaseSync(path, { readOnly: !apply, timeout: 5000 })
    try {
        db.exec('PRAGMA foreign_keys = ON')
        if (Number(db.prepare('PRAGMA foreign_keys').get().foreign_keys) !== 1) throw new Error('foreign keys are off')
        db.exec(apply ? 'BEGIN IMMEDIATE' : 'BEGIN')
        try {
            checkSchema(db)
            const p = plan(db)
            report(p)
            const reasons = blocked(p)
            if (reasons.length) throw new Refusal(reasons.join('\n'))
            const nothing = p.deleted + p.kept_with_application === 0
            if (apply && !nothing) change(db, p)
            db.exec(apply && !nothing ? 'COMMIT' : 'ROLLBACK')
            return nothing ? 'nothing' : apply ? 'applied' : 'dry_run'
        } catch (e) {
            // SQLite may have rolled back already (disk full): keep the error that caused it.
            try { db.exec('ROLLBACK') } catch { /* already rolled back */ }
            throw e
        }
    } finally {
        db.close()
    }
}

const args = process.argv.slice(2)
const paths = args.filter((a) => a !== '--apply')
if (paths.length !== 1 || paths[0].startsWith('-')) {
    console.error('usage: delete-never-evaluated-384.mjs <path to applications.db> [--apply]')
    process.exit(2)
}
const apply = args.includes('--apply')
try {
    if (!existsSync(paths[0])) throw new Refusal(`${paths[0]} does not exist`)
    const path = realpathSync(paths[0])
    console.log(`${apply ? 'APPLY' : 'DRY RUN (nothing is written; --apply to change the database)'}: ${path}`)
    const status = run(path, apply, (p) => {
        console.log(`Never-evaluated postings kept because they have an application (verdict -> in_progress): ${p.kept_with_application}`)
        console.log(`Never-evaluated postings to delete that match an unlinked application by URL (must be 0): ${p.deleted_matching_unlinked_application}`)
        console.log(`Never-evaluated postings to delete: ${p.deleted}, with ${p.deleted_requirements_verdicts} requirements_verdicts ` +
            `and ${p.deleted_triage_verdicts} triage_verdicts rows; with an override (must be 0): ${p.deleted_with_override}`)
    })
    console.log({
        nothing: 'Nothing to do: no posting holds the old verdict.',
        dry_run: 'Nothing was written. --apply would go through.',
        applied: 'APPLIED. Checked before the commit: every other row is unchanged and no posting holds the old verdict.',
    }[status])
} catch (e) {
    // SQLITE_BUSY (5) and SQLITE_LOCKED (6), with their extended codes.
    const busy = e.code === 'ERR_SQLITE_ERROR' && [5, 6].includes(e.errcode & 0xff)
    if (busy) console.error('BUSY: another process is writing to the database. Nothing was changed. Stop the worker, or wait, and run again.')
    else console.error(`${e instanceof Refusal ? 'REFUSED' : 'FAILED'}, nothing was changed: ${e.message}`)
    process.exitCode = 1
}
