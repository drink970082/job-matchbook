import { render, screen } from '@testing-library/react'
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
    application_id: null,
}

const props = {
    isOpen: true,
    onClose: jest.fn(),
    job: workerShapedJob,
    onMarkApplied: jest.fn(),
}

describe('JobDetailModal', () => {
    it('shows a cut with its reason up-front and offers no discard/reopen action', () => {
        render(<JobDetailModal {...props} job={{ ...workerShapedJob, state: 'cut',
            reason: { by: 'requirements', codes: ['experience'], text: null } }} />)
        expect(screen.getByText('cut')).toBeInTheDocument()
        expect(screen.getByText('Cut by the requirements stage: experience')).toBeInTheDocument()
        expect(screen.queryByText(/advisory/i)).not.toBeInTheDocument()
        expect(screen.queryByRole('button', { name: /reopen|discard|remove/i })).not.toBeInTheDocument()
    })

    it('distinguishes missing and empty descriptions', () => {
        const { rerender } = render(<JobDetailModal {...props} job={{ ...workerShapedJob, description: null }} />)
        expect(screen.getByText('Description unavailable.')).toBeInTheDocument()
        rerender(<JobDetailModal {...props} job={{ ...workerShapedJob, description: '' }} />)
        expect(screen.getByText('Description is empty.')).toBeInTheDocument()
    })

    it('shows confirmed source state and a failed retry', () => {
        render(<JobDetailModal {...props} job={{
            ...workerShapedJob,
            source_lifecycle: {
                state: 'available',
                last_seen_at: '2026-10-24T10:00:00Z',
                last_check_attempted_at: '2026-10-25T10:00:00Z',
                last_checked_at: '2026-10-22T09:00:00Z',
                last_check_outcome: 'inconclusive',
                last_check_error_category: 'timeout',
            },
        }} />)
        expect(screen.getByText('Available at source')).toBeInTheDocument()
        expect(screen.getByText(/Latest detail attempt inconclusive \(timeout\).*Attempted 2026-10-25.*Last conclusive detail check 2026-10-22.*Last seen 2026-10-24/)).toBeInTheDocument()
    })
})

describe('JobDetailModal triage and actions', () => {
    it('shows the state, its profile version and a rescue as its reason', () => {
        render(<JobDetailModal {...props} job={{ ...workerShapedJob, state: 'kept', verdict: 'cut', profile_version: 4,
            reason: { by: 'human', codes: [], text: 'liked it' } } as any} />)
        expect(screen.getByText('State')).toBeInTheDocument()
        expect(screen.getByText('kept')).toBeInTheDocument()
        expect(screen.getByText('judged under profile v4')).toBeInTheDocument()
        expect(screen.getByText('Kept by you: liked it')).toBeInTheDocument()
    })

    it('calls onMarkApplied with the job id when Mark Applied is clicked', async () => {
        const user = userEvent.setup()
        const onMarkApplied = jest.fn()
        render(<JobDetailModal {...props} onMarkApplied={onMarkApplied} />)

        await user.click(screen.getByRole('button', { name: /mark applied/i }))
        expect(onMarkApplied).toHaveBeenCalledWith(1)
    })

    it('does not offer another mark-applied or remove action for an applied posting', () => {
        const applied = { ...props, job: { ...workerShapedJob, application_id: 5 } }
        render(<JobDetailModal {...applied} />)
        expect(screen.getByText('Applied')).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: /mark applied/i })).not.toBeInTheDocument()
        expect(screen.queryByRole('button', { name: /^remove$/i })).not.toBeInTheDocument()
    })
})
