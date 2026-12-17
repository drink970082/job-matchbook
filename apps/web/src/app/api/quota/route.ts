import { NextResponse } from 'next/server'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { prisma } from '@/lib/db'
import { parseObject } from '@/lib/pass-record'
import { subscriptionBackends } from '@/lib/provider-settings'

// The quota snapshots of the subscriptions the stored settings use, for the bar on the
// Activity page (components/QuotaBar.tsx). The worker's capture (ats_worker/usage.py) is the
// only writer of the file: one entry per backend, each with its own `as_of`. See
// docs/SPEC.md section 7.2.
export const dynamic = 'force-dynamic' // never cache; read the file every request

// The file lives next to the shared SQLite file (both in the db/ bind mount, /data in the
// container). Derived from DATABASE_URL so it tracks the DB location; QUOTA_FILE overrides
// for local dev where the worker writes elsewhere.
function usageFilePath(): string {
    if (process.env.QUOTA_FILE) return process.env.QUOTA_FILE
    const dbFile = (process.env.DATABASE_URL ?? '').replace(/^file:/, '')
    return path.join(dbFile ? path.dirname(dbFile) : '/data', 'quota.json')
}

const text = (v: unknown) => (typeof v === 'string' ? v : null)
const number = (v: unknown) => (typeof v === 'number' ? v : null)
const object = (v: unknown) => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})

// One backend's entry with every field of the type the bar renders. An entry that is missing
// or of another shape is one with no reading, never an error.
function snapshot(backend: string, entry: unknown) {
    const e = object(entry)
    const limits = (Array.isArray(e.limits) ? e.limits : []).map(object).flatMap((l) => {
        const used_percent = number(l.used_percent)
        return used_percent === null ? [] : [{ key: text(l.key) ?? '', used_percent,
            window_minutes: number(l.window_minutes), resets_at: number(l.resets_at) }]
    })
    return { backend, plan_type: text(e.plan_type), limits, as_of: text(e.as_of),
        auth_required: e.auth_required === true, login_command: text(e.login_command) }
}

export async function GET() {
    const [row, raw] = await Promise.all([
        prisma.runtime_settings.findUnique({ where: { id: 1 },
            select: { provider_backend: true, requirements_backend: true, triage_backend: true } }),
        fs.readFile(usageFilePath(), 'utf-8').catch(() => ''), // no capture has run yet
    ])
    const stored = parseObject(raw) // {} for a missing, cut-off or broken file
    return NextResponse.json({ snapshots: subscriptionBackends(row).map((b) => snapshot(b, stored[b])) })
}
