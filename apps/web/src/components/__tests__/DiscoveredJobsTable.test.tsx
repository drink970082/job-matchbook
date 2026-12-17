import { render, screen, fireEvent } from '@testing-library/react'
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
  expect(screen.getByText('Cut by the requirements stage: degree')).toBeInTheDocument()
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
  const select = screen.getByLabelText('State')
  expect(select).toHaveValue('kept')
  expect([...(select as HTMLSelectElement).options].map((o) => o.textContent)).toEqual(['Kept', 'In progress', 'Cut', 'Closed'])
  fireEvent.change(select, { target: { value: 'cut' } })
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
