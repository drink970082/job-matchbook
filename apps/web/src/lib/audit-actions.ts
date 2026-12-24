'use server'

import { prisma } from '@/lib/db'
import { parseObject } from '@/lib/pass-record'
import { historyDay } from '@/lib/utils'
import { answerTitle, TOPICS, type TopicId } from '@/lib/application-answers'

// The Activity page's timeline: what the user and the AI client changed, one line per
// `audit_log` row (docs/SPEC.md section 9 "The timeline"). What a pass did is activity-actions.ts.

// `day`: the day the change is for (an application's date, a status change's), as a date or a
// timestamp; the page shows it when it is not the day of the write.
// `putBack`: the newest removal of a board that is not on the watchlist now, so the page offers it (#558).
export interface AuditItem { id: number; at: string; actor: string; text: string; day?: string; putBack?: boolean }
export interface AuditPage { items: AuditItem[]; hasMore: boolean }

// Newest first by write time. `after` is the last row already shown: rows are never deleted or
// moved, so a page starts right below it whatever was written since and however many share its time.
export async function getActivityTimeline(after?: number, limit = 30): Promise<AuditPage> {
    const take = Number.isInteger(limit) ? Math.min(Math.max(limit, 1), 100) : 30
    const rows = await prisma.audit_log.findMany({ orderBy: [{ at: 'desc' }, { id: 'desc' }], take: take + 1,
        ...(Number.isInteger(after) && { cursor: { id: after }, skip: 1 }) })
    const page = rows.slice(0, take)
    const jobIds = page.filter((r) => OVERRIDES.includes(r.entity)).map((r) => r.entity_id)
    const jobs = new Map((jobIds.length ? await prisma.job_postings.findMany({ where: { id: { in: jobIds } },
        select: { id: true, company_name: true, job_title: true } }) : []).map((j) => [j.id, `${j.company_name} - ${j.job_title}`]))
    const removed = new Map(page.filter((r) => BOARDS.includes(r.entity) && r.action === 'remove').flatMap((r) => {
        const { source, slug } = parseObject(r.payload)
        return text(source) && text(slug) ? [[r.id, { source: source as string, slug: slug as string }] as const] : []
    }))
    const back = new Set((removed.size ? await prisma.watchlist.findMany({ where: { OR: [...removed.values()] },
        select: { source: true, slug: true } }) : []).map((b) => `${b.source}/${b.slug}`))
    // The newest removal of each board, also one on an earlier page: an older one holds an older name and recipe.
    const newest = new Map<string, number>()
    for (const r of removed.size ? await prisma.audit_log.findMany({ where: { entity: { in: BOARDS }, action: 'remove' },
        orderBy: [{ at: 'desc' }, { id: 'desc' }], select: { id: true, payload: true } }) : []) {
        const { source, slug } = parseObject(r.payload)
        if (!newest.has(`${source}/${slug}`)) newest.set(`${source}/${slug}`, r.id)
    }
    const putBack = (id: number) => {
        const b = removed.get(id)
        const key = b && `${b.source}/${b.slug}`
        return !!key && !back.has(key) && newest.get(key) === id
    }
    return { items: page.map((r) => ({ id: r.id, at: r.at, actor: r.actor, ...describe(r, jobs), ...(putBack(r.id) && { putBack: true }) })),
        hasMore: rows.length > take }
}

// The second name of each pair is the table's name in rows an earlier version wrote.
const OVERRIDES = ['overrides', 'job_triage_overrides']
const BOARDS = ['watchlist', 'watched_companies']

const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined)
const object = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? v as Record<string, unknown> : {})
const dated = (v: unknown): { day?: string } => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? { day: v } : {})

// One plain-English line per row. The payload is the row as written, or {before, after}; one that
// cannot be read, or lacks a name, leaves the id to say which row it was.
function describe(r: { entity: string; action: string; entity_id: number; payload: string }, jobs: Map<number, string>): { text: string; day?: string } {
    const p = parseObject(r.payload)
    const row = object(p.after ?? p)
    const line = (s: string) => ({ text: s })
    switch (r.entity) {
        case 'watchlist':
        case 'watched_companies': {
            const board = text(row.name) ?? (text(row.source) && text(row.slug) ? `${row.source}/${row.slug}` : `${r.entity_id}`)
            if (r.action === 'update') {
                const was = object(p.before)
                const at = (b: Record<string, unknown>) => (text(b.source) && text(b.slug) ? `${b.source}/${b.slug}` : undefined)
                const moved = at(was) && at(row) && at(was) !== at(row) ? `: ${at(was)} -> ${at(row)}` : ''
                return line(text(was.name) && was.name !== row.name ? `Renamed board ${was.name} to ${board}${moved}` : `Changed board ${board}${moved}`)
            }
            return line(`${({ add: 'Added', remove: 'Removed' } as Record<string, string>)[r.action] ?? 'Changed'} board ${board}`)
        }
        case 'overrides':
        case 'job_triage_overrides': {
            const job = jobs.get(r.entity_id) ?? `posting ${r.entity_id} (no longer stored)`
            const decision = ({ kept: 'keep', keep: 'keep', cut: 'cut', skip: 'cut' } as Record<string, string>)[String(row.decision)]
            // A rescue of the human's own cut, and an Undo that leaves no decision, remove the row.
            if (r.action === 'remove') return line(decision ? `Took back the decision to ${decision} ${job}` : `Took back the decision on ${job}`)
            return line(`${{ keep: 'Kept', cut: 'Cut' }[decision] ?? 'Decided on'} ${job}`)
        }
        case 'applications': {
            const names = [text(row.company_name), text(row.job_title)].filter(Boolean).join(' - ')
            const app = names || `application ${r.entity_id}`
            switch (r.action) {
                case 'add': return { text: names ? `Applied to ${app}` : `Added ${app}`, ...dated(row.date_applied) }
                case 'status': {
                    const history = object(p.history)
                    const status = text(history.status)
                    // A change stamped when it was made, on this server's day: sent with no date (an AI
                    // client's), and that day can be the reader's tomorrow. The stamp names it in any zone.
                    const stamp = text(history.timestamp)
                    const undated = stamp && !/T(00|12):00:00\.000Z$/.test(stamp) && historyDay(stamp) === p.day
                    const day = undated ? stamp : p.day ?? stamp
                    return { text: status ? `${app} -> ${status}` : `Changed the status of ${app}`, ...dated(day) }
                }
                case 'remove': return line(names ? `Deleted the application ${app}` : `Deleted ${app}`)
                case 'link': return line(`Linked ${app} to its posting`)
                case 'unlink': return line(`Unlinked ${app} from its posting`)
                case 'remove_history': return line(`Removed ${text(object(p.removed).status) ?? 'a status'} from the history of ${app}`)
                default: return line(`Edited ${app}`)
            }
        }
        // A posting an AI client added (add_posting, #570); its description is only counted.
        case 'job_postings': {
            const names = [text(row.company_name), text(row.job_title)].filter(Boolean).join(' - ')
            return line(`Added the posting ${names || r.entity_id}`)
        }
        case 'candidate_profile': return line(r.action === 'confirm' ? 'Confirmed the candidate profile' : 'Updated the candidate profile')
        // The payload names the answer, never its text.
        case 'application_answers': {
            const topic = text(p.topic)
            const what = topic && Object.hasOwn(TOPICS, topic) ? answerTitle({ topic: topic as TopicId, name: text(p.name) ?? '' }) : `${r.entity_id}`
            return line(`${({ add: 'Saved', update: 'Changed', remove: 'Removed' } as Record<string, string>)[r.action] ?? 'Changed'} the application answer "${what}"`)
        }
        // The two tables the candidate profile replaced.
        case 'candidate_preferences':
        case 'jev_profile': return line('Updated the candidate profile')
        // One row, two forms: each form's payload carries its own columns.
        case 'runtime_settings': return line('pass_interval_hours' in row ? 'Updated the source settings'
            : 'provider_backend' in row ? 'Updated the AI provider settings' : 'Updated the settings')
        // The payload names the key, never its value (#253).
        case 'runtime_secrets': {
            const verb = ({ add: 'Set', update: 'Replaced', remove: 'Cleared' } as Record<string, string>)[r.action] ?? 'Changed'
            return line(`${verb} ${text(p.name) ? `the ${p.name}` : 'a provider'} key${p.reason === 'base_url_changed' ? ' (its base URL changed)' : ''}`)
        }
        // The payload names the client key and its scope, never the key or its hash (#550).
        case 'api_keys': return line(`${r.action === 'revoke' ? 'Revoked' : 'Created'} the client key ${text(p.name) ?? r.entity_id}${
            r.action === 'revoke' ? '' : p.scope === 'read_write' ? ' (read and write)' : ' (read only)'}`)
        // The public URL (#421): the one app_settings key the web audits.
        case 'app_settings': return line(p.key !== 'public_url' ? `Other change: ${r.action} ${r.entity}`
            : text(p.after) ? `Set the public URL to ${p.after}` : 'Cleared the public URL')
        // The payload names the client and its redirect host, never a token or its hash (#421).
        case 'oauth_grants': {
            const who = `${text(p.client_name) ?? r.entity_id}${text(p.redirect_host) ? ` (${p.redirect_host})` : ''}`
            if (r.action === 'add') return line(`Approved ${who} to sign in, ${p.scope === 'read' ? 'read only' : 'read and write'}`)
            const why = ({ code_replayed: ': its sign-in code was used twice', refresh_replayed: ': a refresh token was used twice',
                client_revoked: ': the client disconnected' } as Record<string, string>)[text(p.reason) ?? ''] ?? ''
            return line(`Revoked the grant of ${who}${why}`)
        }
        default: return line(`Other change: ${r.action} ${r.entity}`)
    }
}
