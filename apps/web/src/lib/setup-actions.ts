'use server'

import { prisma } from '@/lib/db'
import { AI_CLIENT_CONNECTED } from '@/lib/client-keys'
import { setupSteps } from '@/lib/candidate-profile'
import { getIntakeFunnel } from '@/lib/activity-actions'
import { getStateCounts } from '@/lib/job-actions'
import { latestPass, NEWEST_FIRST } from '@/lib/latest-pass'
import { parseObject, type PassCounts } from '@/lib/pass-record'
import { postingReason } from '@/lib/posting-reason'
import { confirmCandidateProfile, setCandidateProfile } from '@/lib/profile-actions'
import type { SetupStep } from '@/lib/setup-steps'
import { hasProvider } from '@/lib/stored-provider'

// Web counterpart of MCP get_setup_status: what a fresh install still needs, by the one
// shared rule (candidate-profile.ts setupSteps). Until the profile is confirmed, the
// intake summary the operator reviews first (#227) rides along.
export async function getSetupStatus() {
    const [row, sources, firstPosting, aiClient, provider] = await Promise.all([
        prisma.candidate_profile.findUnique({ where: { id: 1 } }),
        prisma.watchlist.count(),
        prisma.job_postings.findFirst({ select: { id: true } }),
        // A client has sent an authorized MCP request (client-keys.ts), or wrote something before
        // that was recorded.
        Promise.all([prisma.app_settings.findUnique({ where: { key: AI_CLIENT_CONNECTED }, select: { key: true } }),
            ...[prisma.audit_log, prisma.applications, prisma.status_history].map((t: any) =>
                t.findFirst({ where: { actor: 'mcp' }, select: { id: true } }))]).then((rows) => rows.some(Boolean)),
        // The AI provider (#253): set in Settings, AI provider; the confirmation needs it.
        hasProvider(prisma),
    ])
    // The AI client step is optional: a web-only user still finishes. Triage is not:
    // a posting it has not judged waits in progress (#317).
    const { complete, ...shared } = setupSteps(row, { sources, hasPosting: !!firstPosting, provider })
    const steps = { aiClient, ...shared }
    // `in_progress`: every posting let through so far, which the confirmation sends to evaluation.
    const intake = !steps.confirmed && steps.first_fetch
        ? { ...await getIntakeFunnel(), in_progress: (await getStateCounts()).in_progress } : null
    // The latest gated pass's dry run (#227): what the current profile would cut
    // among the waiting postings once confirmed.
    const preview = intake && (await latestPass())?.counts.requirements
    const wouldCut = preview?.would_cut ?? null
    // The version these steps were read from: the confirmation names it (#469).
    return { steps, complete, intake, wouldCut, profileVersion: row?.version ?? null,
        open: !steps.provider || !steps.requirements || !steps.triage || !steps.sources || !row?.confirmed_at || !await judgedSince(row.confirmed_at) }
}

// A run that started after the confirmation has ended: the first one that judges.
const judgedSince = (confirmedAt: string) => prisma.pass_records.findFirst({
    where: { status: 'ok', started_at: { gt: confirmedAt } }, orderBy: NEWEST_FIRST })

// Triage's code for a cut on the years a posting requires (worker triage.py).
const YEARS = 'required_yoe_above_max'

// How many decided postings the setup page can show one by one.
const SHOWN = 14

// What the setup page (/setup) shows: the step that comes next, and the figures of the run it is
// about. Before the confirmation that is the newest run that read a board, after it the first run
// that judges, live while it goes.
export async function getSetupFlow() {
    const [profile, sources, provider, settings] = await Promise.all([
        prisma.candidate_profile.findUnique({ where: { id: 1 } }), prisma.watchlist.findMany({ select: { name: true }, orderBy: { id: 'asc' } }),
        hasProvider(prisma), prisma.runtime_settings.findUnique({ where: { id: 1 }, select: { provider_backend: true, triage_limit: true } }),
    ])
    const steps = setupSteps(profile, { sources: sources.length, hasPosting: true, provider })
    const confirmedAt = profile?.confirmed_at ?? null
    const newest = await prisma.pass_records.findFirst({ orderBy: NEWEST_FIRST,
        where: confirmedAt ? { started_at: { gt: confirmedAt } } : {} })
    // An empty watchlist's run read nothing.
    const reads = (counts: PassCounts) => (counts.fetch?.boards_attempted ?? 0) > 0
    const recent = confirmedAt ? [] : await prisma.pass_records.findMany({ where: { status: 'ok' }, orderBy: NEWEST_FIRST, take: 10 })
    const read = recent.map((r) => parseObject(r.counts_json) as PassCounts).find(reads)?.fetch ?? null
    const judged = confirmedAt ? await judgedSince(confirmedAt) : null
    const pass = judged ?? newest
    const counts: PassCounts = pass ? parseObject(pass.counts_json) : {}
    const [states, decided, years] = await Promise.all([getStateCounts(), confirmedAt && pass ? decidedSince(pass.started_at) : [],
        confirmedAt ? prisma.triage_verdicts.count({ where: { verdict: 'cut', reasons_json: { contains: YEARS } } }) : 0])
    const next: SetupStep = !steps.requirements || !steps.triage ? 'profile' : !steps.sources ? 'companies'
        : !steps.provider ? 'provider' : !confirmedAt ? 'fetch' : 'postings'
    return {
        next, companies: sources.map((s) => s.name), provider,
        version: profile?.version ?? null, maxAgeDays: profile?.max_age_days ?? 0,
        jev: settings?.provider_backend === 'openrouter-native', limit: settings?.triage_limit ?? null,
        // The run that goes, or that failed: what a step waits for.
        running: newest?.status === 'running', failed: !judged && newest?.status === 'failed',
        progress: { boards: counts.fetch?.boards_attempted ?? 0, of: counts.fetch?.boards_total ?? 0,
            judged: counts.triage?.attempted ?? 0, queued: counts.triage?.queued ?? null },
        fetched: read && { listed: read.listed ?? 0, failed: read.boards_failed ?? 0, droppedTitle: read.dropped_title ?? 0,
            examples: read.dropped_title_examples ?? [], within: read.titled_within ?? null, inScope: states.in_progress },
        judged: !!judged, skipped: judged ? counts.triage?.skipped ?? null : null,
        kept: states.kept, cut: states.cut, waiting: states.in_progress, decided,
        why: [counts.fetch?.cut_by_reason, counts.requirements?.cut_by_reason, counts.triage?.cut_by_reason].reduce<Record<string, number>>((sum, by) => {
            for (const [check, n] of Object.entries(by ?? {})) sum[check] = (sum[check] ?? 0) + n
            return sum
        }, { years }),
    }
}
export type SetupFlow = Awaited<ReturnType<typeof getSetupFlow>>

async function decidedSince(at: string) {
    const rows = await prisma.job_postings.findMany({
        where: { verdict_at: { gte: at }, verdict: { in: ['kept', 'cut'] } }, orderBy: [{ verdict_at: 'asc' }, { id: 'asc' }], take: SHOWN,
        select: { id: true, job_title: true, company_name: true, verdict: true },
    })
    const ids = { job_posting_id: { in: rows.map((r) => r.id) } }
    const [checks, triage] = await Promise.all([
        prisma.requirements_verdicts.findMany({ where: ids, select: { job_posting_id: true, result_json: true } }),
        prisma.triage_verdicts.findMany({ where: ids, select: { job_posting_id: true, state: true, reasons_json: true } }),
    ])
    return rows.map((r) => {
        const judged = triage.find((t) => t.job_posting_id === r.id)
        const reason = postingReason({ state: r.verdict, requirements_result_json: checks.find((c) => c.job_posting_id === r.id)?.result_json ?? null,
            triage_state: judged?.state ?? null, triage_reasons_json: judged?.reasons_json ?? null, override_decision: null, override_reason: null })
        return { id: r.id, title: r.job_title, company: r.company_name, cut: r.verdict === 'cut',
            why: r.verdict !== 'cut' ? '' : reason?.by === 'requirements' ? reason.text ?? reason.codes.join(', ')
                : reason?.codes.includes(YEARS) ? 'asks for more years' : 'work you do not want' }
    })
}

// "Start judging": the age limit chosen on the setup page is stored, then the profile is
// confirmed. `version` is the one that page shows; the page asks for the run.
export async function startJudging(version: number, maxAgeDays: number) {
    const row = await prisma.candidate_profile.findUnique({ where: { id: 1 }, select: { version: true, max_age_days: true } })
    if (row?.version === version && row.max_age_days !== maxAgeDays) {
        const saved = await setCandidateProfile({ max_age_days: maxAgeDays }, 'web', { max_age_days: row.max_age_days })
        if (!saved.success) return { success: false as const, error: saved.error }
        return confirmCandidateProfile(saved.data.version)
    }
    return confirmCandidateProfile(version)
}
