'use server'

import { prisma } from '@/lib/db'
import { type Actor } from '@/lib/constants'
import { VALID_SOURCES, RECIPE_SOURCES } from '@/lib/sources'
import { checkedActor } from '@/lib/action-helpers'
import { Refusal, refused } from '@/lib/refusal'
import { maybePhenom, NEEDS_RECIPE, resolveBoardUrl, SLUG_OK } from '@/lib/board-url'
import { recipeErrors } from '@/lib/recipe-schema'
import { askBoardCheck, boardCheckAnswer } from '@/lib/board-check'
import { boardHealth } from '@/lib/board-health'
import { latestPass } from '@/lib/latest-pass'
import { parseObject } from '@/lib/pass-record'

// --- Watchlist (DB-backed; the worker fetches these companies in full) ------
// The watchlist is DB-owned. The Sources tab and
// the MCP tools add (by careers URL or source+slug) and remove through these actions
// (#208); /api/v1/watchlist, onboard-board's route, adds through the same one. The web alone
// puts a removed board back and changes a board's address or name (#558).

type WatchlistRow = { id: number; source: string; slug: string; name: string; recipe: string | null; created_at: string }

function watchlistAudit(actor: Actor, action: 'add' | 'remove' | 'update', row: WatchlistRow, before?: WatchlistRow) {
    return {
        at: new Date().toISOString(), actor, action,
        entity: 'watchlist', entity_id: row.id, payload: JSON.stringify(before ? { before, after: row } : row),
    }
}

// The watchlist with each board's postings fetched in the last 30 days (the MCP
// list_sources figure: same source + company_slug, by created_at) and its last-pass
// record and whether it has any stored posting as one `health` state (lib/board-health.ts, the rule MCP applies too). A string
// compare against toISOString(): it agrees with MCP's ats_instant_cmp because the worker
// writes created_at as canonical UTC `...T..:..:..sssZ`; a hand-made non-UTC value could differ.
export async function getWatchlist() {
    const cutoff = new Date(Date.now() - 30 * 86_400_000).toISOString()
    const [rows, total, counts, recipeBoards] = await Promise.all([
        prisma.watchlist.findMany({ orderBy: { name: 'asc' } }),
        prisma.watchlist.count(),
        prisma.job_postings.groupBy({ by: ['source', 'company_slug'], where: { created_at: { gte: cutoff } }, _count: true }),
        prisma.job_postings.groupBy({ by: ['source', 'company_slug'], where: { source: { in: [...RECIPE_SOURCES] } } }),
    ])
    const n = new Map(counts.map((c) => [`${c.source}/${c.company_slug}`, c._count]))
    const stored = new Set(recipeBoards.map((c) => `${c.source}/${c.company_slug}`))
    return { data: rows.map((r) => ({
        ...r, postings_30d: n.get(`${r.source}/${r.slug}`) ?? 0, health: boardHealth(r, stored.has(`${r.source}/${r.slug}`)),
    })), total }
}

// A browser-recipe board is fetched only while browser sources are on (Settings,
// Sources); the web reads what the latest pass ran with from its record (#233). The
// flag never refuses an add: the row is valid and waits for it.
async function browserWarning(source: string): Promise<string | null> {
    if (source !== 'browser') return null
    const on = (await latestPass())?.config.browser_sources
    if (on === true) return null
    return (on === false ? 'Browser sources were off in the latest worker pass'
        : 'The latest worker pass did not record whether browser sources are on, or none has run')
        + ': the worker skips this board unless browser sources are on (Settings, Sources).'
}

// A watchlist add by careers/job URL (resolved by lib/board-url.ts, for the web, MCP
// and /api/v1/watchlist alike) or by explicit source + slug. It does not read the board: the web
// cannot. Its callers check first (#558): `dryRun` runs every rule and returns the resolved board
// without adding it, then the worker reads that board's list (lib/board-check.ts), and a board
// that did not pass is added only when the user says so. A browser board carries a
// `warning` in the returned data, dry run included, unless the flag is known to be on.
// A board's name and address, trimmed, or why they cannot be stored.
function boardFields(input: { source?: string; slug?: string; name?: string }) {
    const source = (input.source ?? '').trim()
    const slug = (input.slug ?? '').trim()
    const name = (input.name || '').trim()
    if (!source || !slug || !name) throw new Refusal('source, slug, and name are required')
    // Slug is interpolated into a fetch URL host/path in the worker
    // (e.g. https://{slug}.icims.com). Allow alnum . _ - and single '/'-joined
    // segments (workday "tenant/dc/site", phenom "host/domain"), one host label for a
    // subdomain source (icims, pinpoint); block host-injection
    // metacharacters (@ : ? # % \ whitespace) and path traversal.
    if (!SLUG_OK(slug, source)) throw new Refusal('slug contains invalid characters')
    if (!(VALID_SOURCES as readonly string[]).includes(source)) throw new Refusal(`Unknown source: ${source}`)
    return { source, slug, name }
}

export async function addToWatchlist(input: {
    url?: string
    source?: string
    slug?: string
    name: string
    recipe?: string
    dryRun?: boolean
}, actor: Actor = 'web') {
    try {
        checkedActor(actor)
        const url = (input.url || '').trim()
        if (url && (input.source || input.slug)) return { success: false, error: 'give a url or a source and slug, not both' }
        const phenom = maybePhenom(url)
        const resolved = resolveBoardUrl(url) ?? (phenom && !phenom.guessed ? phenom : null)
        if (url && !resolved) return { success: false, error: NEEDS_RECIPE }
        const { source, slug, name } = boardFields({ source: resolved?.source ?? input.source, slug: resolved?.slug ?? input.slug, name: input.name })
        const recipeRaw = (input.recipe || '').trim()

        // custom/browser rows are recipe-driven: parse the JSON and require it.
        let recipe: string | null = null
        if (recipeRaw) {
            let parsed: unknown
            try {
                parsed = JSON.parse(recipeRaw)
            } catch {
                return { success: false, error: 'recipe must be valid JSON' }
            }
            if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
                return { success: false, error: 'recipe must be a JSON object' }
            }
            recipe = JSON.stringify(parsed)   // store normalized JSON
        }
        if ((RECIPE_SOURCES as readonly string[]).includes(source) && !recipe) {
            return { success: false, error: `source '${source}' requires a recipe (JSON object)` }
        }
        const recipeErrs = recipe ? recipeErrors(source, JSON.parse(recipe)) : []
        if (recipeErrs.length) {
            return { success: false, error: `invalid ${source} recipe: ${recipeErrs.join('; ')}` }
        }

        const existing = await prisma.watchlist.findFirst({
            where: { source, slug },
        })
        if (existing) {
            return { success: false, error: `${source}/${slug} is already on the watchlist` }
        }
        const warning = await browserWarning(source)
        const warned = warning ? { warning } : {}
        if (input.dryRun) return { success: true, data: { source, slug, name, recipe, ...warned } }

        const created = await prisma.$transaction(async (tx) => {
            const row = await tx.watchlist.create({
                data: { source, slug, name, recipe, created_at: new Date().toISOString() },
            })
            await tx.audit_log.create({ data: watchlistAudit(actor, 'add', row) })
            return row
        })
        return { success: true, data: { ...created, ...warned } }
    } catch (error) {
        return refused(error)
    }
}

// Ask the worker to read a board that is not on the watchlist, after every rule an add runs. The
// answer comes through getBoardCheck: a page's server actions run one at a time, so none waits.
export async function requestBoardCheck(input: { source: string; slug: string; name: string }) {
    const board = await addToWatchlist({ ...input, dryRun: true })
    if (!board.success || !board.data) return { success: false as const, error: board.error ?? 'request failed' }
    const { source, slug, name } = board.data
    return { success: true as const, data: { check: await askBoardCheck({ source, slug, name }) } }
}

// Null while the worker has time left to answer (boardCheckAnswer).
export async function getBoardCheck(check: number) {
    return boardCheckAnswer(check)
}

// `change` is the audit row, which putBackBoard takes.
export async function removeFromWatchlist(id: number, actor: Actor = 'web') {
    try {
        checkedActor(actor)
        // The full row goes into the audit so the removal can be put back from the web.
        const { row, change } = await prisma.$transaction(async (tx) => {
            const row = await tx.watchlist.delete({ where: { id } })
            const audit = await tx.audit_log.create({ data: watchlistAudit(actor, 'remove', row) })
            return { row, change: audit.id }
        })
        return { success: true, data: row, change }
    } catch (error: any) {
        if (error?.code === 'P2025') return { success: false, error: `Watchlist entry ${id} not found` }
        return refused(error)
    }
}

// Put a removed board back as its removal recorded it, recipe included (#558). Not checked: it was
// on the list, and the worker checks no recipe board. A new row: health starts at never fetched.
// Rows of an earlier version carry the table's old name.
export async function putBackBoard(change: number) {
    const row = await prisma.audit_log.findUnique({ where: { id: change } })
    if (!row || row.action !== 'remove' || !['watchlist', 'watched_companies'].includes(row.entity)) {
        return { success: false, error: 'That change removed no board' }
    }
    const p = parseObject(row.payload)
    const text = (v: unknown) => (typeof v === 'string' ? v : undefined)
    return addToWatchlist({ source: text(p.source), slug: text(p.slug), name: text(p.name) ?? text(p.slug) ?? '', recipe: text(p.recipe) })
}

const NEVER_FETCHED = { last_fetched_at: null, last_fetch_status: null, last_fetched: null, last_stored: null,
    last_new: null, last_bodyless: null, last_detail_failed: null, last_desc_median: null }

// Change a board's name, and its address when the company moved (#558). Same row, so its last-pass
// record is cleared with the old address. The stored postings are not touched: they keep the
// company_slug they were found under, so none is deleted, closed or tied to a board that may not
// list it. A recipe board's address is in its recipe: only its name changes here.
export async function editBoard(id: number, input: { source: string; slug: string; name: string }) {
    try {
        const { source, slug, name } = boardFields(input)
        const data = await prisma.$transaction(async (tx) => {
            const before = await tx.watchlist.findUnique({ where: { id } })
            if (!before) throw new Refusal(`Watchlist entry ${id} not found`)
            const moved = before.source !== source || before.slug !== slug
            if (!moved && before.name === name) return before
            if (moved && [before.source, source].some((s) => (RECIPE_SOURCES as readonly string[]).includes(s))) {
                throw new Refusal('the address of a board with a recipe is in the recipe: set it up again with the onboard-board skill')
            }
            if (moved && await tx.watchlist.findFirst({ where: { source, slug } })) {
                throw new Refusal(`${source}/${slug} is already on the watchlist`)
            }
            const after = await tx.watchlist.update({ where: { id }, data: { source, slug, name, ...(moved && NEVER_FETCHED) } })
            await tx.audit_log.create({ data: watchlistAudit('web', 'update', after, before) })
            return after
        })
        return { success: true as const, data }
    } catch (error) {
        return refused(error)
    }
}
