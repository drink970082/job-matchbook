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

    // #441: a posting cut from its board's list has no text until it is rescued and fetched.
    it('says when no description is stored, and what would fetch it', () => {
        const none = 'No description is stored for this posting.'
        // No promise: the board may be off the watchlist, or its recipe may read no job page.
        const can = 'can ask for the text, if a board on your watchlist still lists the posting and has a page for it.'
        const rescued = { decision: 'kept', reason: null, actor: 'web', created_at: '2026-06-02T00:00:00.000Z' } as any
        const shown = (over: any) => {
            const { unmount } = render(<JobDetailModal {...props} job={{ ...job, state: 'kept', description: '', ...over }} />)
            const text = screen.getByText(/No description is stored/).textContent
            unmount()
            return text
        }
        for (const description of [null, '', ' \n']) expect(shown({ description })).toBe(none)
        expect(shown({ state: 'cut' })).toBe(`${none} If you rescue it, a later pass ${can}`)
        expect(shown({ override: rescued })).toBe(`${none} A later pass ${can}`)
        expect(shown({ override: rescued, source_lifecycle: { ...job.source_lifecycle, last_check_outcome: 'inconclusive',
            last_check_error_category: 'incomplete_content' } })).toBe(`${none} Its source was asked and gave none.`)
        render(<JobDetailModal {...props} job={{ ...job, description: 'The text.' }} />)
        expect(screen.getByText('The text.')).toBeInTheDocument()
        expect(screen.queryByText(/No description is stored/)).toBeNull()
    })

    it('says a posting was added by an AI client, and that nothing closes one no source lists (#570)', () => {
        const added = { ...job.source_lifecycle, added_by_client_at: '2026-12-22T10:00:00Z', source_read: false }
        const { unmount } = render(<JobDetailModal {...props} job={{ ...job, source_lifecycle: added }} />)
        expect(screen.getByText(/Added by an AI client 2026-12-22\. No source lists it, so it is never closed/)).toBeInTheDocument()
        unmount()
        render(<JobDetailModal {...props} job={{ ...job, source_lifecycle: { ...added, source_read: true } }} />)
        expect(screen.getByText('Added by an AI client 2026-12-22')).toBeInTheDocument()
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
                last_check_error_category: 'timeout', added_by_client_at: null, source_read: true,
            },
        }} />)
        expect(screen.getByText('Available at source')).toBeInTheDocument()
        expect(screen.getByText(/Latest detail attempt inconclusive \(timeout\).*Attempted 2026-10-25.*Last conclusive check 2026-10-22.*Last seen 2026-10-24/)).toBeInTheDocument()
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
                last_check_error_category: 'bot_wall', added_by_client_at: null, source_read: true,
            },
        }} />)
        expect(screen.getByText(/^Not re-checked: blocked by a bot wall · Last conclusive check 2026-10-22/)).toBeInTheDocument()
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
