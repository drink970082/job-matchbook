'use server'

import { prisma } from '@/lib/db'
import { Prisma } from '@prisma/client'
import { type Actor, STATUSES } from '@/lib/constants'
import { historyDay } from '@/lib/utils'
import { Refusal, refused } from '@/lib/refusal'
import { duplicateKey } from '@/lib/application-match'
import { applicationAudit, checkedActor, checkedDate, duplicateError, findDuplicate, isBlank, knownZone, linkPosting, moveFirstApplied, postingsByUrl, rowOfDay, applicationSearchClause, syncStatusFromHistory, writeInitialHistory, CATEGORY_FALLBACK } from '@/lib/action-helpers'

// Header sort on the Applications table (#205): one column, server-side (paginated).
export type ApplicationSort = { sort: 'company' | 'date' | 'status'; dir: 'asc' | 'desc' }
const SORT_FIELD = { company: 'company_name', date: 'date_applied', status: 'status' } as const

export async function getApplications(params: {
    page?: number
    size?: number
    status?: string
    historicalStatus?: string
    category?: string
    search?: string
} & Partial<ApplicationSort>) {
    const page = Math.max(0, Math.floor(params.page || 0))
    const size = Math.min(100, Math.max(1, Math.floor(params.size || 10)))
    const status = params.status === 'all' ? undefined : params.status
    const historicalStatus = params.historicalStatus === 'all' ? undefined : params.historicalStatus
    const category = params.category === 'all' ? undefined : params.category
    const search = params.search || ''
    const sortKey = params.sort && Object.hasOwn(SORT_FIELD, params.sort) ? params.sort : 'date'
    const dir = params.dir === 'asc' ? 'asc' : 'desc'

    const where: Prisma.applicationsWhereInput = {
        AND: [
            status ? { status } : {},
            historicalStatus ? { status_history: { some: { status: historicalStatus } } } : {},
            category ? { category } : {},
            await applicationSearchClause(prisma, search),
        ],
    }

    const [data, total] = await Promise.all([
        prisma.applications.findMany({
            where,
            skip: page * size,
            take: size,
            orderBy: [{ [SORT_FIELD[sortKey]]: dir }, { id: 'desc' }],
            include: { job_posting: { select: { id: true } } }, // linked or not (#241)
        }),
        prisma.applications.count({ where }),
    ])

    return { data, total }
}

// A row of the Applications table, and of its history.
export type ApplicationRow = Awaited<ReturnType<typeof getApplications>>['data'][number]
export type HistoryRow = Awaited<ReturnType<typeof getApplicationHistory>>['data'][number]

// One application with its linked posting id (at most one), or null. Columns named, never `*` (a
// column the schema dropped stays in a database until it is pushed).
export async function getApplication(id: number) {
    const row = await prisma.applications.findUnique({
        where: { id },
        select: {
            id: true, company_name: true, job_title: true, application_url: true, date_applied: true,
            category: true, status: true, notes: true, last_updated: true, actor: true,
            job_posting: { select: { id: true } },
        },
    })
    if (!row) return null
    const { job_posting, ...application } = row
    return { ...application, linked_job_ids: job_posting ? [job_posting.id] : [] }
}

export async function addApplication(data: {
    company_name: string
    job_title: string
    date_applied: string
    category?: string
    status?: string
    application_url?: string
    notes?: string
    job_id?: number // the posting it was made for (#241); refused like any other link. Unset: linked by URL (#321)
}, actor: Actor = 'web') {
    try {
        checkedActor(actor)
        if ([data.company_name, data.job_title, data.date_applied].some(isBlank)) {
            return { success: false, error: 'Missing required fields' }
        }
        checkedDate(data.date_applied)
        const status = data.status ?? 'Applied'
        if (!(STATUSES as readonly string[]).includes(status)) return { success: false, error: 'Invalid status' }
        const category = data.category?.trim() || CATEGORY_FALLBACK

        const newApp = await prisma.$transaction(async (tx) => {
            // No posting named: the one stored posting with this URL, if exactly one has it
            // and it has no application (#321). Only here, at creation: an edit never links.
            // Resolved first, so an application linked by URL is checked for duplicates as
            // one given that job_id.
            const jobId = data.job_id ?? [...(await postingsByUrl(tx, [data.application_url])).values()][0] ?? null
            // Throw to roll back the transaction; surfaced as a failure below.
            const existing = await findDuplicate(tx, data, jobId !== null)
            if (existing) throw duplicateError(existing)

            const row = await tx.applications.create({
                data: {
                    company_name: data.company_name,
                    job_title: data.job_title,
                    date_applied: data.date_applied,
                    category,
                    status,
                    application_url: data.application_url || '',
                    notes: data.notes || '',
                    last_updated: new Date().toISOString(),
                    actor,
                },
            })
            await writeInitialHistory(tx, row)
            await tx.audit_log.create({ data: applicationAudit(actor, 'add', row.id, row) })
            if (jobId !== null) await linkPosting(tx, row.id, jobId, actor)
            return { ...row, linked_job_id: jobId }
        })

        return { success: true, data: newApp }
    } catch (error) {
        return refused(error)
    }
}

export async function updateApplicationDetails(
    id: number,
    // A field left undefined is left unchanged: the form sends only what the user changed.
    // A blank category is stored as none: the form sends it only to put back the one it found.
    data: {
        company_name?: string
        job_title?: string
        category?: string
        application_url?: string
        date_applied?: string
        notes?: string
        // The notes this edit started from; they must still be the stored ones. A list when an
        // earlier save of the same edit got no answer: what it sent may be stored by now.
        notes_from?: string | string[]
        time_zone?: string // the editor's, for a new date_applied: the day of a status stamped now depends on it
    },
    actor: Actor = 'web',
) {
    try {
        checkedActor(actor)
        const category = data.category?.trim()

        const found = await prisma.$transaction(async (tx) => {
            const found = await tx.applications.findUnique({ where: { id }, include: { job_posting: { select: { id: true } } } })
            if (!found) return false
            const { job_posting, ...before } = found
            // Only what the edit changes is checked: a row stored before these rules can
            // still have its other fields edited.
            const changed = (field: 'company_name' | 'job_title' | 'date_applied') => data[field] !== undefined && data[field] !== before[field]
            if (changed('company_name') && isBlank(data.company_name)) throw new Refusal('Company name is required')
            if (changed('job_title') && isBlank(data.job_title)) throw new Refusal('Job title is required')
            if (changed('date_applied')) checkedDate(data.date_applied!)
            // Notes are written from MCP too, so an edit of an older text never replaces them.
            // An edit that does not say what it started from is refused as well.
            const stored = before.notes ?? ''
            const notesChanged = data.notes !== undefined && data.notes !== stored
            if (notesChanged && ![data.notes_from].flat().includes(stored)) {
                throw new Refusal('The notes changed since you started this edit, so nothing was saved. Copy your text, then press Cancel and Edit to see the stored notes.')
            }
            // Checked only when the edit makes it a different application: a pair stored
            // before this check existed can still have its notes or spelling edited.
            const names = { company_name: data.company_name ?? before.company_name, job_title: data.job_title ?? before.job_title }
            if (duplicateKey(names) !== duplicateKey(before)) {
                const dup = await findDuplicate(tx, names, job_posting != null)
                if (dup) throw duplicateError(dup)
            }
            const moved = changed('date_applied') ? await moveFirstApplied(tx, before, data.date_applied!, data.time_zone) : null
            const updated = await tx.applications.update({
                where: { id },
                data: {
                    company_name: data.company_name,
                    job_title: data.job_title,
                    category,
                    application_url: data.application_url ?? undefined,
                    date_applied: data.date_applied,
                    notes: notesChanged ? data.notes : undefined,
                    last_updated: new Date().toISOString(),
                },
            })
            const after = moved ? await syncStatusFromHistory(tx, id) : updated
            await tx.audit_log.create({ data: applicationAudit(actor, 'update', id, { before, after, ...(moved && { moved }) }) })
            return true
        })
        if (!found) return { success: false, error: 'Application not found' }
        return { success: true }
    } catch (error) {
        return refused(error)
    }
}

// Add to the end of the notes, after a blank line. Read and write share the transaction, so
// what another writer stored is kept.
export async function appendApplicationNotes(id: number, text: string, actor: Actor = 'web') {
    try {
        checkedActor(actor)
        const notes = await prisma.$transaction(async (tx) => {
            const before = await tx.applications.findUnique({ where: { id } })
            if (!before) throw new Refusal('Application not found')
            const current = before.notes ?? ''
            const notes = current.trim() ? `${current.trimEnd()}\n\n${text}` : text
            const after = await tx.applications.update({ where: { id }, data: { notes, last_updated: new Date().toISOString() } })
            await tx.audit_log.create({ data: applicationAudit(actor, 'update', id, { before, after }) })
            return notes
        })
        return { success: true as const, data: { notes } }
    } catch (error) {
        return refused(error)
    }
}

// `timeZone`: the zone of whoever asks, for the day of a change stamped when it was made; else
// the server's.
export async function updateApplicationStatus(id: number, status: string, date?: string, actor: Actor = 'web', timeZone?: string) {
    try {
        checkedActor(actor)
        if (!STATUSES.includes(status as any)) {
            return { success: false, error: 'Invalid status' }
        }
        // A malformed or impossible day (2026-02-31) is refused, never rolled over.
        if (date) checkedDate(date)

        // A past date is stamped noon UTC (no day shift in local timezones), never later
        // than now: a future stamp would outrank every later change until it passed. No
        // date (the modal's default), or today's, is stamped now so it orders against other
        // same-day writes by when they happened.
        const now = new Date().toISOString()
        const zone = knownZone(timeZone)
        const noon = date && date !== historyDay(now, zone) ? new Date(`${date}T12:00:00Z`).toISOString() : now
        const timestamp = noon < now ? noon : now

        // The before snapshot and the no-op check are read in the write transaction. A
        // backdated row is recorded but only becomes current if it is the latest; the
        // caller gets both, so it can say so.
        const result = await prisma.$transaction(async (tx) => {
            const app = await tx.applications.findUnique({ where: { id } })
            if (!app) return { refused: 'Application not found' }
            if (app.status === status) return { refused: `Application is already in '${status}' status` }
            // The same status on the same day is the same change sent again: its answer was
            // lost, or a client read the same mail twice. A date asked for is that day, also when
            // it was stamped now because it has not begun here.
            const day = date || historyDay(timestamp, zone)
            const same = await rowOfDay(tx, app, status, day, zone)
            if (same) {
                return { refused: `${status} on ${day} is already recorded (history row ${same.id}), so nothing was added. `
                    + `The current status is ${app.status}. If that is not right, correct the history on the Applications page: `
                    + `delete a status that is wrong, or delete this one and add it again to put it last on its day.` }
            }

            const history = await tx.status_history.create({
                data: {
                    application_id: id,
                    status,
                    timestamp,
                    actor,
                },
            })
            const after = await syncStatusFromHistory(tx, id, { last_updated: new Date().toISOString() })
            await tx.audit_log.create({ data: applicationAudit(actor, 'status', id, { before: app, after, history, day }) })
            return { current: after.status }
        })
        if (result.refused) return { success: false, error: result.refused }

        return { success: true, data: { status: result.current!, recorded: status } }
    } catch (error) {
        return refused(error)
    }
}

// The delete cascades status_history and nulls job_postings.application_id, so the
// linked posting returns to its state and can be marked again. The audit payload is the
// row plus its history and the linked posting ids.
export async function deleteApplication(id: number, actor: Actor = 'web') {
    try {
        checkedActor(actor)
        const found = await prisma.$transaction(async (tx) => {
            const row = await tx.applications.findUnique({
                where: { id },
                include: { status_history: true, job_posting: { select: { id: true } } },
            })
            if (!row) return false
            const { job_posting, ...rest } = row
            await tx.applications.delete({ where: { id } })
            await tx.audit_log.create({ data: applicationAudit(actor, 'remove', id,
                { ...rest, job_posting_ids: job_posting ? [job_posting.id] : [] }) })
            return true
        })
        if (!found) return { success: false, error: 'Application not found' }
        return { success: true }
    } catch (error) {
        return refused(error)
    }
}

// A database failure throws rather than returning its text: the driver message names the
// database path, and MCP relays an action's {success:false} error as written.
export async function getApplicationHistory(id: number) {
    const history = await prisma.status_history.findMany({
        where: { application_id: id },
        orderBy: [{ timestamp: 'desc' }, { id: 'desc' }],
    })
    return { success: true as const, data: history }
}

export async function deleteHistoryItem(id: number, actor: Actor = 'web') {
    try {
        checkedActor(actor)
        await prisma.$transaction(async (tx) => {
            const item = await tx.status_history.findUnique({ where: { id } })
            if (!item) throw new Refusal('History item not found')
            const before = await tx.applications.findUniqueOrThrow({ where: { id: item.application_id } })
            await tx.status_history.delete({
                where: { id },
            })
            const after = await syncStatusFromHistory(tx, item.application_id)
            await tx.audit_log.create({ data: applicationAudit(actor, 'remove_history', item.application_id,
                { before, after, removed: item }) })
        })

        return { success: true }
    } catch (error) {
        return refused(error)
    }
}
