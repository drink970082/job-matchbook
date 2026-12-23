import { render, screen, fireEvent, within } from '@testing-library/react'
import { useState } from 'react'
import { makeInventoryPosting } from '@/test-utils/factories'
import { DiscoveredJobsTable, ageLine, localDateDaysAgo, postedAgo, reasonLine, type JobTableFilters } from '@/components/DiscoveredJobsTable'
import type { PostingReason } from '@/lib/posting-reason'

const mockJobs = [
  makeInventoryPosting({
    job_title: 'Backend Engineer', job_url: 'https://acme.example/jobs/1', posted_at: '2026-06-01', profile_version: 2,
    reason: { by: 'triage', codes: [], text: null },
  }),
  makeInventoryPosting({ id: 2, company_name: 'Globex', job_title: 'ML Engineer', location: 'NYC', job_url: 'javascript:alert(1)' }),
]

const BASE: JobTableFilters = { search: '', searchScope: 'metadata' }

function renderTable(overrides: Partial<React.ComponentProps<typeof DiscoveredJobsTable>> = {}) {
  const initialFilters = overrides.filters ?? BASE
  const props = {
    data: mockJobs, total: 2, page: 0, size: 25, filters: initialFilters, loading: false, loadError: false,
    onPageChange: jest.fn(), onFilterChange: jest.fn(), onMarkApplied: jest.fn(), onViewJD: jest.fn(),
    onNotInterested: jest.fn(), onRescue: jest.fn(), ...overrides,
  }
  function ControlledTable() {
    const [filters, setFilters] = useState(initialFilters)
    return <DiscoveredJobsTable {...props} filters={filters}
      onFilterChange={(next) => { props.onFilterChange(next); setFilters(next) }} />
  }
  render(<ControlledTable />)
  return props
}

// Local calendar days (a runtime TZ change is not honored under jest, so the clock is
// built in local time; the late-evening hour is where UTC days would disagree west of UTC).
test('postedAgo renders a relative age in local days, matching the filter cutoff', () => {
  const now = new Date(2026, 5, 4, 23, 30).getTime()
  expect(postedAgo('2026-06-01', now)).toBe('3d ago')
  expect(postedAgo('2026-06-04', now)).toBe('today')
  expect(localDateDaysAgo(1, now)).toBe('2026-06-03')
  expect(postedAgo(localDateDaysAgo(7, now), now)).toBe('7d ago')
  expect(postedAgo(null, now)).toBe('')
})

// #472: the day it was first seen is the one the list is ordered and filtered on.
test('a posting with no posted date says when it was first seen', () => {
  const now = new Date(2026, 5, 4, 12).getTime()
  expect(ageLine({ posted_at: '2026-06-01', created_at: '2026-06-04T00:00:00.000Z' }, now)).toBe('3d ago')
  expect(ageLine({ posted_at: null, created_at: '2026-06-01T23:30:00.000Z' }, now)).toBe('first seen 3d ago')
  expect(ageLine({ posted_at: null, created_at: '2026-06-04T01:00:00.000Z' }, now)).toBe('first seen today')
  renderTable()
  expect(screen.getByTitle('2026-06-01')).toHaveTextContent(/^\d+d ago$/)
  expect(screen.getByTitle('No posted date; first seen 2026-01-01')).toHaveTextContent(/^first seen \d+d ago$/)
})

// #481. The clock is the table's own: each time is counted back from now.
test('a kept posting neither seen nor conclusively checked in 7 days says when it was last seen', () => {
  const ago = (days: number) => new Date(Date.now() - days * 86_400_000 - 60_000).toISOString()
  const lines = (over: any, lifecycle: any = {}) => {
    const { unmount } = render(<DiscoveredJobsTable data={[{ ...mockJobs[0], ...over, source_lifecycle: { state: 'available',
      last_seen_at: null, last_check_attempted_at: null, last_checked_at: null, last_check_outcome: 'not_checked',
      last_check_error_category: null, ...lifecycle } }]} total={1} page={0} size={25} filters={BASE} loading={false} loadError={false}
      onPageChange={jest.fn()} onFilterChange={jest.fn()} onMarkApplied={jest.fn()} onViewJD={jest.fn()}
      onNotInterested={jest.fn()} onRescue={jest.fn()} />)
    const shown = screen.queryByText(/Last seen/)?.textContent ?? null
    unmount()
    return shown
  }
  expect(lines({}, { last_seen_at: ago(6) })).toBeNull()
  expect(lines({}, { last_seen_at: ago(8) })).toBe('Last seen 8d ago')
  // A conclusive check counts only while it is recent; an attempt that proved nothing never does.
  expect(lines({}, { last_seen_at: ago(12), last_checked_at: ago(2), last_check_outcome: 'found' })).toBeNull()
  expect(lines({}, { last_seen_at: ago(12), last_checked_at: ago(9), last_check_outcome: 'found' })).toBe('Last seen 9d ago')
  expect(lines({}, { last_seen_at: ago(12), last_check_attempted_at: ago(1), last_check_outcome: 'inconclusive' })).toBe('Last seen 12d ago')
  // No sighting recorded: the last one known is when it was stored. An unreadable time says nothing.
  expect(lines({ created_at: ago(30) })).toBe('Last seen 30d ago')
  expect(lines({ created_at: ago(1) })).toBeNull()
  expect(lines({ created_at: null })).toBeNull()
  expect(lines({}, { last_seen_at: 'x' })).toBeNull()
  // The other states make no claim that it is open.
  for (const state of ['in_progress', 'cut', 'closed']) expect(lines({ state }, { last_seen_at: ago(12) })).toBeNull()
})

test('a row is a job-board row: title link, company, location, Apply via safeHref', () => {
  renderTable()
  expect(screen.getByRole('link', { name: 'Backend Engineer' })).toHaveAttribute('href', 'https://acme.example/jobs/1')
  expect(screen.getByText('Acme')).toBeInTheDocument()
  expect(screen.getByText('NYC')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Apply: Backend Engineer' })).toHaveAttribute('target', '_blank')
  expect(screen.queryByRole('link', { name: 'Apply: ML Engineer' })).not.toBeInTheDocument()   // unsafe scheme: no link
  expect(screen.queryByRole('link', { name: 'ML Engineer' })).not.toBeInTheDocument()
  expect(screen.queryByText('greenhouse')).not.toBeInTheDocument()
  expect(screen.queryByRole('tab')).not.toBeInTheDocument()
})

test('row actions call back with the posting id', () => {
  const props = renderTable()
  fireEvent.click(screen.getByRole('button', { name: 'Not interested: Backend Engineer' }))
  expect(props.onNotInterested).toHaveBeenCalledWith(1)
  fireEvent.click(screen.getByRole('button', { name: 'Mark applied: ML Engineer' }))
  expect(props.onMarkApplied).toHaveBeenCalledWith(2)
  fireEvent.click(screen.getByRole('button', { name: 'View JD: Backend Engineer' }))
  expect(props.onViewJD).toHaveBeenCalledWith(1)
})

test('a cut row shows who cut it and why, and offers Rescue instead of Not interested', () => {
  const cut = (id: number, job_title: string, reason: PostingReason) => makeInventoryPosting({ id, job_title, state: 'cut', reason })
  const props = renderTable({ filters: { ...BASE, state: 'cut' }, data: [
    cut(1, 'Req', { by: 'requirements', codes: ['degree'], text: null }),
    cut(2, 'Tri', { by: 'triage', codes: ['preference_weak'], text: null }),
    cut(3, 'Hum', { by: 'human', codes: [], text: 'Not interested' }),
  ] })
  expect(screen.getByText('Cut by your requirements: degree')).toBeInTheDocument()
  expect(screen.getByText('Cut by triage: preference_weak')).toBeInTheDocument()
  expect(screen.getByText('Cut by you: Not interested')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /^Not interested/ })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Rescue: Tri' }))
  expect(props.onRescue).toHaveBeenCalledWith(2)
})

test('reasonLine: a kept posting shows a rescue or a reason code, never an empty triage keep', () => {
  expect(reasonLine('kept', { by: 'triage', codes: [], text: null })).toBeNull()
  expect(reasonLine('kept', { by: 'triage', codes: ['triage_given_up'], text: null })).toBe('Kept by triage: triage_given_up')
  expect(reasonLine('kept', { by: 'human', codes: [], text: null })).toBe('Kept by you')
  expect(reasonLine('in_progress', null)).toBeNull()
})

test('a closed row offers neither Rescue nor Not interested', () => {
  renderTable({ data: [makeInventoryPosting({ id: 4, state: 'closed' })] })
  expect(screen.queryByRole('button', { name: /Rescue|Not interested/ })).not.toBeInTheDocument()
})

test('the state filter lists the four states, kept (the remaining set) by default', () => {
  const props = renderTable()
  const group = screen.getByRole('radiogroup', { name: 'State' })
  expect(within(group).getAllByRole('radio').map((r) => r.closest('label')!.textContent)).toEqual(['Kept', 'In progress', 'Cut', 'Closed'])
  expect(within(group).getByRole('radio', { name: 'Kept' })).toBeChecked()
  fireEvent.click(within(group).getByRole('radio', { name: 'Cut' }))
  expect(props.onFilterChange).toHaveBeenLastCalledWith({ ...BASE, state: 'cut' })
})

test('filters: search, Search in JD, posted within', () => {
  const props = renderTable()
  fireEvent.change(screen.getByPlaceholderText(/Search companies/), { target: { value: 'acme' } })
  expect(props.onFilterChange).toHaveBeenLastCalledWith({ ...BASE, search: 'acme' })
  fireEvent.click(screen.getByLabelText('Search in JD'))
  expect(props.onFilterChange).toHaveBeenLastCalledWith({ ...BASE, search: 'acme', searchScope: 'all_text' })
  fireEvent.change(screen.getByLabelText('Posted within'), { target: { value: '7' } })
  expect(props.onFilterChange).toHaveBeenLastCalledWith({ search: 'acme', searchScope: 'all_text', postedSince: localDateDaysAgo(7) })
  expect(screen.getByLabelText('Posted within')).toHaveValue('7')
})

test('empty states distinguish filtered from no postings', () => {
  renderTable({ data: [], total: 0 })
  expect(screen.getByText('No postings for you yet.')).toBeInTheDocument()
})

test('an empty state other than kept names the state', () => {
  renderTable({ data: [], total: 0, filters: { ...BASE, state: 'closed' } })
  expect(screen.getByText('No closed postings.')).toBeInTheDocument()
})

test('each row shows the profile version its verdict was judged under', () => {
  renderTable()
  expect(screen.getByText('Judged under profile v2')).toBeInTheDocument()
  expect(screen.getAllByText(/Judged under profile/)).toHaveLength(1)
})

// #570: a posting an AI client added says so on its row; a collected one does not.
test('a posting an AI client added says so', () => {
  const added = { ...mockJobs[0], source_lifecycle: { ...mockJobs[0].source_lifecycle, added_by_client_at: '2026-12-22T10:00:00Z' } }
  renderTable({ data: [added, mockJobs[1]] })
  expect(screen.getAllByText('Added by an AI client')).toHaveLength(1)
})
