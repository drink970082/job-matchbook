'use server'

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { prisma } from '@/lib/db'
import { setupSteps } from '@/lib/candidate-profile'
import { getIntakeFunnel } from '@/lib/activity-actions'
import { getStateCounts } from '@/lib/job-actions'
import { latestPass } from '@/lib/latest-pass'

// Web counterpart of MCP get_setup_status: what a fresh install still needs, by the one
// shared rule (candidate-profile.ts setupSteps). Until the profile is confirmed, the
// intake summary the operator reviews first (#227) rides along.
export async function getSetupStatus() {
    const [row, sources, firstPosting, mcpWrite, provider] = await Promise.all([
        prisma.candidate_profile.findUnique({ where: { id: 1 } }),
        prisma.watchlist.count(),
        prisma.job_postings.findFirst({ select: { id: true } }),
        Promise.all([prisma.audit_log, prisma.applications, prisma.status_history].map((t: any) =>
            t.findFirst({ where: { actor: 'mcp' }, select: { id: true } }))).then((rows) => rows.some(Boolean)),
        // The default provider (#253): set in Settings, AI provider; no pass runs without it.
        prisma.runtime_settings.findFirst({ where: { id: 1, provider_backend: { not: null } }, select: { id: true } }),
    ])
    // The AI client step is optional: a web-only user still finishes. Triage is not:
    // a posting it has not judged waits in progress (#317).
    const { complete, ...shared } = setupSteps(row, { sources, hasPosting: !!firstPosting, provider: !!provider })
    // ponytail: "connected" = an MCP write (audit actor mcp) has happened at least once;
    // a read-key client never ticks it (the step is optional).
    const steps = { aiClient: mcpWrite, ...shared }
    // `in_progress`: every posting let through so far, which the confirmation sends to evaluation.
    const intake = !steps.confirmed && steps.first_fetch
        ? { ...await getIntakeFunnel(), in_progress: (await getStateCounts()).in_progress } : null
    // The latest gated pass's dry run (#227): what the current profile would discard
    // among the waiting postings once confirmed.
    const preview = intake && (await latestPass())?.counts.requirements
    const wouldDiscard = Number.isInteger(preview?.would_discard) ? preview.would_discard as number : null
    // The version these steps were read from: the confirmation names it (#469).
    return { steps, complete, intake, wouldDiscard, profileVersion: row?.version ?? null }
}

// The copy-paste MCP templates under apps/web/templates/mcp (plain text, shared with
// docs/SETUP.md). Read at request time; the Docker image copies the directory.
const TEMPLATE_FILES = ['claude-code.txt', 'claude-desktop.json', 'codex.txt', 'chatgpt.txt',
    'prompt-set-me-up.txt', 'prompt-log-application.txt', 'prompt-update-from-email.txt'] as const

export async function getMcpTemplates() {
    const dir = path.join(process.cwd(), 'templates', 'mcp')
    return Object.fromEntries(TEMPLATE_FILES.map((f) => [f, readFileSync(path.join(dir, f), 'utf8')])) as
        Record<(typeof TEMPLATE_FILES)[number], string>
}
