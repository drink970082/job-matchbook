'use server'

import { prisma } from '@/lib/db'
import { AI_CLIENT_CONNECTED } from '@/lib/client-keys'
import { setupSteps } from '@/lib/candidate-profile'
import { getIntakeFunnel } from '@/lib/activity-actions'
import { getStateCounts } from '@/lib/job-actions'
import { latestPass } from '@/lib/latest-pass'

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
        // The default provider (#253): set in Settings, AI provider; no pass runs without it.
        prisma.runtime_settings.findFirst({ where: { id: 1, provider_backend: { not: null } }, select: { id: true } }),
    ])
    // The AI client step is optional: a web-only user still finishes. Triage is not:
    // a posting it has not judged waits in progress (#317).
    const { complete, ...shared } = setupSteps(row, { sources, hasPosting: !!firstPosting, provider: !!provider })
    const steps = { aiClient, ...shared }
    // `in_progress`: every posting let through so far, which the confirmation sends to evaluation.
    const intake = !steps.confirmed && steps.first_fetch
        ? { ...await getIntakeFunnel(), in_progress: (await getStateCounts()).in_progress } : null
    // The latest gated pass's dry run (#227): what the current profile would cut
    // among the waiting postings once confirmed.
    const preview = intake && (await latestPass())?.counts.requirements
    const wouldCut = preview?.would_cut ?? null
    // The version these steps were read from: the confirmation names it (#469).
    return { steps, complete, intake, wouldCut, profileVersion: row?.version ?? null }
}
