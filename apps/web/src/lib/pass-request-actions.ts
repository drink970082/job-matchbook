'use server'

import { prisma } from '@/lib/db'
import { latestPass } from '@/lib/latest-pass'

// "Run a pass now" (#551): the web asks, the worker daemon decides. A `pass_requests` row; the
// daemon's poll claims it within 5 s and answers under the pass lock: `started`, `already_running`,
// or `too_soon` (15 minutes after the last pass started, schedule.py `requested_pass_waits`). A
// request older than 40 s is never run (polls.PASS_REQUEST_WINDOW_S): the worker answers it
// `expired`, which reads as no answer. No MCP tool asks for one.

const WAIT_MS = 40_000
const HOUR = 3_600_000

export type RequestState = 'asked' | 'started' | 'already_running' | 'too_soon' | 'no_answer' | 'not_started'

export interface RunState {
    request: RequestState | null
    // The newest pass: when it started, and whether it is running (not past its interval, when the
    // page calls it hung).
    lastStarted: string | null
    running: boolean
    // What it spent on triage, when the provider is metered.
    spentUsd: string | null
    // Where the worker runs, for the command that starts it.
    container: boolean
}

export async function requestPass(): Promise<{ id: number }> {
    const { id } = await prisma.pass_requests.create({ data: { requested_at: new Date().toISOString() }, select: { id: true } })
    return { id }
}

export async function getRunState(requestId?: number): Promise<RunState> {
    const [pass, row, settings] = await Promise.all([
        latestPass(),
        Number.isInteger(requestId) ? prisma.pass_requests.findUnique({ where: { id: requestId } }) : null,
        prisma.runtime_settings.findUnique({ where: { id: 1 }, select: { pass_interval_hours: true } }),
    ])
    const now = Date.now()
    const hours = typeof pass?.config.schedule_hours === 'number' ? pass.config.schedule_hours : settings?.pass_interval_hours ?? 24
    const running = pass?.status === 'running' && now - Date.parse(pass.startedAt) <= hours * HOUR
    const waited = row ? now - Date.parse(row.requested_at) >= WAIT_MS : false
    const request: RequestState | null = !row ? null
        : row.outcome === 'started' || row.outcome === 'already_running' || row.outcome === 'too_soon' ? row.outcome
            : row.outcome === 'expired' ? 'no_answer'
                : !waited ? 'asked' : row.claimed_at ? 'not_started' : 'no_answer'
    const spent = pass?.counts.triage?.spent_usd
    return {
        request,
        lastStarted: pass?.startedAt ?? null,
        running,
        spentUsd: pass?.config.triage?.backend === 'openrouter-native' && spent !== undefined ? String(spent) : null,
        container: typeof pass?.config.container === 'boolean' ? pass.config.container
            : (process.env.COMPOSE_PROFILES ?? '').split(',').includes('worker'),
    }
}
