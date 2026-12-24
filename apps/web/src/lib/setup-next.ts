import type { SetupFlow } from './setup-actions'

// The one next step of setup, for MCP get_setup_status: the page Setup shows the same step. Null
// once a run has judged and nothing holds the rest up.
export function nextStep(flow: SetupFlow, open: boolean): string | null {
    const { running, progress, fetched } = flow
    if (!open) {
        if (!flow.waiting || !flow.stopped) return null
        return {
            provider: 'Judging stopped because the AI provider did not answer as it should. The operator checks it in the web: Settings, AI provider, Test connection.',
            limit: 'The last run reached a limit of Settings, AI provider. The next run judges more; the operator can raise the limit there.',
            profile: 'The profile is too long to be judged with. Shorten its lists or experience with set_candidate_profile, once the operator agrees.',
        }[flow.stopped]
    }
    switch (flow.next) {
        case 'profile':
            return 'Save the candidate profile with set_candidate_profile, as the operator states it. It needs at least one requirement and one target role.'
        case 'companies':
            return 'Ask the operator which companies to watch, and add each with add_source.'
        case 'provider':
            return 'The operator chooses the AI provider in the web, on the page Setup. No tool can.'
        case 'fetch':
            if (running) return `The first fetch is running (${progress.boards} of ${progress.of || '?'} boards read). Call get_setup_status again in a minute.`
            if (!fetched || fetched.stale) {
                return `${flow.failed ? 'The last run failed. ' : fetched ? 'The title words or the companies changed since the last fetch. ' : ''}` +
                    'The operator starts a fetch in the web, with Run now. No tool can.'
            }
            return 'Tell the operator what first_fetch says. Then they press Start judging in the web, on the page Setup, which confirms the profile. No tool can.'
        case 'postings':
            if (running) return `The first postings are being judged (${progress.judged} of ${progress.queued ?? '?'}). Call get_setup_status again in a minute.`
            return `${flow.failed ? 'The last run failed. ' : ''}The operator starts a run in the web, with Run now: it judges the waiting postings. No tool can.`
    }
}

// What the first fetch found, before the confirmation: what the title words dropped, and how many
// postings a run would judge under each age limit.
export function firstFetch({ fetched }: SetupFlow) {
    return fetched && {
        listed: fetched.listed, boards_failed: fetched.failed,
        dropped_by_title: fetched.droppedTitle, dropped_title_examples: fetched.examples,
        by_age: fetched.ages.map(({ days, fits }) => ({ max_age_days: days, postings: fits })),
        outdated: fetched.stale,
    }
}
