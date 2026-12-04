#!/usr/bin/env node
// One-shot rename of the pass record's tally keys (#320, A19): in every
// `worker_runs.counts_json`, `fetch.discarded` -> `fetch.cut`, `fetch.discarded_by_reason`
// -> `fetch.cut_by_reason`, each feed's `discarded` -> `cut`, and `triage.keep` / `skip`
// -> `triage.kept` / `cut`. A worker from #320 on writes the new keys; run this after it is
// deployed. Node 24's built-in node:sqlite, no dependency:
//
//   node apps/web/prisma/migrate-pass-record-320.mjs /abs/path/applications.db           # dry run
//   node apps/web/prisma/migrate-pass-record-320.mjs /abs/path/applications.db --apply
//
// - Dry run (default): opens the database read-only and prints the rows it would rewrite.
// - --apply: one transaction. Safe to re-run: a row with no old key is left as it is, so a
//   second run rewrites nothing. A row whose `counts_json` is not a JSON object is left
//   as stored (the web reads it as empty either way).
// - Refuses, writing nothing, when one object holds both an old key and its new one.
import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const FETCH = { discarded: 'cut', discarded_by_reason: 'cut_by_reason' }
const FEED = { discarded: 'cut' }
const TRIAGE = { keep: 'kept', skip: 'cut' }

class Refusal extends Error {}

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v)

// Renames in place; the keys renamed, as `path.old`.
function renameKeys(obj, map, path, renamed) {
    if (!isObject(obj)) return
    for (const [from, to] of Object.entries(map)) {
        if (!(from in obj)) continue
        if (to in obj) throw new Refusal(`${path} holds both \`${from}\` and \`${to}\``)
        obj[to] = obj[from]
        delete obj[from]
        renamed.push(`${path}.${from}`)
    }
}

// The worker's own form (db._json: sorted keys, no spaces).
const sorted = (v) => Array.isArray(v) ? v.map(sorted)
    : isObject(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v

// The new counts_json of one row, or null when it needs no change.
function migrateCounts(raw, id) {
    let counts
    try { counts = JSON.parse(raw) } catch { return null }
    if (!isObject(counts)) return null
    const renamed = []
    renameKeys(counts.fetch, FETCH, `run ${id} fetch`, renamed)
    if (isObject(counts.feed)) {
        for (const [name, feed] of Object.entries(counts.feed)) renameKeys(feed, FEED, `run ${id} feed.${name}`, renamed)
    }
    renameKeys(counts.triage, TRIAGE, `run ${id} triage`, renamed)
    return renamed.length ? { json: JSON.stringify(sorted(counts)), renamed } : null
}

function plan(db) {
    const rows = db.prepare('SELECT id, status, counts_json FROM worker_runs ORDER BY id').all()
    const changes = []
    for (const r of rows) {
        const next = migrateCounts(r.counts_json, r.id)
        if (next) changes.push({ id: Number(r.id), status: r.status, ...next })
    }
    return { rows: rows.length, changes }
}

function run(path, { apply = false } = {}) {
    if (!existsSync(path)) throw new Refusal(`${path} does not exist`)
    const ro = new DatabaseSync(path, { readOnly: true })
    let dry
    try { dry = plan(ro) } finally { ro.close() }
    if (!apply || !dry.changes.length) return { status: dry.changes.length ? 'dry_run' : 'nothing_to_do', ...summary(dry) }
    const db = new DatabaseSync(path)
    try {
        db.exec('PRAGMA busy_timeout = 5000')
        db.exec('BEGIN IMMEDIATE')
        try {
            const now = plan(db)
            const update = db.prepare('UPDATE worker_runs SET counts_json = ? WHERE id = ?')
            for (const c of now.changes) update.run(c.json, c.id)
            db.exec('COMMIT')
            return { status: 'migrated', ...summary(now) }
        } catch (e) {
            db.exec('ROLLBACK')
            throw e
        }
    } finally {
        db.close()
    }
}

function summary({ rows, changes }) {
    const keys = {}
    for (const c of changes) {
        for (const k of c.renamed) {
            // A feed's name may hold a dot: the renamed key is the last segment.
            const key = k.replace(/^run \d+ /, '').replace(/^feed\..*\.(\w+)$/, 'feed.*.$1')
            keys[key] = (keys[key] ?? 0) + 1
        }
    }
    return { rows, rewritten: changes.length, keys, running: changes.filter((c) => c.status === 'running').map((c) => c.id) }
}

function print(r) {
    const head = { nothing_to_do: 'Nothing to do: no pass record holds an old key.',
        dry_run: 'DRY RUN (nothing written; --apply to rewrite).', migrated: 'MIGRATED.' }[r.status]
    console.log(head)
    console.log(`worker_runs rows: ${r.rows}; rewritten: ${r.rewritten}`)
    for (const [k, n] of Object.entries(r.keys)) console.log(`  ${k}: ${n}`)
    if (r.running.length) {
        console.log(`Note: run(s) ${r.running.join(', ')} are still 'running'. A pass from a worker older than ` +
            '#320 writes the old keys again when it finishes: run this again after it does.')
    }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    const args = process.argv.slice(2)
    const path = args.find((a) => !a.startsWith('--'))
    const unknownFlags = args.filter((a) => a.startsWith('--') && a !== '--apply' && a !== '--json')
    if (!path || unknownFlags.length) {
        console.error('usage: migrate-pass-record-320.mjs <path to applications.db> [--apply] [--json]')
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
