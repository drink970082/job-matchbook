import { duplicateKey, urlIdentity } from '@/lib/application-match'
import { Prisma } from '@prisma/client'
import { ACTORS, type Actor } from '@/lib/constants'
import { Refusal } from '@/lib/refusal'

// A LIKE pattern for a literal substring: '!' escapes itself, '%' and '_' (use ESCAPE '!').
export function likeLiteral(value: string): string {
    return `%${value.replace(/[!%_]/g, (char) => `!${char}`)}%`
}

// The applications company/title text filter, literal. Prisma's `contains` hands '%' and
// '_' to SQLite LIKE as wildcards, so the match runs here with an ESCAPE. Returns {} for
// an empty search so it can sit unconditionally in an AND array.
export async function applicationSearchClause(client: Pick<Prisma.TransactionClient, '$queryRaw'>, search: string):
    Promise<Prisma.applicationsWhereInput> {
    if (!search) return {}
    const pattern = likeLiteral(search)
    const rows = await client.$queryRaw<Array<{ id: number | bigint }>>(Prisma.sql`
        SELECT id FROM applications WHERE company_name LIKE ${pattern} ESCAPE '!' OR job_title LIKE ${pattern} ESCAPE '!'
    `)
    return { id: { in: rows.map((r) => Number(r.id)) } }
}

// Category label for a posting/application whose category is blank or absent. A fixed
// sentinel, deliberately NOT read from DEFAULT_CATEGORIES: that list is the seed for a
// user-editable vocabulary and can legitimately stop containing 'Others', while this
// fallback must not move with it.
export const CATEGORY_FALLBACK = 'Others'

// Server Actions are callable with arbitrary arguments, so the actor is checked, not trusted.
export function checkedActor(actor: unknown): Actor {
    if (!(ACTORS as readonly unknown[]).includes(actor)) throw new Refusal('Invalid actor')
    return actor as Actor
}

// applications.status is the status of the latest status_history row by timestamp, ties
// by id (#243) - not "whichever row was written last", so a backdated change does not
// become current. 'Applied' when no row remains. Every status write ends with this;
// returns the updated row (the audit `after` snapshot). `data` rides the same update.
export async function syncStatusFromHistory(tx: Prisma.TransactionClient, applicationId: number,
    data: Prisma.applicationsUpdateInput = {}) {
    const latest = await tx.status_history.findFirst({
        where: { application_id: applicationId }, orderBy: [{ timestamp: 'desc' }, { id: 'desc' }] })
    return tx.applications.update({ where: { id: applicationId }, data: { ...data, status: latest?.status ?? 'Applied' } })
}

// An application's first history: an Applied row at the start of date_applied (UTC),
// never later than now, so a same-day change (dated noon, or now) sorts after it; a
// date_applied that does not start YYYY-MM-DD (only CSV takes any string) is
// stamped now.
// A non-Applied creation status gets a second row on the same timestamp; its later id
// makes it current.
export async function writeInitialHistory(tx: Prisma.TransactionClient,
    app: { id: number; date_applied: string; status: string; actor: string }) {
    const now = new Date().toISOString()
    const day = /^\d{4}-\d{2}-\d{2}(T|$)/.test(app.date_applied) ? app.date_applied.slice(0, 10) : null
    const start = day ? `${day}T00:00:00.000Z` : now
    const timestamp = start < now ? start : now
    for (const status of app.status === 'Applied' ? ['Applied'] : ['Applied', app.status]) {
        await tx.status_history.create({ data: { application_id: app.id, status, timestamp, actor: app.actor } })
    }
}

// One audit_log row for an application write (#242). Actions: add | update | status |
// remove_history | remove | link | unlink. The payload is the row as added/removed, or {before, after}.
export function applicationAudit(actor: Actor, action: string, entityId: number, payload: unknown) {
    return {
        at: new Date().toISOString(), actor, action,
        entity: 'applications', entity_id: entityId, payload: JSON.stringify(payload),
    }
}

// Applications with no posting: the only ones a link is ever suggested for (#241).
export function unlinkedApplications(client: Pick<Prisma.TransactionClient, 'applications'>, id?: number) {
    return client.applications.findMany({
        where: { job_posting: { is: null }, ...(id === undefined ? {} : { id }) },
        select: { id: true, company_name: true, job_title: true, application_url: true, date_applied: true, status: true },
    })
}

// Link one application to one posting: the posting points at it (and leaves the four
// lists), audited with what the posting was before. Refuses rather than re-points: neither
// side may already be linked elsewhere (the unique application_id enforces it too).
// Linking the same pair again changes nothing.
export async function linkPosting(tx: Prisma.TransactionClient, applicationId: number, jobId: number, actor: Actor) {
    const app = await tx.applications.findUnique({ where: { id: applicationId }, include: { job_posting: { select: { id: true } } } })
    if (!app) throw new Refusal('Application not found')
    const job = await tx.job_postings.findUnique({ where: { id: jobId },
        select: { id: true, company_name: true, job_title: true, verdict: true, application_id: true } })
    if (!job) throw new Refusal('Job posting not found')
    if (job.application_id === applicationId) return
    if (job.application_id != null) throw new Refusal(`Job ${jobId} is already linked to application ${job.application_id}`)
    const { job_posting: linked, ...row } = app
    if (linked) throw new Refusal(`Application ${applicationId} is already linked to job ${linked.id}`)
    const updated = await tx.job_postings.updateMany({ where: { id: jobId, application_id: null }, data: {
        application_id: applicationId, updated_at: new Date().toISOString() } })
    if (updated.count !== 1) throw new Refusal(`Job ${jobId} was linked by another write`)
    await tx.audit_log.create({ data: applicationAudit(actor, 'link', applicationId, { ...row, job_posting: job }) })
}

// The posting each application URL names, for linking a new application to it (DEC-3,
// #321): keyed by urlIdentity, present only when exactly one stored posting has that URL
// and no application has it yet. A URL two postings share (a feed and a board, which dedup
// keeps apart) names none. One query for any number of URLs (a CSV import).
// ponytail: reads every posting's URL; filter by host in SQL if that ever shows.
export async function postingsByUrl(tx: Pick<Prisma.TransactionClient, 'job_postings'>, urls: Array<string | null | undefined>): Promise<Map<string, number>> {
    const wanted = new Set(urls.map(urlIdentity).filter((u): u is string => u !== null))
    if (!wanted.size) return new Map()
    const rows = await tx.job_postings.findMany({ select: { id: true, job_url: true, application_id: true } })
    const hits = new Map<string, Array<{ id: number; application_id: number | null }>>()
    for (const r of rows) {
        const key = urlIdentity(r.job_url)
        if (key && wanted.has(key)) hits.set(key, [...(hits.get(key) ?? []), r])
    }
    return new Map([...hits].flatMap(([key, [one, ...more]]) => (more.length || one.application_id != null ? [] : [[key, one.id]])))
}

// A name with nothing to read in it. Server Actions take arbitrary arguments, so a value
// that is not a string is blank too.
export function isBlank(value: unknown): boolean {
    return typeof value !== 'string' || !value.trim()
}

export function checkedDate(date: string): string {
    const day = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00Z`) : null
    if (!day || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== date) throw new Refusal('date must be a YYYY-MM-DD date')
    return date
}

// The application that already records this company and title (#244, normalized), or null.
// `linked`: this one has a posting, so another that has one too is a different application
// (a posting links once). An edit asks only when the key changes, so it never finds itself.
// ponytail: reads every application; a stored key column if there are ever thousands.
export async function findDuplicate(tx: Prisma.TransactionClient, app: { company_name: string; job_title: string }, linked: boolean) {
    const key = duplicateKey(app)
    const rows = await tx.applications.findMany({
        select: { id: true, company_name: true, job_title: true, job_posting: { select: { id: true } } } })
    return rows.find((r) => !(linked && r.job_posting) && duplicateKey(r) === key) ?? null
}

export function duplicateError(dup: { id: number; company_name: string; job_title: string }) {
    return new Refusal(`Application for ${dup.company_name} - ${dup.job_title} already exists (#${dup.id})`)
}
