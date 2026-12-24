import { render, screen } from '@testing-library/react'
import { SetupFlowPage } from '@/components/SetupFlowPage'
import { RunProvider } from '@/components/RunPassButton'
import type { RunState } from '@/lib/pass-request-actions'
import type { SetupFlow } from '@/lib/setup-actions'
import type { SetupStep } from '@/lib/setup-steps'

// Where the setup page must not say something false or leave the user without a way on (#603).
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn(), push: jest.fn() }) }))
jest.mock('@/lib/setup-actions')
jest.mock('@/lib/pass-request-actions')
jest.mock('@/lib/provider-actions')
jest.mock('@/lib/client-key-actions')
jest.mock('@/lib/public-url-actions')
jest.mock('@/lib/watchlist-actions')

const FETCHED = { listed: 249, failed: 0, droppedTitle: 0, examples: [], stale: false, ages: [{ days: 14, fits: 12 }, { days: 30, fits: 41 }] }
const FLOW = { next: 'fetch', companies: ['Acme'], provider: true, version: 1, maxAgeDays: 30, jev: true, limit: 300, capUsd: 0.1,
    running: false, failed: false, progress: { boards: 0, of: 0, judged: 0, queued: null }, fetched: FETCHED,
    judged: false, stopped: null, boardsFailed: 0, kept: 0, cut: 0, waiting: 0, decided: [], why: {} } as unknown as SetupFlow
const AFTER = { next: 'postings', fetched: null } as const
function show(step: SetupStep, flow: Partial<SetupFlow>, state: Partial<RunState> = {}) {
    render(<RunProvider initial={{ request: null, lastStarted: null, running: false, spentUsd: null, container: true, ...state }}>
        <SetupFlowPage step={step} initial={{ ...FLOW, ...flow }} templates={{} as any} url="http://127.0.0.1:3001/mcp" /></RunProvider>)
}

test('a provider that failed is named, not the profile', () => {
    show('postings', { ...AFTER, judged: true, stopped: 'provider', cut: 12, waiting: 200, why: { location: 12 } })
    expect(screen.getByRole('heading', { name: '200 postings still wait' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Check the AI provider' })).toHaveAttribute('href', '/settings?section=provider')
    expect(screen.queryByText(/Change your places/)).toBeNull()
})

test('a judging run that failed offers another one, whatever the worker answered', () => {
    show('postings', { ...AFTER, failed: true }, { request: 'started' })
    expect(screen.getByText(/The last run failed/)).toBeInTheDocument()
})

test('the fetch step of a confirmed profile shows the postings, never a fetch to start', () => {
    show('fetch', { ...AFTER, judged: true, kept: 3, cut: 2 })
    expect(screen.getByRole('heading', { name: '3 postings are left for you' })).toBeInTheDocument()
})

test('figures from before a change are not shown: the page asks for a new fetch', () => {
    show('fetch', { fetched: { ...FETCHED, stale: true } })
    expect(screen.getByRole('heading', { name: 'Fetch again' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Start judging/ })).toBeNull()
})

test('with nothing to judge the main button leads to the companies', () => {
    show('fetch', { fetched: { ...FETCHED, failed: 3, ages: [{ days: 30, fits: 0 }] } })
    expect(screen.getByRole('link', { name: 'Check the companies' })).toHaveAttribute('href', '/companies')
    expect(screen.queryByRole('button', { name: /Start judging/ })).toBeNull()
})

test('a run the spend cap or the posting limit would stop says so before it starts', () => {
    show('fetch', { fetched: { ...FETCHED, ages: [{ days: 30, fits: 1200 }] }, limit: null })
    expect(screen.getByRole('button', { name: 'Start judging 1,200 postings, about $0.14' })).toBeEnabled()
    expect(screen.getByText(/A run stops at \$0\.10/)).toBeInTheDocument()
})
