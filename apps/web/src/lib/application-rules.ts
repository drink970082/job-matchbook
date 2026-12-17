import { duplicateKey, urlIdentity } from '@/lib/application-match'
import { Prisma } from '@prisma/client'
import { likeLiteral } from '@/lib/action-helpers'
import { type Actor } from '@/lib/constants'
import { Refusal } from '@/lib/refusal'
import { historyDay } from '@/lib/utils'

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

// The stamp of an application's first Applied row: the start of date_applied (UTC), never
// later than now, so a same-day change (dated noon, or now) sorts after it. Every writer
// checks the date first (checkedDate, isDay).
function firstStamp(dateApplied: string): string {
    const now = new Date().toISOString()
    const start = `${dateApplied}${START_OF_DAY}`
    return start < now ? start : now
}
const START_OF_DAY = 'T00:00:00.000Z'

// An application's first history: an Applied row on firstStamp(date_applied).
// A non-Applied creation status gets a second row on the same timestamp; its later id
// makes it current.
async function writeInitialHistory(tx: Prisma.TransactionClient,
    app: { id: number; date_applied: string; status: string; actor: string }) {
    const timestamp = firstStamp(app.date_applied)
    for (const status of app.status === 'Applied' ? ['Applied'] : ['Applied', app.status]) {
        await tx.status_history.create({ data: { application_id: app.id, status, timestamp, actor: app.actor } })
    }
}

// Audit rows with their payload parsed. One that cannot be read is left out: it must not stop a write.
function withPayload<T extends { payload: string }>(rows: T[]) {
    return rows.flatMap((row) => {
        try {
            const payload = JSON.parse(row.payload)
            return payload && typeof payload === 'object' ? [{ ...row, payload }] : []
        } catch {
            return []
        }
    })
}

// The Applied row writeInitialHistory wrote for this application, or null when the stored
// data does not single it out (#474). Nothing on the row marks it, so it is:
// - the row an earlier date edit moved, which that edit's audit row names; else
// - the only Applied row stamped either at the start (UTC) of a day that is or was this
//   application's date_applied, or between the creation's own two stamps (last_updated,
//   then the audit row's `at`), which finds a row stamped now.
// A status change is stamped noon or now, after the creation, so the user's own Applied
// rows do not match.
async function firstAppliedRow(tx: Prisma.TransactionClient, app: { id: number; date_applied: string }) {
    const applied = await tx.status_history.findMany({ where: { application_id: app.id, status: 'Applied' } })
    if (!applied.length) return null
    const writes = withPayload(await tx.audit_log.findMany({ orderBy: { id: 'asc' },
        where: { entity: 'applications', entity_id: app.id, action: { in: ['add', 'update'] } } }))
    const movedId = writes.findLast((w) => w.payload.moved)?.payload.moved.after.id
    if (movedId !== undefined) return applied.find((h) => h.id === movedId) ?? null

    const added = writes.find((w) => w.action === 'add')
    const stamps = new Set([app, added?.payload, ...writes.map((w) => w.payload.before)]
        .filter(Boolean).map((row) => `${row.date_applied.slice(0, 10)}${START_OF_DAY}`))
    const matches = applied.filter((h) => stamps.has(h.timestamp)
        || (added && added.payload.last_updated <= h.timestamp && h.timestamp <= added.at))
    return matches.length === 1 ? matches[0] : null
}

// The application's history row with this status on this day, or undefined. The audit row of a
// status change keeps the day it was recorded for (`day`), and the row is on that day only: its
// stamp can show a neighbouring one, in another zone or when the day had not begun in UTC. A row
// with no such day (from before #478, a creation's, an import's) is on the day its history shows
// (historyDay), and a creation's rows on date_applied too.
export async function rowOfDay(tx: Prisma.TransactionClient, app: { id: number; date_applied: string }, status: string, day: string, timeZone?: string) {
    const rows = await tx.status_history.findMany({ where: { application_id: app.id, status }, orderBy: { id: 'asc' } })
    if (!rows.length) return undefined
    const writes = withPayload(await tx.audit_log.findMany({ where: { entity: 'applications', entity_id: app.id, action: 'status' } }))
    const recorded = new Map(writes.filter((w) => w.payload.day).map((w) => [w.payload.history?.id, w.payload.day]))
    const first = app.date_applied === day ? await firstAppliedRow(tx, app) : null
    return rows.find((row) => recorded.has(row.id) ? recorded.get(row.id) === day
        : historyDay(row.timestamp, timeZone) === day || row.timestamp === first?.timestamp)
}

// Server Actions take arbitrary arguments: a zone this machine does not know counts as none.
export function knownZone(timeZone: string | undefined): string | undefined {
    try {
        return timeZone && new Intl.DateTimeFormat('en-US', { timeZone }).resolvedOptions().timeZone
    } catch {
        return undefined
    }
}

// date_applied is being changed from app.date_applied to `date`: move the first Applied row
// with it. Refused when `date` is after the day of another row, in the editor's `timeZone`: an
// application is not answered before it is made. Returns the row before and after, or null when
// there is no such row (it was deleted, or cannot be told apart): then only the column changes.
// The caller recomputes the status.
export async function moveFirstApplied(tx: Prisma.TransactionClient, app: { id: number; date_applied: string }, date: string, timeZone?: string) {
    const row = await firstAppliedRow(tx, app)
    if (!row) return null
    let timestamp = firstStamp(date)
    const next = await tx.status_history.findFirst({ where: { application_id: app.id, id: { not: row.id } },
        orderBy: [{ timestamp: 'asc' }, { id: 'asc' }] })
    if (next) {
        const day = historyDay(next.timestamp, knownZone(timeZone))
        if (date > day || (timestamp >= next.timestamp && row.id > next.id)) {
            throw new Refusal(`The date applied cannot be later than the next status: ${next.status} on ${day}. ` +
                'If that status has the wrong day, delete it, save this date, then add it again.')
        }
        // East of UTC a status stamped in the morning is before the start (UTC) of its own
        // day: the first row then shares its stamp, and stays first by its lower id.
        if (timestamp > next.timestamp) timestamp = next.timestamp
    }
    return { before: row, after: await tx.status_history.update({ where: { id: row.id }, data: { timestamp } }) }
}

// One audit_log row for an application write (#242). Actions: add | update | status |
// remove_history | remove | link | unlink. The payload is the row as added/removed, or {before, after};
// an update that moved the first history row adds `moved`, that row's {before, after}; a status
// adds `history`, its row, and `day`, the day it was recorded for (rowOfDay).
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

// A real calendar day written YYYY-MM-DD.
export function isDay(date: string): boolean {
    const day = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00Z`) : null
    return !!day && !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === date
}

export function checkedDate(date: string): string {
    if (!isDay(date)) throw new Refusal('date must be a YYYY-MM-DD date')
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

// The one way an application is created: the row, its first history, the `add` audit row and,
// with a `jobId`, the link to that posting (a refused link throws, so the caller's transaction
// stores nothing). Defaults, duplicates and which posting it is are the caller's rules.
export async function createApplication(tx: Prisma.TransactionClient, fields: {
    company_name: string; job_title: string; date_applied: string
    category: string; status: string; application_url: string; notes: string
}, actor: Actor, jobId: number | null) {
    const row = await tx.applications.create({ data: { ...fields, last_updated: new Date().toISOString(), actor } })
    await writeInitialHistory(tx, row)
    await tx.audit_log.create({ data: applicationAudit(actor, 'add', row.id, row) })
    if (jobId !== null) await linkPosting(tx, row.id, jobId, actor)
    return row
}
