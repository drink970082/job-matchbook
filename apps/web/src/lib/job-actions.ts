'use server'

import { FACTS, postingFacts } from '@/lib/posting-facts'
import { prisma } from '@/lib/db'
import { Prisma } from '@prisma/client'
import { type Actor } from '@/lib/constants'
import { todayISO } from '@/lib/utils'
import { Refusal, refused } from '@/lib/refusal'
import { sourceLifecycleSummary } from '@/lib/source-lifecycle'
import { checkedActor, likeLiteral } from '@/lib/action-helpers'
import { checkedDate, createApplication, duplicateError, findDuplicate, unlinkedApplications, CATEGORY_FALLBACK } from '@/lib/application-rules'
import { bestApplication } from '@/lib/application-match'
import { MAX_OVERRIDE_REASON, postingState, writeOverride, type OverrideRow, type OverrideValue } from '@/lib/override-write'
import { POSTING_STATES, STATE_SQL } from '@/lib/posting-state.mjs'
import { postingReason } from '@/lib/posting-reason'

// A stored posting's state, derived in one place: lib/posting-state.mjs.
export type PostingState = (typeof POSTING_STATES)[number]
export type JobSearchScope = 'metadata' | 'all_text'

// The web and MCP list one state at a time; `kept` (the default) is the remaining set.
export interface JobPostingsFilter {
    state?: PostingState
    search?: string
    searchScope?: JobSearchScope
    newSince?: string // an ISO instant: first stored or judged at or after it
    postedSince?: string // YYYY-MM-DD, the viewer's local cutoff date (inclusive), on POSTED_DAY_SQL
    page?: number
    size?: number
}

const JOB_SEARCH_SCOPES: readonly JobSearchScope[] = ['metadata', 'all_text']
const JOB_FILTER_KEYS = new Set(['state', 'search', 'searchScope', 'postedSince', 'newSince', 'page', 'size'])
const MAX_JOB_SEARCH_CHARS = 200

function validateJobPostingsFilter(filter: unknown): asserts filter is JobPostingsFilter {
    if (!filter || typeof filter !== 'object' || Array.isArray(filter)) {
        throw new Error('Job filters must be an object')
    }
    const value = filter as Record<string, unknown>
    for (const key of Object.keys(value)) {
        if (!JOB_FILTER_KEYS.has(key)) throw new Error(`Unsupported job filter: ${key}`)
    }
    if (value.state !== undefined && !(POSTING_STATES as readonly unknown[]).includes(value.state)) {
        throw new Error('Unsupported posting state')
    }
    if (value.postedSince !== undefined && (typeof value.postedSince !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.postedSince))) {
        throw new Error('postedSince must be a YYYY-MM-DD date')
    }
    if (value.newSince !== undefined && (typeof value.newSince !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value.newSince))) {
        throw new Error('newSince must be an ISO instant')
    }
    if (value.searchScope !== undefined && (typeof value.searchScope !== 'string' || !JOB_SEARCH_SCOPES.includes(value.searchScope as JobSearchScope))) {
        throw new Error('Search scope must be metadata or all_text')
    }
    if (value.search !== undefined && typeof value.search !== 'string') throw new Error('Search must be text')
    checkedSearch(value.search as string | undefined)
    if (value.page !== undefined && (typeof value.page !== 'number' || !Number.isFinite(value.page))) {
        throw new Error('Page must be a finite number')
    }
    if (value.size !== undefined && (typeof value.size !== 'number' || !Number.isFinite(value.size))) {
        throw new Error('Page size must be a finite number')
    }
}


function checkedSearch(value: string | undefined): string {
    const search = value ?? ''
    if (search.length > MAX_JOB_SEARCH_CHARS) {
        throw new Error(`Search must be ${MAX_JOB_SEARCH_CHARS} characters or fewer`)
    }
    return search
}

// The profile version the verdict was judged under: triage's when it completed, else
// the requirements stage's.
const PROFILE_VERSION_SQL = `CASE WHEN j.state='complete' THEN j.profile_version ELSE s.profile_version END`

// The job_postings columns the inventory returns. Named, never `p.*`: a database keeps a
// column the schema has dropped until its operator pushes the schema, and an unnamed column
// would reach the client.
const POSTING_COLUMNS = [
    'id', 'source', 'external_id', 'company_slug', 'company_name', 'job_title', 'location',
    'job_url', 'description', 'verdict', 'verdict_at', 'application_id',
    'created_at', 'posted_at', 'added_by', 'source_state', 'source_last_seen_at',
    'source_absent_count', 'source_last_check_attempted_at', 'source_last_checked_at',
    'source_last_check_outcome', 'source_last_check_error_category',
] as const satisfies readonly (keyof Prisma.job_postingsGetPayload<{}>)[]
// And every schema column is listed: a column added to the schema fails the build here
// until it is named above, instead of silently missing from the inventory.
type UnlistedPostingColumn = Exclude<keyof Prisma.job_postingsGetPayload<{}>, (typeof POSTING_COLUMNS)[number]>
const allPostingColumnsListed: [UnlistedPostingColumn] extends [never] ? true : UnlistedPostingColumn = true
void allPostingColumnsListed
const POSTING_COLUMNS_SQL = POSTING_COLUMNS.map((column) => `p.${column}`).join(', ')

// The day the list is ordered and filtered on: the source's posted date, or, when it gives
// none, the day the posting was first stored (#472), so it neither sinks nor drops out. Both
// are YYYY-MM-DD text: posted_at is stored as one, created_at is an ISO timestamp in UTC.
const POSTED_DAY_SQL = 'COALESCE(p.posted_at, substr(p.created_at, 1, 10))'

const FROM_SQL = `FROM job_postings p
    LEFT JOIN requirements_verdicts s ON s.job_posting_id=p.id
    LEFT JOIN triage_verdicts j ON j.job_posting_id=p.id
    LEFT JOIN overrides o ON o.job_posting_id=p.id`

function jobsWhereSql(filter: JobPostingsFilter): Prisma.Sql {
    validateJobPostingsFilter(filter)
    const search = checkedSearch(filter.search)
    const searchScope = filter.searchScope ?? 'metadata'
    const state = filter.state ?? 'kept'
    const clauses: Prisma.Sql[] = [Prisma.sql`(${Prisma.raw(STATE_SQL)}) = ${state}`]
    if (filter.postedSince) clauses.push(Prisma.sql`${Prisma.raw(POSTED_DAY_SQL)} >= ${filter.postedSince}`)
    if (filter.newSince) clauses.push(Prisma.sql`(p.created_at >= ${filter.newSince} OR p.verdict_at >= ${filter.newSince})`)
    if (search) {
        const pattern = likeLiteral(search)
        const bodyClause = searchScope === 'all_text'
            ? Prisma.sql` OR p.description LIKE ${pattern} ESCAPE '!'`
            : Prisma.empty
        clauses.push(Prisma.sql`(
            p.job_title LIKE ${pattern} ESCAPE '!'
            OR p.company_name LIKE ${pattern} ESCAPE '!'
            OR COALESCE(p.location, '') LIKE ${pattern} ESCAPE '!'
            ${bodyClause}
        )`)
    }
    return Prisma.join(clauses, ' AND ')
}

type RawInventoryPosting = Prisma.job_postingsGetPayload<{}> & {
    requirements_result_json: string | null
    state: PostingState | null
    profile_version: number | bigint | null
    triage_state: string | null
    triage_reasons_json: string | null
    override_decision: string | null
    override_reason: string | null
    override_actor: string | null
    override_set_at: string | null
}

// The SELECT list and the row mapping every posting read shares: the list below and
// getJobPosting (MCP get_job), so a posting reads the same in both.
const INVENTORY_SELECT_SQL = `${POSTING_COLUMNS_SQL},
    s.result_json AS requirements_result_json,
    (${STATE_SQL}) AS state,
    (${PROFILE_VERSION_SQL}) AS profile_version,
    j.state AS triage_state, j.reasons_json AS triage_reasons_json,
    o.decision AS override_decision, o.reason AS override_reason,
    o.actor AS override_actor, o.created_at AS override_set_at`

type UnlinkedApplications = Awaited<ReturnType<typeof unlinkedApplications>>

function inventoryRow(row: RawInventoryPosting, open: UnlinkedApplications) {
    const {
        requirements_result_json, profile_version, triage_state, triage_reasons_json,
        override_decision, override_reason, override_actor, override_set_at,
        ...posting
    } = row
    return {
        ...posting,
        source_lifecycle: sourceLifecycleSummary(posting),
        reason: postingReason({
            state: posting.state, requirements_result_json, triage_state, triage_reasons_json,
            override_decision, override_reason,
        }),
        profile_version: profile_version == null ? null : Number(profile_version),
        applied_match: row.application_id == null ? bestApplication(row, open) : null,
        // The human's override, whatever the state; Undo restores it.
        override: override_decision == null ? null : {
            decision: override_decision, reason: override_reason, actor: override_actor,
            set_at: override_set_at,
        },
    }
}
export type InventoryPosting = ReturnType<typeof inventoryRow>

// Newest posted first (no fit order, #207); the id makes the order total, so pages neither
// skip nor repeat a row.
export async function getJobPostings(params: JobPostingsFilter = {}) {
    validateJobPostingsFilter(params)
    const page = Math.max(0, Math.floor(params.page ?? 0))
    const size = Math.min(100, Math.max(1, Math.floor(params.size ?? 25)))
    const where = jobsWhereSql(params)
    const orderSql = Prisma.raw(`${POSTED_DAY_SQL} DESC, p.id DESC`)
    const [rows, countRows] = await Promise.all([
        prisma.$queryRaw<RawInventoryPosting[]>(Prisma.sql`
            SELECT ${Prisma.raw(INVENTORY_SELECT_SQL)}
            ${Prisma.raw(FROM_SQL)}
            WHERE ${where}
            ORDER BY ${orderSql}
            LIMIT ${size} OFFSET ${page * size}
        `),
        prisma.$queryRaw<Array<{ total: number | bigint }>>(Prisma.sql`
            SELECT COUNT(*) AS total ${Prisma.raw(FROM_SQL)} WHERE ${where}
        `),
    ])
    // A posting that matches an unlinked application (#241): shown, never linked.
    const open = rows.some((r) => r.application_id == null) ? await unlinkedApplications(prisma) : []
    return { data: rows.map((row) => inventoryRow(row, open)), total: Number(countRows[0]?.total ?? 0) }
}

const SAME_TITLE_SQL = 'lower(trim(p.company_name)), lower(trim(p.job_title))'
const MAX_REPEATS = 10
export type Repeat = { id: number; location: string | null; job_url: string; posted_at: string | null; created_at: string; same_text: boolean }

// The remaining set as a person reads it (#595): one row for a title at a company, the newest,
// with the other postings of that title beside it. They are often other places or teams, so none
// is dropped: each keeps its id, and `same_text` says whether its description is the same.
// `total` counts postings, `titles` the rows. `stating` keeps only the postings whose text
// states each of those facts (lib/posting-facts.ts); `notStating` counts the ones left out.
export async function getKeptByTitle(params: Omit<JobPostingsFilter, 'state'> = {}, stating: readonly (typeof FACTS)[number][] = []) {
    // A Server Action's arguments come from outside: checked, whatever the type says.
    if (!(stating instanceof Array) || stating.some((fact) => !FACTS.includes(fact))) throw new Error('Unsupported fact')
    const page = Math.max(0, Math.floor(params.page ?? 0))
    const size = Math.min(100, Math.max(1, Math.floor(params.size ?? 25)))
    let where = jobsWhereSql({ ...params, state: 'kept' })
    let notStating = 0
    if (stating.length) {
        const texts = await prisma.$queryRaw<Array<{ id: number | bigint; description: string | null }>>(Prisma.sql`
            SELECT p.id, p.description ${Prisma.raw(FROM_SQL)} WHERE ${where}`)
        const ids: number[] = []
        for (const [i, { id, description }] of texts.entries()) {
            // The read is synchronous: let the web answer others in between.
            if (i % 100 === 99) await new Promise((resolve) => setImmediate(resolve))
            const facts = postingFacts(description)
            if (stating.every((fact) => facts[fact].length)) ids.push(Number(id))
        }
        notStating = texts.length - ids.length
        where = Prisma.sql`${where} AND p.id IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`
    }
    const order = `${POSTED_DAY_SQL} DESC, p.id DESC`
    const numbered = Prisma.sql`
        SELECT p.id, FIRST_VALUE(p.id) OVER (PARTITION BY ${Prisma.raw(SAME_TITLE_SQL)} ORDER BY ${Prisma.raw(order)}) AS head
        ${Prisma.raw(FROM_SQL)} WHERE ${where}`
    const [rows, [counts]] = await Promise.all([
        prisma.$queryRaw<RawInventoryPosting[]>(Prisma.sql`
            WITH n AS (${numbered})
            SELECT ${Prisma.raw(INVENTORY_SELECT_SQL)} ${Prisma.raw(FROM_SQL)}
            WHERE p.id IN (SELECT head FROM n)
            ORDER BY ${Prisma.raw(order)} LIMIT ${size} OFFSET ${page * size}`),
        prisma.$queryRaw<Array<{ total: number | bigint; titles: number | bigint }>>(Prisma.sql`
            WITH n AS (${numbered}) SELECT COUNT(*) AS total, COUNT(DISTINCT head) AS titles FROM n`),
    ])
    const repeats = rows.length ? await prisma.$queryRaw<Array<Omit<Repeat, 'same_text'> & { head: number | bigint; same_text: number | bigint }>>(Prisma.sql`
        WITH n AS (${numbered})
        SELECT n.head, p.id, p.location, p.job_url, p.posted_at, p.created_at, p.description IS h.description AS same_text
        FROM n JOIN job_postings p ON p.id=n.id JOIN job_postings h ON h.id=n.head
        WHERE n.id<>n.head AND n.head IN (${Prisma.join(rows.map((r) => r.id))})
        ORDER BY ${Prisma.raw(order)}`) : []
    const open = rows.length ? await unlinkedApplications(prisma) : []
    return {
        data: rows.map((row) => {
            const others = repeats.filter((r) => Number(r.head) === Number(row.id))
            return {
                posting: inventoryRow(row, open), more_repeats: others.slice(MAX_REPEATS).map((r) => Number(r.id)),
                repeats: others.slice(0, MAX_REPEATS).map(({ head, ...r }): Repeat => ({ ...r, id: Number(r.id), same_text: Boolean(Number(r.same_text)) })),
            }
        }),
        total: Number(counts?.total ?? 0), titles: Number(counts?.titles ?? 0), notStating,
    }
}

// When the newest pass that finished well started: what it stored or judged carries that instant or a later one.
export async function lastPassStart(): Promise<string | null> {
    const pass = await prisma.pass_records.findFirst({ where: { status: 'ok' }, orderBy: { id: 'desc' }, select: { started_at: true } })
    return pass?.started_at ?? null
}

// One posting by id, in a state or in none (an application), or null.
export async function getJobPosting(id: number): Promise<InventoryPosting | null> {
    const [row] = await prisma.$queryRaw<RawInventoryPosting[]>(Prisma.sql`
        SELECT ${Prisma.raw(INVENTORY_SELECT_SQL)} ${Prisma.raw(FROM_SQL)} WHERE p.id = ${id}
    `)
    if (!row) return null
    return inventoryRow(row, row.application_id == null ? await unlinkedApplications(prisma) : [])
}

// How many postings are in each state; `none` counts those in no state: the
// ones with an application, and any row whose verdict is not one the worker writes.
export async function getStateCounts(): Promise<Record<PostingState | 'none', number>> {
    const rows = await prisma.$queryRaw<Array<{ state: PostingState | null; n: number | bigint }>>(Prisma.sql`
        SELECT (${Prisma.raw(STATE_SQL)}) AS state, COUNT(*) AS n ${Prisma.raw(FROM_SQL)} GROUP BY 1
    `)
    const counts = Object.fromEntries([...POSTING_STATES, 'none'].map((s) => [s, 0])) as Record<PostingState | 'none', number>
    for (const { state, n } of rows) counts[state ?? 'none'] = Number(n)
    return counts
}

// The Jobs nav badge: kept postings first fetched in the last 24h.
export async function getNewJobsCount() {
    const since = new Date(Date.now() - 86_400_000).toISOString()
    const rows = await prisma.$queryRaw<Array<{ n: number | bigint }>>(Prisma.sql`
        SELECT COUNT(*) AS n ${Prisma.raw(FROM_SQL)}
        WHERE (${Prisma.raw(STATE_SQL)}) = 'kept' AND p.created_at >= ${since}
    `)
    return Number(rows[0]?.n ?? 0)
}

// When an unlinked application already matches the posting (a url or title match, #241), nothing is
// written: the answer carries that application as `match`, to link it or to mark again
// with `createNew`. The posting may be in any state or none: that the user applied is a fact.
export async function markJobApplied(id: number, category: string | undefined, actor: Actor = 'web',
    opts: { date?: string; createNew?: boolean } = {}) {
    try {
        checkedActor(actor)
        const date = opts.date === undefined ? todayISO() : checkedDate(opts.date)
        return await prisma.$transaction(async (tx) => {
            const posting = await tx.job_postings.findUnique({ where: { id } })
            if (!posting) return { success: false, error: 'Job posting not found' }
            if (posting.application_id != null) {
                const app = await tx.applications.findUnique({ where: { id: posting.application_id } })
                return { success: false, error: `Already recorded: job ${id} has application #${posting.application_id}`
                    + `${app ? ` (applied ${app.date_applied}, ${app.status})` : ''}. Nothing was changed.` }
            }

            // Category is a free-form user label chosen at apply time; keep whatever's
            // given, falling back to 'Others' only when blank.
            const cat = category?.trim() || CATEGORY_FALLBACK

            const match = opts.createNew ? null : bestApplication(posting, await unlinkedApplications(tx))
            if (match) {
                return { success: false, match, error: `Not marked: application #${match.id} (${match.date_applied}, not linked to a posting) `
                    + `looks like this job. Link it to job ${id}, or mark again as a new application.` }
            }

            // #244. Only names with no letter or digit, which never match, get this far.
            const dup = opts.createNew ? null : await findDuplicate(tx, posting, true)
            if (dup) throw duplicateError(dup)

            const newApp = await createApplication(tx, {
                company_name: posting.company_name,
                job_title: posting.job_title,
                application_url: posting.job_url || '',
                date_applied: date,
                category: cat,
                status: 'Applied',
                notes: '',
            }, actor, id)

            return { success: true, data: newApp }
        })
    } catch (error) {
        return refused(error)
    }
}

// --- Override (#155): the human's kept or cut over the product's verdict ------------
// One row per posting, any verdict (`kept` rescues a requirements cut); it holds until
// cleared, whatever changes in the posting. Every set/replace/clear is audited, and a
// replace or clear keeps the row it overwrote. Each answer carries the `state` the posting
// is in after the write, read in the same transaction: a closed or applied posting keeps its
// place whatever its override says (null: it has an application). `change` is the write's
// audit row, which undoOverride takes back.

export async function setOverride(jobId: number, decision: string, reason: string | undefined, actor: Actor = 'web') {
    if (decision !== 'kept' && decision !== 'cut') return { success: false as const, error: 'decision must be kept or cut' }
    const why = reason?.trim() || null
    if (why && why.length > MAX_OVERRIDE_REASON) return { success: false as const, error: `reason is over ${MAX_OVERRIDE_REASON} characters` }
    try {
        checkedActor(actor)
        return await prisma.$transaction(async (tx) => {
            const job = await tx.job_postings.findUnique({ where: { id: jobId }, select: { override: true } })
            if (!job) throw new Refusal(`Job ${jobId} not found`)
            // The same decision again with no reason given keeps the one stored; '' removes it.
            const kept = reason === undefined && job.override?.decision === decision ? job.override.reason : why
            return writeOverride(tx, jobId, job.override, { decision, reason: kept, actor }, actor)
        })
    } catch (error) {
        return refused(error)
    }
}

export async function clearOverride(jobId: number, actor: Actor = 'web') {
    try {
        checkedActor(actor)
        return await prisma.$transaction(async (tx) => {
            const before = await tx.overrides.findUnique({ where: { job_posting_id: jobId } })
            if (!before) throw new Refusal(`Job ${jobId} has no override`)
            return writeOverride(tx, jobId, before, null, actor)
        })
    } catch (error) {
        return refused(error)
    }
}

// The web's two decisions. Both are made on what is stored now, not on the row the page
// loaded: `next` gives the override to store (null: none), or undefined to leave the posting
// as it is, answered with `change` null.
async function decideJob(jobId: number, next: (job: { verdict: string; override: OverrideRow | null }) => OverrideValue | null | undefined) {
    try {
        return await prisma.$transaction(async (tx) => {
            const job = await tx.job_postings.findUnique({ where: { id: jobId }, select: { verdict: true, override: true } })
            if (!job) throw new Refusal(`Job ${jobId} not found`)
            const value = next(job)
            if (value === undefined) return { success: true as const, state: await postingState(tx, jobId), change: null }
            return writeOverride(tx, jobId, job.override, value, 'web')
        })
    } catch (error) {
        return refused(error)
    }
}

// Not interested: a `cut` override. A cut already stored, by the web or over MCP, stays as it
// is, with its reason and actor: replacing it would make Undo restore that same cut.
export async function cutJob(jobId: number) {
    return decideJob(jobId, ({ override }) => (override?.decision === 'cut' ? undefined
        : { decision: 'cut', reason: 'Not interested', actor: 'web' }))
}

// Rescue: take a posting out of the cuts. A cut the human made over any other verdict is
// cleared, so an unjudged posting goes back to waiting for its verdict; a cut verdict gets a
// `kept` override. A posting that is not cut any more stays as it is.
export async function rescueJob(jobId: number) {
    return decideJob(jobId, ({ verdict, override }) => ((override?.decision ?? verdict) !== 'cut' ? undefined
        : verdict === 'cut' ? { decision: 'kept', reason: 'Rescued', actor: 'web' } : null))
}

// What an override write replaced, from its audit row: an override, null for none, or
// undefined when the row does not say.
function replacedOverride(write: { action: string; payload: string }): OverrideValue | null | undefined {
    if (write.action === 'add') return null
    let row: any
    try { row = JSON.parse(write.payload) } catch { return undefined }
    if (write.action === 'update') row = row?.before
    else if (write.action !== 'remove') return undefined
    return (row?.decision === 'kept' || row?.decision === 'cut') && typeof row.actor === 'string' ? row : undefined
}

// The web's Undo of one override write, named by its audit row: the override that write
// replaced comes back as it was (reason, actor and time), else none. Refused once anything
// else was decided on the posting, in another tab or over MCP, so Undo never takes back a
// newer decision, and when the audit row does not say what was replaced. A refusal carries
// the state too.
export async function undoOverride(jobId: number, change: number) {
    return prisma.$transaction(async (tx) => {
        const refuse = async (error: string) => ({ success: false as const, error, state: await postingState(tx, jobId) })
        const last = await tx.audit_log.findFirst({ where: { entity: 'overrides', entity_id: jobId }, orderBy: { id: 'desc' } })
        if (!last || last.id !== change) return refuse('the decision has changed since')
        const earlier = replacedOverride(last)
        if (earlier === undefined) return refuse('what it replaced is not recorded')
        const now = await tx.overrides.findUnique({ where: { job_posting_id: jobId } })
        return writeOverride(tx, jobId, now, earlier, 'web')
    })
}
