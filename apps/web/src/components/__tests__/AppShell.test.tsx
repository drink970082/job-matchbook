import { render, screen } from '@testing-library/react'
import { AppShell } from '@/components/AppShell'
import { pageProblem } from '@/lib/page-problem'

jest.mock('@/lib/setup-actions', () => ({ getSetupStatus: async () => ({ complete: true, steps: {} }) }))
jest.mock('@/lib/job-actions', () => ({ getNewJobsCount: async () => 0 }))
jest.mock('@/lib/page-problem')

test('a problem is one line above the page that links to Activity, which is not a tab', async () => {
    jest.mocked(pageProblem).mockResolvedValue('Last pass failed: crashed.')
    render(await AppShell({ active: '/jobs', children: <main>the page</main> }))
    const line = screen.getByText(/Last pass failed: crashed\./)
    expect(line.compareDocumentPosition(screen.getByText('the page'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(screen.getByRole('link', { name: 'See Activity' })).toHaveAttribute('href', '/activity')
    expect(screen.getByRole('navigation')).toHaveTextContent(/^ApplicationsJobsSourcesSettings$/)
})

test('with nothing to act on there is no line', async () => {
    jest.mocked(pageProblem).mockResolvedValue(null)
    render(await AppShell({ children: null }))
    expect(screen.queryByRole('link', { name: /Activity/ })).toBeNull()
})
