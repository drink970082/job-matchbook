import { render, screen, fireEvent } from '@testing-library/react'
import { JobDetailModal } from '../JobDetailModal'
import userEvent from '@testing-library/user-event'

// A posting row as the web's job actions shape it.
const workerShapedJob: any = {
    id: 1,
    source: 'greenhouse',
    company_name: 'Acme',
    job_title: 'Backend Engineer',
    location: 'Remote',
    job_url: 'https://example.com/jobs/1',
    description: 'Build scalable services.',
    pipeline_status: 'scored',
}

const props = {
    isOpen: true,
    onClose: jest.fn(),
    job: workerShapedJob,
    onMarkApplied: jest.fn(),
}

describe('JobDetailModal', () => {
    it('shows the disqualification reason up-front and offers no discard/reopen action', () => {
        const disqualified = {
            ...props,
            job: {
                ...workerShapedJob,
                requirements_summary: {
                    outcome: 'disqualified',
                    is_advisory: true,
                    reason: 'requires 8+ years (candidate is entry-level)',
                    origin: 'job_screenings',
                },
            },
        }
        render(<JobDetailModal {...disqualified} />)
        // Decision is reachable without expanding anything.
        expect(screen.getByText(/Advisory · Disqualified/)).toBeInTheDocument()
        expect(screen.getByText(/requires 8\+ years/)).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: /reopen|discard|remove/i })).not.toBeInTheDocument()
    })

    it('shows standalone outcome provenance', () => {
        const checked = {
            ...props,
            job: {
                ...workerShapedJob,
                requirements_summary: {
                    outcome: 'provider_error',
                    is_advisory: true,
                    reason: 'Requirements provider failed.',
                    assessment_time: null,
                    backend: 'codex',
                    model: null,
                    effort: 'medium',
                    evaluator_version: 'v1',
                    origin: 'job_screenings',
                },
            },
        }
        render(<JobDetailModal {...checked} />)
        expect(screen.getByText('Advisory · Provider error')).toBeInTheDocument()
        expect(screen.getByText(/codex · medium/)).toBeInTheDocument()
        expect(screen.queryByText(/assessed/)).not.toBeInTheDocument()
    })

    it('shows triage status independently and explains candidate means retained, not qualified', () => {
        const candidate = {
            ...props,
            job: {
                ...workerShapedJob,
                requirements_summary: {
                    outcome: 'not_run',
                    is_advisory: true,
                    reason: null,
                    assessment_time: null,
                    backend: null,
                    model: null,
                    effort: null,
                    evaluator_version: null,
                    origin: 'none',
                },
                triage_summary: {
                    status: 'candidate',
                    reason: 'The requirements stage found no disqualifier; retained for fit research, not qualified.',
                    provenance: 'job_screenings',
                },
            },
        }
        render(<JobDetailModal {...candidate} />)
        expect(screen.getByText('Job triage')).toBeInTheDocument()
        expect(screen.getByText('Candidate · retained for fit research')).toBeInTheDocument()
        expect(screen.getByText(/Candidate status means retained for fit research, not qualified/i)).toBeInTheDocument()
        expect(screen.getByText(/Advisory · No standalone record/)).toBeInTheDocument()
    })

    it('shows a stale requirements result as stale', () => {
        render(<JobDetailModal {...props} job={{
            ...workerShapedJob,
            source_lifecycle: {
                state: 'available', last_seen_at: null, last_check_attempted_at: null,
                last_checked_at: null, last_check_outcome: 'not_checked',
                last_check_error_category: null, content_revision: 2, requirements_freshness: 'stale',
            },
        }} />)
        expect(screen.getByText(/Requirements result: Stale: assessment uses older source content/)).toBeInTheDocument()
    })

    it('distinguishes missing and empty descriptions', () => {
        const { rerender } = render(<JobDetailModal {...props} job={{ ...workerShapedJob, description: null }} />)
        expect(screen.getByText('Description unavailable.')).toBeInTheDocument()
        rerender(<JobDetailModal {...props} job={{ ...workerShapedJob, description: '' }} />)
        expect(screen.getByText('Description is empty.')).toBeInTheDocument()
    })

    it('shows confirmed source state, failed retry, and requirements freshness', () => {
        render(<JobDetailModal {...props} job={{
            ...workerShapedJob,
            source_lifecycle: {
                state: 'available',
                last_seen_at: '2026-10-24T10:00:00Z',
                last_check_attempted_at: '2026-10-25T10:00:00Z',
                last_checked_at: '2026-10-22T09:00:00Z',
                last_check_outcome: 'inconclusive',
                last_check_error_category: 'timeout',
                content_revision: 2,
                requirements_freshness: 'provider_error',
            },
        }} />)
        expect(screen.getByText('Available at source')).toBeInTheDocument()
        expect(screen.getByText(/Latest detail attempt inconclusive \(timeout\).*Attempted 2026-10-25.*Last conclusive detail check 2026-10-22.*Last seen 2026-10-24/)).toBeInTheDocument()
        expect(screen.getByText(/Requirements result: Provider error/)).toBeInTheDocument()
    })
})

describe('JobDetailModal triage and actions', () => {
    it('shows the effective status, its profile version, reasons and the override', () => {
        render(<JobDetailModal {...props} job={{ ...workerShapedJob, status: 'keep', verdict: 'discarded', profile_version: 4,
            triage: { reasons: ['preference_weak'], override: { decision: 'keep', reason: 'liked it', actor: 'mcp', set_at: 'x' } } } as any} />)
        expect(screen.getByText('Status')).toBeInTheDocument()
        expect(screen.getByText('keep')).toBeInTheDocument()
        expect(screen.getByText('judged under profile v4')).toBeInTheDocument()
        expect(screen.getByText('preference_weak')).toBeInTheDocument()
        expect(screen.getByText(/Override keep \(stored verdict: discarded\) - liked it/)).toBeInTheDocument()
    })

    it('calls onMarkApplied with the job id when Mark Applied is clicked', async () => {
        const user = userEvent.setup()
        const onMarkApplied = jest.fn()
        render(<JobDetailModal {...props} onMarkApplied={onMarkApplied} />)

        await user.click(screen.getByRole('button', { name: /mark applied/i }))
        expect(onMarkApplied).toHaveBeenCalledWith(1)
    })

    it('does not offer another mark-applied or remove action for an applied posting', () => {
        const applied = { ...props, job: { ...workerShapedJob, pipeline_status: 'applied' } }
        render(<JobDetailModal {...applied} />)
        expect(screen.getByText('Applied')).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: /mark applied/i })).not.toBeInTheDocument()
        expect(screen.queryByRole('button', { name: /^remove$/i })).not.toBeInTheDocument()
    })
})
