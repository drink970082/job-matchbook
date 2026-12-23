import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/db'
import { checkedDate } from '@/lib/application-rules'
import { normalizeTitle } from '@/lib/application-match'
import { MAX_OVERRIDE_REASON, writeOverride } from '@/lib/override-write'
import { postingKey, postingUrlKey } from '@/lib/posting-url'
import { Refusal, refused } from '@/lib/refusal'
import { sanitizeUrl } from '@/lib/sanitize-url'
import { CLIENT_SOURCE } from '@/lib/sources'

// A posting an AI client found (#570, docs/specs/2026-12-22-add-posting.md), for MCP add_posting
// only: not a 'use server' module, and the actor is always mcp, so a browser cannot store one.
//
// One posting from the client's own text: nothing is fetched for it. A job URL that carries its
// board adapter's id gets that board's key (lib/posting-url.ts), so a later list of the board, or
// the feed, meets the same row; any other URL is a `client` posting keyed by postingUrlKey. The
// answer is a stored posting with that key, or one whose URL has that postingUrlKey and whose
// title is the same: it is returned whatever its state, and nothing is written. A `client` key
// stored with another title is refused: the URL names a page of several postings. The title
// lists and the maximum age do not apply: they choose what a pass collects. Both stages do: it is
// stored in progress. `cut_reason` stores the human's cut with it, in the same transaction.

export interface NewPosting {
    url: string
    company_name: string
    job_title: string
    description: string
    location?: string
    posted_at?: string
    cut_reason?: string
}

const ACTOR = 'mcp' as const
const MAX_DESCRIPTION = 100_000
const MAX_FIELD = 300

function field(value: unknown, name: string, max = MAX_FIELD): string {
    const text = typeof value === 'string' ? value.trim() : ''
    if (!text) throw new Refusal(`${name} is required`)
    if (text.length > max) throw new Refusal(`${name} is over ${max} characters`)
    return text
}

const sameTitle = (a: string, b: string) => (normalizeTitle(a) || a.trim()) === (normalizeTitle(b) || b.trim())

async function findStored(tx: Prisma.TransactionClient, key: { source: string; external_id: string }, urlKey: string, title: string) {
    const byKey = await tx.job_postings.findUnique({ where: { source_external_id: key }, select: { id: true, job_title: true } })
    if (byKey) {
        if (key.source === CLIENT_SOURCE && !sameTitle(byKey.job_title, title)) {
            throw new Refusal(`job ${byKey.id} ("${byKey.job_title}") is stored with this URL, which names no single ` +
                "posting: give the posting's own URL")
        }
        return { id: byKey.id, matched_by: 'key' as const }
    }
    // The same page stored under another key, a board's row of a Workday posting say: the same
    // posting only when the title is the same too.
    const rows = await tx.job_postings.findMany({ select: { id: true, job_url: true, job_title: true }, orderBy: { id: 'asc' } })
    const byUrl = rows.find((r) => postingUrlKey(r.job_url) === urlKey && sameTitle(r.job_title, title))
    return byUrl ? { id: byUrl.id, matched_by: 'url' as const } : null
}

type Answer = { success: true; data: { added: boolean; id: number; matched_by: 'key' | 'url' | null } }

export async function addPosting(input: NewPosting): Promise<Answer | { success: false; error: string }> {
    try {
        const url = field(input?.url, 'url', 2000)
        const urlKey = postingUrlKey(url)
        if (!urlKey) throw new Refusal('url must be an http(s) URL')
        const fields = {
            company_name: field(input.company_name, 'company_name'),
            job_title: field(input.job_title, 'job_title'),
            description: field(input.description, 'description', MAX_DESCRIPTION),
            location: input.location?.trim() ? field(input.location, 'location') : null,
            posted_at: input.posted_at === undefined ? null : checkedDate(input.posted_at),
        }
        const cut = input.cut_reason?.trim() || null
        if (cut && cut.length > MAX_OVERRIDE_REASON) throw new Refusal(`cut_reason is over ${MAX_OVERRIDE_REASON} characters`)
        const board = postingKey(url)
        const key = board ? { source: board.source, external_id: board.external_id } : { source: CLIENT_SOURCE, external_id: urlKey }

        const write = () => prisma.$transaction(async (tx): Promise<Answer> => {
            const stored = await findStored(tx, key, urlKey, fields.job_title)
            if (stored) return { success: true, data: { added: false, ...stored } }
            const at = new Date().toISOString()
            const row = await tx.job_postings.create({ data: {
                ...key, company_slug: board?.slug ?? null, job_url: url, ...fields, created_at: at, added_by: ACTOR,
            } })
            const { description, ...shown } = row
            await tx.audit_log.create({ data: {
                at, actor: ACTOR, action: 'add', entity: 'job_postings', entity_id: row.id,
                payload: JSON.stringify({ ...shown, job_url: sanitizeUrl(row.job_url), description_chars: Array.from(description).length }),
            } })
            if (cut) await writeOverride(tx, row.id, null, { decision: 'cut', reason: cut, actor: ACTOR }, ACTOR)
            return { success: true, data: { added: true, id: row.id, matched_by: null } }
        })
        try {
            return await write()
        } catch (error) {
            // A pass stored the same key since the read: that row is the answer.
            if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return await write()
            throw error
        }
    } catch (error) {
        return refused(error)
    }
}
