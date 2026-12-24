import type { SetupFlow } from './setup-actions'

// The one next step of setup, for MCP get_setup_status: the page Setup shows the same step. Null
// once a run has judged and nothing holds the rest up.
export function nextStep(flow: SetupFlow, open: boolean, writes: boolean): string | null {
    const { running, progress, fetched } = flow
    if (!open) {
        if (!flow.waiting || !flow.stopped) return null
        // `stopped` is the last run's: a repair since shows only once another has run.
        return {
            provider: 'Judging stopped because the AI provider did not answer as it should. The operator checks it in the web: Settings, AI provider, Test connection. If it is repaired already, they start a run with Run now.',
            limit: 'The last run reached a limit of Settings, AI provider. The next run judges more; the operator can raise the limit there.',
            profile: 'The profile is too long to be judged with. Shorten its lists or experience, once the operator agrees. If that is done already, they start a run in the web with Run now.',
        }[flow.stopped]
    }
    switch (flow.next) {
        case 'profile':
            return (writes ? 'Save the candidate profile with set_candidate_profile, as the operator states it.' : 'The operator fills in the profile in the web, Settings: this key only reads.') +
                ' It needs one target role and at least one requirement: places, work authorization, clearance, education, a minimum salary, or leaving out internships or contract work (the years limit alone is not enough).'
        case 'companies':
            return writes ? 'Ask the operator which companies to watch, and add each with add_source.' : 'The operator adds companies in the web, Companies: this key only reads.'
        case 'provider':
            return 'The operator chooses the AI provider in the web, on the page Setup. No tool can.'
        case 'fetch':
            if (running) return `The first fetch is running (${progress.boards} of ${progress.of || '?'} boards read). Call get_setup_status again in a minute.`
            if (!fetched || fetched.stale) {
                return `${flow.failed ? 'The last run failed. ' : fetched ? 'The title words or the companies changed since the last fetch. ' : ''}` +
                    'The operator starts a fetch in the web, with Run now. No tool can.'
            }
            if (fetched.ages.find((a) => a.days === flow.maxAgeDays)?.fits === 0) {
                return `No posting fits yet. Tell the operator what first_fetch says${fetched.failed ? ` (${fetched.failed} boards could not be read)` : ''}, and offer a longer ` +
                    'age limit, wider title words, or more companies. Or they finish on the page Setup in the web, and later runs judge what they find.'
            }
            return 'Tell the operator what first_fetch says. Then they press Start judging in the web, on the page Setup, which confirms the profile. No tool can.'
        case 'postings':
            if (running && progress.queued === null) return `A run is reading the boards (${progress.boards} of ${progress.of || '?'}); judging comes next. Call get_setup_status again in a minute.`
            if (running) return `The first postings are being judged (${progress.judged} of ${progress.queued}). Call get_setup_status again in a minute.`
            return `${flow.failed ? 'The last run failed. ' : ''}The operator starts a run in the web, with Run now: it judges the waiting postings. No tool can.`
    }
}

// What the first fetch found, before the confirmation: what the title words dropped, and how many
// postings fit them under each age limit. No requirement has cut one yet: the worker's gate waits
// for the confirmation.
export function firstFetch({ fetched }: SetupFlow) {
    return fetched && {
        listed: fetched.listed, boards_failed: fetched.failed,
        dropped_by_title: fetched.droppedTitle, dropped_title_examples: fetched.examples,
        by_age: fetched.ages.map(({ days, fits }) => ({ max_age_days: days, postings: fits })),
        outdated: fetched.stale,
    }
}
