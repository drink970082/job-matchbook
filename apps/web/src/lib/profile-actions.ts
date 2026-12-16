'use server'

import { prisma } from '@/lib/db'
import type { Actor } from '@/lib/constants'
import { checkedActor } from '@/lib/action-helpers'
import { refused } from '@/lib/refusal'
import { type ProfileField, profileView, requirementsConfigured, toColumn, validateProfilePatch } from '@/lib/candidate-profile'

// --- Candidate profile (#224): the one row every worker stage reads -----------------
// A set merges the given fields over the stored ones; an actual change bumps `version`,
// stamps `changed_at` and is audited with the row it replaced. A no-op writes nothing.
// The worker reads the row from its next pass on. Look forward only (#225): postings
// with a verdict keep it. A changed requirement has the postings still waiting for triage
// checked again, up to one requirements call each (#470).

// The Settings form's read: the stored profile (null until set).
export async function getCandidateProfile() {
    const row = await prisma.candidate_profile.findUnique({ where: { id: 1 } })
    return { profile: row ? profileView(row) : null }
}

// The audit snapshot: the custom pack texts are private and long, so only their presence.
const snapshot = (row: Record<string, unknown>) => ({ ...row, custom_packs: row.custom_packs ? '(custom)' : null })

// The confirmation gate (#227): no requirements stage or triage call runs until the operator confirms
// the profile here, after reading the intake summary. No /api/v1 route and no MCP tool:
// the human who pays confirms. It needs a hard requirement, as setup completion does;
// without one every title-filter survivor would go straight to paid triage. `version` is the
// one the click is for: the version the profile form shows, or, on a page without the form,
// the one that page was last rendered with. Another stored version (an AI client's edit,
// another tab) is refused (#469). Once set it stays set; later edits apply look-forward.
export async function confirmCandidateProfile(version: number) {
    const error = await prisma.$transaction(async (tx) => {
        const row = await tx.candidate_profile.findUnique({ where: { id: 1 } })
        if (!row) return 'Fill in the candidate profile first'
        if (row.version !== version) {
            return 'The profile changed since this page loaded. Review it again in Settings, then confirm'
        }
        if (!requirementsConfigured(profileView(row))) return 'Set at least one hard requirement first'
        // Stamped here, not before the transaction waited to start: the worker's catch-up pass
        // needs `confirmed_at` later than the start of a pass that could not see it.
        const now = new Date().toISOString()
        const { count } = await tx.candidate_profile.updateMany({ where: { id: 1, confirmed_at: null },
            data: { confirmed_at: now } })
        if (count) {
            await tx.audit_log.create({ data: { at: now, actor: 'web', action: 'confirm',
                entity: 'candidate_profile', entity_id: 1, payload: JSON.stringify({ confirmed_at: now }) } })
        }
        return null
    })
    return error ? { success: false, error } : { success: true }
}

export async function setCandidateProfile(input: Record<string, unknown>, actor: Actor = 'web') {
    try {
        checkedActor(actor)
        const current = await prisma.candidate_profile.findUnique({ where: { id: 1 }, select: { custom_triage_context: true } })
        const storedText = current?.custom_triage_context
            ? (JSON.parse(current.custom_triage_context) as { profile_text: string }).profile_text : undefined
        const patch = validateProfilePatch(input, storedText)
        const columns = Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, toColumn(k as ProfileField, v)]))
        const data = await prisma.$transaction(async (tx) => {
            const before = await tx.candidate_profile.findUnique({ where: { id: 1 } })
            if (before && Object.entries(columns).every(([k, v]) => (before as Record<string, unknown>)[k] === v)) {
                return { ...profileView(before), unchanged: true }
            }
            const now = new Date().toISOString()
            const stamp = { ...columns, actor, changed_at: now, updated_at: now }
            const row = await tx.candidate_profile.upsert({
                where: { id: 1 },
                create: { id: 1, version: 1, ...stamp },
                update: { ...stamp, version: { increment: 1 } },
            })
            await tx.audit_log.create({ data: {
                at: now, actor, action: before ? 'update' : 'add', entity: 'candidate_profile', entity_id: 1,
                payload: JSON.stringify(before ? { before: snapshot(before), after: snapshot(row) } : snapshot(row)),
            } })
            return { ...profileView(row), unchanged: false }
        })
        return { success: true as const, data }
    } catch (error) {
        return refused(error)
    }
}
