import { render, screen } from '@testing-library/react'
import { AppShell } from '@/components/AppShell'
import { pageProblem } from '@/lib/page-problem'

jest.mock('@/lib/setup-actions', () => ({ getSetupStatus: async () => ({ complete: true, steps: {} }) }))
jest.mock('@/lib/job-actions', () => ({ getNewJobsCount: async () => 0 }))
jest.mock('@/lib/page-problem')
jest.mock('@/lib/pass-request-actions', () => ({ getRunState: async () => null }))
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }), useSearchParams: () => new URLSearchParams(window.location.search) }))

test('a problem is one line above the page that links to Runs', async () => {
    jest.mocked(pageProblem).mockResolvedValue('Last run failed: crashed.')
    render(await AppShell({ active: '/jobs', children: <main>the page</main> }))
    const line = screen.getByText(/Last run failed: crashed\./)
    expect(line.compareDocumentPosition(screen.getByText('the page'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(screen.getByRole('link', { name: 'See Runs' })).toHaveAttribute('href', '/runs')
    expect(screen.getByRole('navigation')).toHaveTextContent(/^JobsApplicationsCompaniesRunsSettings$/)
})

test('with nothing to act on there is no line', async () => {
    jest.mocked(pageProblem).mockResolvedValue(null)
    render(await AppShell({ active: '/runs', children: null }))
    expect(screen.queryByRole('link', { name: 'See Runs' })).toBeNull()
})
