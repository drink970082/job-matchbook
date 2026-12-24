import { firstFetch, nextStep } from '@/lib/setup-next'
import type { SetupFlow } from '@/lib/setup-actions'

const fetched = { listed: 90, failed: 1, droppedTitle: 40, examples: ['Member of Technical Staff'], stale: false,
    ages: [{ days: 7, fits: 0 }, { days: 14, fits: 2 }, { days: 30, fits: 12 }, { days: 60, fits: null }] }
const flow = (over: Partial<SetupFlow>) => ({ next: 'profile', running: false, failed: false, judged: false, stopped: null, waiting: 0, maxAgeDays: 30,
    fetched: null, progress: { boards: 0, of: 0, judged: 0, queued: null }, ...over }) as SetupFlow

test.each<[string, Partial<SetupFlow>, RegExp]>([
    ['no profile', {}, /set_candidate_profile/],
    ['no company', { next: 'companies' }, /add_source/],
    ['no provider', { next: 'provider' }, /AI provider in the web.*No tool can/],
    ['nothing fetched', { next: 'fetch' }, /^The operator starts a fetch.*Run now/],
    ['a failed fetch', { next: 'fetch', failed: true }, /^The last run failed.*Run now/],
    ['a fetch that goes', { next: 'fetch', running: true, progress: { boards: 3, of: 8, judged: 0, queued: null } }, /3 of 8 boards/],
    ['figures of other words', { next: 'fetch', fetched: { ...fetched, stale: true } }, /changed since.*Run now/],
    ['a fetch to look at', { next: 'fetch', fetched }, /first_fetch.*Start judging/],
    ['a fetch with nothing that fits', { next: 'fetch', fetched, maxAgeDays: 7 }, /^No posting fits yet\. .*1 boards could not be read.*longer age limit/],
    ['a run that reads boards', { next: 'postings', running: true, progress: { boards: 2, of: 8, judged: 0, queued: null } }, /reading the boards \(2 of 8\)/],
    ['confirmed, no run', { next: 'postings' }, /^The operator starts a run.*Run now/],
    ['judging', { next: 'postings', running: true, progress: { boards: 8, of: 8, judged: 5, queued: 12 } }, /5 of 12/],
])('%s has one next step', (_, over, step) => {
    expect(nextStep(flow(over), true, true)).toMatch(step)
})

test('nothing is next once a run has judged, unless something holds the waiting postings up', () => {
    const done = { next: 'postings', judged: true } as const
    expect(nextStep(flow(done), false, true)).toBeNull()
    expect(nextStep(flow({ ...done, stopped: 'limit' }), false, true)).toBeNull() // none waits
    expect(nextStep(flow({ ...done, waiting: 3, stopped: 'limit' }), false, true)).toMatch(/limit/)
    expect(nextStep(flow({ ...done, waiting: 3, stopped: 'provider' }), false, true)).toMatch(/Test connection/)
    expect(nextStep(flow({ ...done, waiting: 3, stopped: 'profile' }), false, true)).toMatch(/too long/)
})

test('a judged install whose provider or profile was taken away has that as its next step', () => {
    expect(nextStep(flow({ next: 'provider', judged: true }), true, true)).toMatch(/AI provider/)
})

test('the first fetch gives the count at each age and the dropped titles', () => {
    expect(firstFetch(flow({}))).toBeNull()
    expect(firstFetch(flow({ fetched }))).toEqual({ listed: 90, boards_failed: 1, dropped_by_title: 40, outdated: false,
        dropped_title_examples: ['Member of Technical Staff'],
        by_age: [{ max_age_days: 7, postings: 0 }, { max_age_days: 14, postings: 2 }, { max_age_days: 30, postings: 12 }, { max_age_days: 60, postings: null }] })
})

test('a read key is sent to the web, not to a tool it does not have', () => {
    for (const next of ['profile', 'companies'] as const) {
        expect(nextStep(flow({ next }), true, false)).toMatch(/in the web.*this key only reads/)
        expect(nextStep(flow({ next }), true, false)).not.toMatch(/set_candidate_profile|add_source/)
    }
})
