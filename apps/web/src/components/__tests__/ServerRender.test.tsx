import { render } from '@testing-library/react'
import { renderToString } from 'react-dom/server.node'

import { ApplicationTable } from '../ApplicationTable'
import { DiscoveredJobsTable } from '../DiscoveredJobsTable'
import { SankeyChart } from '../SankeyChart'
import { TimelineHeatmap } from '../TimelineHeatmap'

// What the server renders must be what the browser's first render produces, or
// hydration fails (React 418/423). These pin the server HTML of the client components
// that once differed from it.

// Next's bundled React renders a <title> with several children as an empty
// <title></title> on the server, so the client's text has nothing to hydrate against.
// Every tooltip must therefore be one string.
it('SankeyChart renders each tooltip as one string', () => {
    const html = renderToString(<SankeyChart data={[
        { from: 'Applied', to: 'Screening', value: 3 },
        { from: 'Screening', to: 'Rejected', value: 1 },
    ]} />)
    expect(html).toContain('<title>Applied: 3</title>')
    expect(html).toContain('<title>Applied → Screening: 3</title>')
})

// The server runs in UTC and the viewer does not, so "today" differs for part of each
// day: nothing derived from it may reach the server HTML.
it('TimelineHeatmap renders its date grid only after mount', () => {
    const data = [{ date: '2026-06-01', count: 2 }]
    const legend = 5
    expect(renderToString(<TimelineHeatmap data={data} />).match(/<rect/g)).toHaveLength(legend)
    const { container } = render(<TimelineHeatmap data={data} />)
    expect(container.querySelectorAll('rect').length).toBeGreaterThan(legend + 300)
})

it('DiscoveredJobsTable renders the posted age only after mount', () => {
    const props = {
        data: [{ id: 1, source: 's', company_name: 'Acme', job_title: 'Engineer', job_url: 'https://a.test/1',
            posted_at: '2026-06-01', state: 'kept' as const }] as any[],
        total: 1, page: 0, size: 25, filters: { search: '', searchScope: 'metadata' as const }, loading: false,
        loadError: false, onPageChange: jest.fn(), onFilterChange: jest.fn(), onMarkApplied: jest.fn(),
        onViewJD: jest.fn(), onNotInterested: jest.fn(), onRescue: jest.fn(),
    }
    expect(renderToString(<DiscoveredJobsTable {...props} />)).not.toMatch(/(\d+d ago|today)<\/td>/)
    const { container } = render(<DiscoveredJobsTable {...props} />)
    expect(container.textContent).toMatch(/\d+d ago/)
})

it('ApplicationTable drops this year from a date only after mount', () => {
    const year = new Date().getFullYear()
    const props = {
        data: [{ id: 1, company_name: 'Acme', job_title: 'SWE', status: 'Applied', category: 'SWE',
            date_applied: `${year}-03-05`, notes: '' }] as any[],
        categories: ['SWE'], categoriesInUse: [], total: 1, page: 0, size: 10, onPageChange: jest.fn(), onFilterChange: jest.fn(),
        onStatusChange: jest.fn(), onDelete: jest.fn(), onHistory: jest.fn(), onLink: jest.fn(), onUnlink: jest.fn(),
    }
    expect(renderToString(<ApplicationTable {...props} />)).toContain(`Mar 5, ${year}`)
    const { container } = render(<ApplicationTable {...props} />)
    expect(container.textContent).toContain('Mar 5')
    expect(container.textContent).not.toContain(`Mar 5, ${year}`)
})
