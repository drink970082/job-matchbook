'use server'

import { prisma } from '@/lib/db'
import { type Actor } from '@/lib/constants'
import { Refusal, refused } from '@/lib/refusal'
import { checkedActor } from '@/lib/action-helpers'
import { applicationAudit, linkPosting, unlinkedApplications } from '@/lib/application-rules'
import { byMatch, rankPostings, type Match } from '@/lib/application-match'

// Linking an application to the posting it was made for (#241). Suggestions are read
// here and shown by web and MCP; a link is one explicit call naming both ids, or made when
// an application is created with the URL of exactly one stored posting (#321).

export interface PostingSuggestion {
    match: Match
    job_id: number
    company_name: string
    job_title: string
    job_url: string
    location: string | null
    posted_at: string | null // null: the source gives no date, and created_at says when it was first seen
    created_at: string
    source_state: string
}
export interface LinkSuggestions {
    application: { id: number; company_name: string; job_title: string; application_url: string | null; date_applied: string; status: string }
    suggestions: PostingSuggestion[]
    more: number // candidates past the ones returned (company matches only: url and title are never cut)
}

// Company-match candidates returned per application: the whole-list view, and one application.
const PICKER_LIST = 5
const PICKER_ONE = 50

// Link suggestions for unlinked applications: one application, one posting (which
// applications it may already be), or every application that has any candidate. Only the
// expected refusals are {success:false}; a database failure throws, so its driver text (it
// names the database path) is never returned as an error message.
export async function getLinkSuggestions(filter: { applicationId?: number; jobId?: number } = {}):
    Promise<{ success: true; data: LinkSuggestions[] } | { success: false; error: string }> {
    const { applicationId, jobId } = filter
    if (applicationId !== undefined) {
        const app = await prisma.applications.findUnique({ where: { id: applicationId }, include: { job_posting: { select: { id: true } } } })
        if (!app) return { success: false, error: 'Application not found' }
        if (app.job_posting) {
            return { success: false, error: `Application ${applicationId} is already linked to job ${app.job_posting.id}` }
        }
    }
    if (jobId !== undefined) {
        const job = await prisma.job_postings.findUnique({ where: { id: jobId }, select: { application_id: true } })
        if (!job) return { success: false, error: 'Job posting not found' }
        if (job.application_id != null) return { success: false, error: `Job ${jobId} is already linked to application ${job.application_id}` }
    }
    const [apps, postings] = await Promise.all([
        unlinkedApplications(prisma, applicationId),
        prisma.job_postings.findMany({
            where: { application_id: null, ...(jobId === undefined ? {} : { id: jobId }) },
            select: { id: true, company_name: true, job_title: true, job_url: true, location: true, posted_at: true, created_at: true, source_state: true },
        }),
    ])
    const keep = applicationId === undefined ? PICKER_LIST : PICKER_ONE
    const data = apps.flatMap((application) => {
        const ranked = rankPostings(application, postings)
        const shown = ranked.filter((p) => p.match !== 'company').concat(ranked.filter((p) => p.match === 'company').slice(0, keep))
        if (!shown.length && applicationId === undefined) return []
        const suggestions = shown.map(({ id, ...p }) => ({ job_id: id, ...p }))
        return [{ application, suggestions, more: ranked.length - shown.length }]
    })
    // Best first: the applications a click settles, before the ones that only have a picker.
    data.sort((a, b) => byMatch(a.suggestions[0]?.match ?? 'company', b.suggestions[0]?.match ?? 'company') || b.application.id - a.application.id)
    return { success: true, data }
}

export async function linkApplication(applicationId: number, jobId: number, actor: Actor = 'web') {
    try {
        checkedActor(actor)
        await prisma.$transaction((tx) => linkPosting(tx, applicationId, jobId, actor))
        return { success: true as const, data: { application_id: applicationId, job_id: jobId } }
    } catch (error) {
        return refused(error)
    }
}

// Undo a link: the posting loses its application and returns to its state. Nothing links the
// pair again by itself: a URL link is made only when an application is created (#321).
export async function unlinkApplication(applicationId: number, actor: Actor = 'web') {
    try {
        checkedActor(actor)
        const jobId = await prisma.$transaction(async (tx) => {
            const app = await tx.applications.findUnique({ where: { id: applicationId },
                include: { job_posting: { select: { id: true, company_name: true, job_title: true, verdict: true, application_id: true } } } })
            if (!app) throw new Refusal('Application not found')
            const { job_posting: job, ...row } = app
            if (!job) throw new Refusal(`Application ${applicationId} is not linked to a posting`)
            await tx.job_postings.update({ where: { id: job.id }, data: { application_id: null, updated_at: new Date().toISOString() } })
            await tx.audit_log.create({ data: applicationAudit(actor, 'unlink', applicationId, { ...row, job_posting: job }) })
            return job.id
        })
        return { success: true as const, data: { application_id: applicationId, job_id: jobId } }
    } catch (error) {
        return refused(error)
    }
}
