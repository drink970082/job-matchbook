'use server'

import { prisma } from '@/lib/db'
import { type Actor } from '@/lib/constants'
import { VALID_SOURCES, RECIPE_SOURCES } from '@/lib/sources'
import { checkedActor } from '@/lib/action-helpers'
import { refused } from '@/lib/refusal'
import { resolveBoardUrl, SLUG_OK } from '@/lib/board-url'
import { recipeErrors } from '@/lib/recipe-schema'
import { type BoardCheck, checkState } from '@/lib/board-check'
import { boardHealth } from '@/lib/board-health'
import { latestPass } from '@/lib/latest-pass'

// --- Watchlist (DB-backed; the worker fetches these companies in full) ------
// The watchlist is DB-owned. The Sources tab and
// the MCP tools add (by careers URL or source+slug) and remove through these actions
// (#208); /api/v1/watchlist, onboard-board's route, adds through the same one.

type WatchlistRow = { id: number; source: string; slug: string; name: string; recipe: string | null; created_at: string }

function watchlistAudit(actor: Actor, action: 'add' | 'remove', row: WatchlistRow) {
    return {
        at: new Date().toISOString(), actor, action,
        entity: 'watchlist', entity_id: row.id, payload: JSON.stringify(row),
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

// The board check of each board added in the Sources tab that no pass has fetched yet, by
// watchlist id (#415). A check belongs to the add that made it: it carries that row's
// `created_at`, so an older answer for a board removed and added again is not shown.
export async function getBoardChecks(): Promise<Record<number, BoardCheck>> {
    const rows = await prisma.watchlist.findMany({ where: { last_fetch_status: null }, orderBy: { created_at: 'asc' },
        select: { id: true, source: true, slug: true, created_at: true } })
    if (!rows.length) return {}
    const checks = await prisma.board_checks.findMany({ where: { requested_at: { gte: rows[0].created_at } } })
    const of = new Map(checks.map((c) => [JSON.stringify([c.source, c.slug, c.requested_at]), c]))
    return Object.fromEntries(rows.flatMap((r) => {
        const check = of.get(JSON.stringify([r.source, r.slug, r.created_at]))
        return check ? [[r.id, checkState(check)]] : []
    }))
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
// and /api/v1/watchlist alike) or by explicit source + slug. The web cannot fetch a board, so a
// web add is unverified. With `check` (the Sources tab) it asks the worker daemon to read the
// board's list, after the add and without waiting; the add stands whatever comes of it. `dryRun` runs every check and returns the resolved board without
// adding it: MCP add_source calls it, has the worker read that board's list through its
// adapter (lib/board-check.ts), and adds only a board that lists postings (#231). A browser board carries a
// `warning` in the returned data, dry run included, unless the flag is known to be on.
const NEEDS_RECIPE = 'This site needs a custom recipe - set it up from your AI client with the onboard-board skill.'

export async function addToWatchlist(input: {
    url?: string
    source?: string
    slug?: string
    name: string
    recipe?: string
    dryRun?: boolean
    check?: boolean
}, actor: Actor = 'web') {
    try {
        checkedActor(actor)
        const url = (input.url || '').trim()
        if (url && (input.source || input.slug)) return { success: false, error: 'give a url or a source and slug, not both' }
        const resolved = url ? resolveBoardUrl(url) : null
        if (url && !resolved) return { success: false, error: NEEDS_RECIPE }
        const source = (resolved?.source ?? input.source ?? '').trim()
        const slug = (resolved?.slug ?? input.slug ?? '').trim()
        const name = (input.name || '').trim()
        const recipeRaw = (input.recipe || '').trim()
        if (!source || !slug || !name) {
            return { success: false, error: 'source, slug, and name are required' }
        }
        // Slug is interpolated into a fetch URL host/path in the worker
        // (e.g. https://{slug}.icims.com). Allow alnum . _ - and single '/'-joined
        // segments (workday "tenant/dc/site", phenom "host/domain"), one host label for a
        // subdomain source (icims, pinpoint); block host-injection
        // metacharacters (@ : ? # % \ whitespace) and path traversal.
        if (!SLUG_OK(slug, source)) {
            return { success: false, error: 'slug contains invalid characters' }
        }
        if (!(VALID_SOURCES as readonly string[]).includes(source)) {
            return { success: false, error: `Unknown source: ${source}` }
        }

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
        // The worker checks no recipe board (verify_board): it would answer with a refusal.
        if (input.check && !recipe) {
            await prisma.board_checks.create({ data: { source, slug, name, requested_at: created.created_at } })
                .catch((error) => console.error('board check not requested:', error))
        }
        return { success: true, data: { ...created, ...warned } }
    } catch (error) {
        return refused(error)
    }
}

export async function removeFromWatchlist(id: number, actor: Actor = 'web') {
    try {
        checkedActor(actor)
        // The full row goes into the audit so the removal can be re-added from web.
        const removed = await prisma.$transaction(async (tx) => {
            const row = await tx.watchlist.delete({ where: { id } })
            await tx.audit_log.create({ data: watchlistAudit(actor, 'remove', row) })
            return row
        })
        return { success: true, data: removed }
    } catch (error: any) {
        if (error?.code === 'P2025') return { success: false, error: `Watchlist entry ${id} not found` }
        return refused(error)
    }
}
