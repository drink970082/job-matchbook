import { render, screen, within } from '@testing-library/react'
import { JobDetailModal } from '../JobDetailModal'
import { makeInventoryPosting } from '@/test-utils/factories'
import userEvent from '@testing-library/user-event'

const job = makeInventoryPosting({ job_title: 'Backend Engineer' })

const props = {
    onClose: jest.fn(),
    job,
    onMarkApplied: jest.fn(),
    onNotInterested: jest.fn(),
    onRescue: jest.fn(),
}

describe('JobDetailModal', () => {
    it('shows a cut with its reason up-front', () => {
        render(<JobDetailModal {...props} job={{ ...job, state: 'cut',
            reason: { by: 'requirements', codes: ['experience'], text: null } }} />)
        expect(screen.getByText('cut')).toBeInTheDocument()
        expect(screen.getByText('Cut by the requirements stage: experience')).toBeInTheDocument()
    })

    it('distinguishes missing and empty descriptions', () => {
        const { rerender } = render(<JobDetailModal {...props} job={{ ...job, description: null as any }} />)
        expect(screen.getByText('Description unavailable.')).toBeInTheDocument()
        rerender(<JobDetailModal {...props} job={{ ...job, description: '' }} />)
        expect(screen.getByText('Description is empty.')).toBeInTheDocument()
    })

    it('shows confirmed source state and a failed retry', () => {
        render(<JobDetailModal {...props} job={{
            ...job,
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

    it('does not call the check that found a posting blocked, when a later pass was', () => {
        render(<JobDetailModal {...props} job={{
            ...job,
            source_lifecycle: {
                state: 'available',
                last_seen_at: null,
                last_check_attempted_at: '2026-10-22T09:00:00Z',
                last_checked_at: '2026-10-22T09:00:00Z',
                last_check_outcome: 'inconclusive',
                last_check_error_category: 'bot_wall',
            },
        }} />)
        expect(screen.getByText(/^Not re-checked: blocked by a bot wall · Last conclusive detail check 2026-10-22/)).toBeInTheDocument()
        expect(screen.queryByText(/Attempted/)).not.toBeInTheDocument()
    })
})

describe('JobDetailModal triage and actions', () => {
    it('shows the state, its profile version and a rescue as its reason', () => {
        render(<JobDetailModal {...props} job={{ ...job, state: 'kept', verdict: 'cut', profile_version: 4,
            reason: { by: 'human', codes: [], text: 'liked it' } }} />)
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

    it('offers the decision its state allows: cut what is open, rescue a cut, neither on a closed posting', async () => {
        const user = userEvent.setup()
        for (const [state, offered] of [['kept', 'Not interested'], ['in_progress', 'Not interested'], ['cut', 'Rescue'], ['closed', null]] as const) {
            const handlers = { onNotInterested: jest.fn(), onRescue: jest.fn() }
            const { unmount } = render(<JobDetailModal {...props} {...handlers} job={{ ...job, state }} />)
            const names = screen.getAllByRole('button').map((b) => b.textContent?.trim()).filter((n) => n !== 'Close')
            expect([state, names]).toEqual([state, offered ? [offered, 'Mark Applied'] : ['Mark Applied']])
            if (offered) await user.click(screen.getByRole('button', { name: offered }))
            expect(handlers.onNotInterested.mock.calls).toEqual(offered === 'Not interested' ? [[1]] : [])
            expect(handlers.onRescue.mock.calls).toEqual(offered === 'Rescue' ? [[1]] : [])
            unmount()
        }
    })

    it('links to the posting only at an http(s) address', () => {
        const { rerender } = render(<JobDetailModal {...props} />)
        expect(screen.getByRole('link', { name: 'Open Posting' })).toHaveAttribute('href', 'https://example.com/jobs/1')
        for (const job_url of ['javascript:alert(1)', 'mailto:a@b.test', '']) {
            rerender(<JobDetailModal {...props} job={{ ...job, job_url }} />)
            expect(screen.queryByRole('link')).not.toBeInTheDocument()
        }
    })

    it('is named by its posting and opens on the one scrolling area, which holds the description', () => {
        render(<JobDetailModal {...props} />)
        const dialog = screen.getByRole('dialog', { name: 'Acme — Backend Engineer' })
        expect(dialog).toHaveAccessibleDescription('Remote')
        const details = screen.getByRole('region', { name: 'Posting details' })
        expect(details).toHaveFocus()
        expect(within(details).getByText('Build scalable services.')).toBeInTheDocument()
        expect(dialog.querySelectorAll('[class*="overflow-y-auto"]')).toHaveLength(1)
    })
})
