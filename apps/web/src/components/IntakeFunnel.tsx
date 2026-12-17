import type { FunnelStage, PassFunnel, WindowFunnel } from '@/lib/intake-funnel'

// How the stages and reasons are named; a reason not named here (a requirement check) is shown
// as recorded.
const STAGE_LABEL: Record<string, string> = {
    dropped: 'Dropped by title, age or the feed gate',
    new: 'Not a new posting',
    in_progress: 'In progress',
    cut: 'Cut',
    closed: 'Closed or applied since',
}
const REASON_LABEL: Record<string, string> = {
    feed_gate: 'feed gate (inactive, category)', already_stored: 'already stored', duplicate: 'listed twice in the feed', unreadable: 'could not be read',
    in_progress: 'in progress', requirements: 'by a requirement', triage: 'by triage', human: 'by you',
}

const listText = (counts: Record<string, number>, checks?: Record<string, number>): string =>
    Object.entries(counts).filter(([, count]) => count !== 0)
        .map(([reason, count]) => `${REASON_LABEL[reason] ?? reason} ${count.toLocaleString('en-US')}`
            // A requirements cut's failed checks follow it in parentheses.
            + (reason === 'requirements' && checks ? ` (${listText(checks)})` : ''))
        .join(', ')

const reasonText = (stage: FunnelStage): string => listText(stage.reasons, stage.checks)

// The newest pass with intake figures can be older than the last pass, so its table says when it
// started. UTC: the server and the browser print the same text.
export const latestPassTitle = (funnel: PassFunnel) => `Latest pass, started ${funnel.started_at.slice(0, 16).replace('T', ' ')} UTC`

// One part of the intake funnel (#248): what came in, what each stage took out, what is kept.
// The latest pass starts at its listings, the 7 days at the postings they stored.
export function Funnel({ title, funnel }: { title: string; funnel: PassFunnel | WindowFunnel }) {
    const count = (v: number) => v.toLocaleString('en-US')
    return (
        <table className="w-full text-sm">
            <caption className="pb-1 text-left font-medium">{title}</caption>
            <tbody>
                <tr>
                    <th scope="row" className="text-left font-normal">{'stored' in funnel ? 'New postings stored' : 'Listings seen'}</th>
                    <td className="text-right">{count(funnel.stages[0].input)}</td>
                </tr>
                {funnel.stages.map((s) => (
                    <tr key={s.stage} className={s.reasons.unaccounted ? 'text-amber-600' : 'text-muted-foreground'}>
                        <th scope="row" className="text-left font-normal">
                            {STAGE_LABEL[s.stage]}
                            {reasonText(s) && <span className="block text-xs">{reasonText(s)}</span>}
                        </th>
                        <td className="text-right align-top">{count(s.output - s.input)}</td>
                    </tr>
                ))}
                <tr><th scope="row" className="text-left font-medium">Kept</th><td className="text-right font-medium">{count(funnel.kept)}</td></tr>
            </tbody>
        </table>
    )
}
