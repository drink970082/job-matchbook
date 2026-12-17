#!/usr/bin/env node
// One-shot (#472): clear job_postings.posted_at where it is not the source's date. Earlier
// versions stored the day a posting was first stored when the source gave no date.
//
//   node --no-warnings apps/web/prisma/clear-first-stored-dates-472.mjs /abs/path/applications.db           # dry run
//   node --no-warnings apps/web/prisma/clear-first-stored-dates-472.mjs /abs/path/applications.db --apply
//
// DELETE THIS FILE, its test (src/__tests__/clear-first-stored-dates.int.test.ts) and its entry
// in docs/PROGRESS.md once it has been applied to the one live install.
//
// Needs Node 24 (node:sqlite), run from a checkout: no npm install. Back up the database first,
// and stop the worker and the web.
//
// - A date is cleared only when it is the day the posting was first stored, and its source gives
//   none today: its adapter has no date and never had (NO_DATE_SOURCES), or its board is on the
//   watchlist with a recipe that maps no posted_at, in its list or its detail. Only the recipe
//   stored now is read: a date an earlier recipe of that board did map is cleared too when it
//   is that same day. The posting then says first seen that day.
// - Everything else stays: a source or recipe that can give a date, a recipe board that is no
//   longer on the watchlist or that the row does not name. Which of those dates are the stored
//   day for want of another cannot be recovered.
// - It prints counts only. The dry run opens the database read-only. --apply is one transaction
//   and changes no other column; a second run finds nothing.
import { existsSync, realpathSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

// The adapters of apps/worker/ats_worker/fetch/ that return no date for any posting, and never did.
const NO_DATE_SOURCES = ['icims', 'oracle', 'pinpoint', 'smartrecruiters', 'workable']
const RECIPE_SOURCES = ['browser', 'custom']
const NEEDED = { job_postings: ['id', 'source', 'company_slug', 'posted_at', 'created_at'], watchlist: ['source', 'slug', 'recipe'] }

class Refusal extends Error {}

// Whether a stored recipe maps a posting date. One that cannot be read may.
function mayGiveDate(text) {
    try {
        const recipe = JSON.parse(text)
        return [recipe.fields, recipe.detail?.fields ?? {}].some((fields) => 'posted_at' in fields)
    } catch {
        return true
    }
}

function run(path, apply) {
    const db = new DatabaseSync(path, { readOnly: !apply, timeout: 5000 })
    try {
        db.exec(apply ? 'BEGIN IMMEDIATE' : 'BEGIN')
        try {
            for (const [table, columns] of Object.entries(NEEDED)) {
                const have = db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map((c) => c.name)
                const missing = columns.filter((c) => !have.includes(c))
                if (missing.length) {
                    throw new Refusal(`unknown schema (the rename of the two tables comes first): ${have.length
                        ? `${table} has no ${missing.join(', ')}` : `no table ${table}`}`)
                }
            }
            const undated = new Set(db.prepare('SELECT source, slug, recipe FROM watchlist').all()
                .filter((b) => RECIPE_SOURCES.includes(b.source) && !mayGiveDate(b.recipe)).map((b) => JSON.stringify([b.source, b.slug])))
            const ids = [], cleared = {}
            let left = 0
            for (const p of db.prepare(`SELECT id, source, company_slug FROM job_postings
                WHERE posted_at = substr(created_at, 1, 10) ORDER BY id`).all()) {
                if (NO_DATE_SOURCES.includes(p.source) || undated.has(JSON.stringify([p.source, p.company_slug]))) {
                    ids.push(p.id)
                    cleared[p.source] = (cleared[p.source] ?? 0) + 1
                } else left += 1
            }
            console.log(`Dates to clear: ${ids.length}${ids.length ? ` (${Object.entries(cleared).sort().map(([s, n]) => `${s} ${n}`).join(', ')})` : ''}`)
            console.log(`Dates that are the first stored day and stay, as the source may have given them: ${left}`)
            if (apply && ids.length) {
                const { changes } = db.prepare('UPDATE job_postings SET posted_at = NULL WHERE id IN (SELECT value FROM json_each(?))')
                    .run(JSON.stringify(ids))
                if (Number(changes) !== ids.length) throw new Error(`expected ${ids.length} changed rows, got ${changes}`)
            }
            db.exec(apply && ids.length ? 'COMMIT' : 'ROLLBACK')
            return !ids.length ? 'nothing' : apply ? 'applied' : 'dry_run'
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
    console.error('usage: clear-first-stored-dates-472.mjs <path to applications.db> [--apply]')
    process.exit(2)
}
const apply = args.includes('--apply')
try {
    if (!existsSync(paths[0])) throw new Refusal(`${paths[0]} does not exist`)
    const path = realpathSync(paths[0])
    console.log(`${apply ? 'APPLY' : 'DRY RUN (nothing is written; --apply to change the database)'}: ${path}`)
    console.log({
        nothing: 'Nothing to do: no stored date is known not to be the source\'s.',
        dry_run: 'Nothing was written. --apply would go through.',
        applied: 'APPLIED.',
    }[run(path, apply)])
} catch (e) {
    // SQLITE_BUSY (5) and SQLITE_LOCKED (6), with their extended codes.
    const busy = e.code === 'ERR_SQLITE_ERROR' && [5, 6].includes(e.errcode & 0xff)
    if (busy) console.error('BUSY: another process is writing to the database. Nothing was changed. Stop the worker and the web, and run again.')
    else console.error(`${e instanceof Refusal ? 'REFUSED' : 'FAILED'}, nothing was changed: ${e.message}`)
    process.exitCode = 1
}
