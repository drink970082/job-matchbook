#!/usr/bin/env node
// One-shot (#389, #414): give a stored database the glossary's names.
//   watched_companies -> watchlist, its column last_kept -> last_stored
//   worker_runs -> pass_records
//   the indexes of both, as Prisma names them
//   audit_log: the old table names in `entity`, the key `last_kept` in a watchlist payload
//
//   node --no-warnings apps/web/prisma/rename-tables-389.mjs /abs/path/applications.db           # dry run
//   node --no-warnings apps/web/prisma/rename-tables-389.mjs /abs/path/applications.db --apply
//
// DELETE THIS FILE, its test (src/__tests__/rename-tables.int.test.ts) and its entry in
// docs/PROGRESS.md once it has been applied to the one live install.
//
// Needs Node 24 (node:sqlite), run from a checkout: no npm install, and neither docker image
// carries it. Back up the database first, and stop the worker and the web.
//
// - The dry run opens the database read-only. Exit 0: --apply would go through; 1: it would
//   refuse, and why; 2: bad arguments.
// - It refuses a schema it does not know: every table and column must be the ones of
//   prisma/schema.prisma, under the old names or the new ones, never a mix.
// - It refuses a stored value that JavaScript would not give back as it is: an audit cell that is
//   no clean text (a BLOB, a NUL byte, invalid UTF-8) and an integer beyond 2^53.
// - --apply is one transaction. Before COMMIT every row of every table is compared with what it
//   was, apart from the audit cells above; so are the other tables' definitions and the id
//   counters. Any difference or error rolls all of it back.
import { createHash } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const TABLES = { watched_companies: 'watchlist', worker_runs: 'pass_records' }
const OLD_WORDS = /watched_companies|worker_runs|last_kept|kept_zero/

// Every table, under the new names, as prisma/schema.prisma has it.
const COLUMNS = {
    app_settings: 'key value updated_at',
    applications: 'id company_name job_title application_url date_applied category status notes last_updated actor',
    audit_log: 'id at actor action entity entity_id payload',
    board_checks: 'id source slug name requested_at claimed_at finished_at reason',
    candidate_profile: 'id title_include title_exclude max_age_days locations work_authorization security_clearance ' +
        'exclude_internships exclude_contract min_base_salary education experience max_required_years target_roles open_to ' +
        'not_interested version actor changed_at confirmed_at updated_at',
    connection_tests: 'id requested_at finished_at result_json',
    job_postings: 'id source external_id company_slug company_name job_title location job_url description verdict ' +
        'verdict_at application_id created_at updated_at posted_at source_state source_last_seen_at source_absent_count ' +
        'source_last_check_attempted_at source_last_checked_at source_last_check_outcome source_last_check_error_category',
    overrides: 'id job_posting_id decision reason actor created_at',
    pass_records: 'id started_at finished_at status error_category config_json counts_json',
    requirements_verdicts: 'id job_posting_id state result_json error_category error_message failed_attempts failure_pending failure_candidate_hash backend model effort ' +
        'evaluator_version last_attempted_at completed_at profile_version created_at updated_at',
    runtime_secrets: 'name value base_url updated_at',
    runtime_settings: 'id provider_backend provider_base_url provider_model provider_effort requirements_backend ' +
        'requirements_base_url requirements_model requirements_effort triage_backend triage_base_url triage_model ' +
        'triage_effort requirements_call_cap requirements_workers triage_limit triage_spend_cap_usd feeds_enabled ' +
        'feed_categories browser_sources pass_interval_hours updated_at',
    status_history: 'id application_id status timestamp actor',
    triage_verdicts: 'id job_posting_id state verdict reasons_json result_json error_category failed_attempts model ' +
        'profile_version cost_usd last_attempted_at completed_at created_at updated_at',
    watchlist: 'id source slug name recipe created_at last_fetched_at last_fetch_status last_fetched last_stored ' +
        'last_new last_bodyless last_detail_failed last_desc_median',
}
// The indexes of the two tables: the old name, then what Prisma makes under the new names.
const INDEXES = [
    { old: 'watched_companies_source_slug_key', name: 'watchlist_source_slug_key', table: 'watchlist', columns: ['source', 'slug'], unique: 1 },
    { old: 'worker_runs_started_at_idx', name: 'pass_records_started_at_idx', table: 'pass_records', columns: ['started_at'], unique: 0 },
]

class Refusal extends Error {}

const all = (db, sql, ...args) => db.prepare(sql).all(...args)
const newTable = (name) => TABLES[name] ?? name
const newColumn = (table, name) => (newTable(table) === 'watchlist' && name === 'last_kept' ? 'last_stored' : name)
const tableNames = (db) => all(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .map((r) => r.name)

// true: the two tables still have their old names; false: they have the new ones.
function checkSchema(db) {
    const refuse = (why) => { throw new Refusal(`unknown schema (the earlier steps of the upgrade list come first): ${why}`) }
    const tables = tableNames(db)
    const old = tables.some((t) => t in TABLES)
    const want = Object.keys(COLUMNS).map((t) => (old ? Object.keys(TABLES).find((o) => TABLES[o] === t) ?? t : t))
    const missing = want.filter((t) => !tables.includes(t)), extra = tables.filter((t) => !want.includes(t))
    if (missing.length || extra.length) {
        refuse([missing.length && `no table ${missing.join(', ')}`, extra.length && `a table it does not know: ${extra.join(', ')}`]
            .filter(Boolean).join('; '))
    }
    for (const table of tables) {
        const have = all(db, 'SELECT name FROM pragma_table_info(?)', table).map((c) => c.name)
        // A table with its old name must have the old column, one with its new name the new one.
        const known = COLUMNS[newTable(table)].split(' ').map((c) => (old && table in TABLES && c === 'last_stored' ? 'last_kept' : c))
        if ([...have].sort().join(' ') !== [...known].sort().join(' ')) refuse(`the columns of ${table} are ${have.join(' ')}`)
    }
    const index = (name, table, unique, columns) => `${name} on ${table}(${columns.join(', ')})${unique ? ' unique' : ''}`
    const names = tables.filter((t) => Object.values(TABLES).includes(newTable(t)))
    const haveIndexes = names.flatMap((t) => all(db, 'SELECT name, "unique" FROM pragma_index_list(?)', t)
        .map((i) => index(i.name, newTable(t), i.unique, all(db, 'SELECT name FROM pragma_index_info(?) ORDER BY seqno', i.name).map((c) => c.name))))
    const wantIndexes = INDEXES.map((i) => index(old ? i.old : i.name, i.table, i.unique, i.columns))
    if (haveIndexes.sort().join('; ') !== wantIndexes.sort().join('; ')) refuse(`the indexes of ${names.join(' and ')} are ${haveIndexes.join('; ') || 'none'}`)
    const others = all(db, "SELECT type, name FROM sqlite_master WHERE type IN ('trigger', 'view')").map((r) => `${r.type} ${r.name}`)
    if (others.length) refuse(`it has ${others.join(', ')}`)
    const refs = tables.flatMap((t) => all(db, 'SELECT "table" AS target FROM pragma_foreign_key_list(?)', t)
        .filter((f) => names.includes(t) || names.includes(f.target)).map((f) => `${t} -> ${f.target}`))
    if (refs.length) refuse(`a foreign key from or to a table to rename: ${refs.join(', ')}`)
    return old
}

// node:sqlite cuts a text at a NUL byte (not in every Node 24), replaces invalid UTF-8 and throws on a large integer:
// such a value would be written back changed, or compared wrongly. Name its row instead.
function checkValues(db) {
    const refuse = (table, ids, why) => {
        if (ids.length) throw new Refusal(`${table}, row ${ids.join(', ')}: ${why}`)
    }
    for (const table of tableNames(db)) {
        for (const { name } of all(db, 'SELECT name FROM pragma_table_info(?)', table)) {
            refuse(table, all(db, `SELECT CAST(rowid AS TEXT) AS id FROM "${table}" WHERE typeof("${name}") = 'integer'
                AND "${name}" NOT BETWEEN ${Number.MIN_SAFE_INTEGER} AND ${Number.MAX_SAFE_INTEGER} ORDER BY rowid LIMIT 5`).map((r) => r.id),
            `${name} is an integer beyond 2^53`)
        }
    }
    for (const column of ['entity', 'payload']) {
        const ids = []
        for (const r of db.prepare(`SELECT id, typeof(${column}) AS type, hex(${column}) AS bytes, ${column} AS value FROM audit_log ORDER BY id`).iterate()) {
            if (r.type !== 'text' || r.value.includes('\0') || Buffer.from(r.value).toString('hex') !== r.bytes.toLowerCase()) ids.push(r.id)
        }
        refuse('audit_log', ids.slice(0, 5), `${column} is not clean text (a BLOB, a NUL byte or invalid UTF-8)`)
    }
}

// One audit row as it must be afterwards. A key in JSON text has `{` or `,` before its quote;
// inside a JSON string the quote would be escaped, so no value can look like one. Only the key
// changes, the rest of the payload keeps its bytes.
function rewritten(row) {
    const entity = newTable(row.entity)
    const payload = entity === 'watchlist' ? row.payload.replace(/([{,]\s*)"last_kept"(\s*:)/g, '$1"last_stored"$2') : row.payload
    return { ...row, entity, payload }
}

// Reads every row. `rows`: number and SHA-256 of each table's rows, by the table's new name,
// with the audit rows as `audit` returns them. `left`: where an old word is still in a text.
function read(db, audit) {
    const rows = {}, left = {}
    const changes = { entity: 0, payload: 0 }
    for (const table of tableNames(db)) {
        const hash = createHash('sha256')
        let n = 0
        for (const stored of db.prepare(`SELECT * FROM "${table}" ORDER BY rowid`).iterate()) {
            const row = table === 'audit_log' ? audit(stored) : stored
            for (const column of Object.keys(changes)) if (table === 'audit_log' && row[column] !== stored[column]) changes[column] += 1
            for (const [column, value] of Object.entries(row)) {
                if (typeof value === 'string' && OLD_WORDS.test(value)) left[`${table}.${column}`] = (left[`${table}.${column}`] ?? 0) + 1
            }
            hash.update(`${JSON.stringify(Object.values(row))}\n`)
            n += 1
        }
        rows[newTable(table)] = `${n} rows ${hash.digest('hex')}`
    }
    return { rows, changes, left }
}

// What the schema must say afterwards: each column's definition, every other object's SQL and
// the id counters, all under the new names.
function shape(db) {
    const two = new Set([...Object.keys(TABLES), ...Object.values(TABLES)])
    return JSON.stringify({
        columns: tableNames(db).map((t) => [newTable(t), all(db, `PRAGMA table_info("${t}")`)
            .map((c) => [c.cid, newColumn(t, c.name), c.type, c.notnull, c.dflt_value, c.pk])]).sort(),
        others: all(db, 'SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name').filter((o) => !two.has(o.tbl_name)),
        counters: all(db, 'SELECT name, CAST(seq AS TEXT) AS seq FROM sqlite_sequence').map((s) => [newTable(s.name), s.seq]).sort(),
    })
}

// Runs inside the caller's transaction; throws on anything unexpected.
function change(db, old, plan) {
    const expect = (what, got, want) => {
        if (got !== want) throw new Error(`${what}: expected ${want}, got ${got}`)
    }
    const before = shape(db)
    const broken = all(db, 'PRAGMA foreign_key_check').length
    if (old) {
        for (const i of INDEXES) db.exec(`DROP INDEX "${i.old}"`)
        for (const [from, to] of Object.entries(TABLES)) db.exec(`ALTER TABLE "${from}" RENAME TO "${to}"`)
        db.exec('ALTER TABLE "watchlist" RENAME COLUMN "last_kept" TO "last_stored"')
        for (const i of INDEXES) db.exec(`CREATE ${i.unique ? 'UNIQUE ' : ''}INDEX "${i.name}" ON "${i.table}"(${i.columns.map((c) => `"${c}"`).join(', ')})`)
    }
    const update = db.prepare('UPDATE audit_log SET entity = ?, payload = ? WHERE id = ?')
    for (const row of all(db, 'SELECT * FROM audit_log')) {
        const to = rewritten(row)
        if (to.entity !== row.entity || to.payload !== row.payload) expect('audit row', Number(update.run(to.entity, to.payload, row.id).changes), 1)
    }

    expect('an old table name', checkSchema(db), false)
    expect('the schema', shape(db), before)
    expect('an old name in the schema', all(db, 'SELECT name, sql FROM sqlite_master').filter((o) => OLD_WORDS.test(`${o.name} ${o.sql}`)).length, 0)
    const after = read(db, (row) => row).rows
    expect('tables', Object.keys(after).sort().join(' '), Object.keys(plan.rows).sort().join(' '))
    for (const [table, rows] of Object.entries(plan.rows)) expect(`the rows of ${table}`, after[table], rows)
    expect('foreign key violations', all(db, 'PRAGMA foreign_key_check').length, broken)
    expect('the integrity check', all(db, 'PRAGMA integrity_check').map((r) => r.integrity_check).join('; '), 'ok')
}

function run(path, apply) {
    const db = new DatabaseSync(path, { readOnly: !apply, timeout: 5000 })
    try {
        db.exec(apply ? 'BEGIN IMMEDIATE' : 'BEGIN')
        try {
            const old = checkSchema(db)
            checkValues(db)
            const plan = read(db, rewritten)
            const { entity, payload } = plan.changes
            const nothing = !old && !entity && !payload
            if (old) {
                for (const [from, to] of Object.entries(TABLES)) console.log(`Table ${from} -> ${to}: ${plan.rows[to].split(' ')[0]} rows`)
                console.log('Column watched_companies.last_kept -> watchlist.last_stored, and the index of each table')
            } else {
                // Zero where there were boards or passes: an accepted schema push made the tables anew.
                for (const to of Object.values(TABLES)) console.log(`Table ${to} (it has its new name): ${plan.rows[to].split(' ')[0]} rows`)
            }
            if (!nothing) console.log(`Audit rows to rewrite: ${entity} with an old table name, ${payload} with the key last_kept`)
            const left = Object.entries(plan.left).map(([where, n]) => `${where} (${n})`).join(', ')
            console.log(`Other stored text that holds an old name, left as it is: ${left || 'none'}`)
            if (apply && !nothing) change(db, old, plan)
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
    console.error('usage: rename-tables-389.mjs <path to applications.db> [--apply]')
    process.exit(2)
}
const apply = args.includes('--apply')
try {
    if (!existsSync(paths[0])) throw new Refusal(`${paths[0]} does not exist`)
    const path = realpathSync(paths[0])
    console.log(`${apply ? 'APPLY' : 'DRY RUN (nothing is written; --apply to change the database)'}: ${path}`)
    console.log({
        nothing: 'Nothing to do: the database has the new names.',
        dry_run: 'Nothing was written. --apply would go through.',
        applied: 'APPLIED. Checked before the commit: every table has the same rows, and no other value changed.',
    }[run(path, apply)])
} catch (e) {
    // SQLITE_BUSY (5) and SQLITE_LOCKED (6), with their extended codes.
    const busy = e.code === 'ERR_SQLITE_ERROR' && [5, 6].includes(e.errcode & 0xff)
    if (busy) console.error('BUSY: another process is writing to the database. Nothing was changed. Stop the worker and the web, and run again.')
    else console.error(`${e instanceof Refusal ? 'REFUSED' : 'FAILED'}, nothing was changed: ${e.message}`)
    process.exitCode = 1
}
