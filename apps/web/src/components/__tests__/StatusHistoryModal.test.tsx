
import { act, render, screen, waitFor } from '@testing-library/react'
import { StatusHistoryModal, type EditResult } from '../StatusHistoryModal'
import { STATUSES } from '@/lib/constants'
import userEvent from '@testing-library/user-event'

const historyRow = (id: number, status: string, timestamp: string, actor = 'web') => ({ id, application_id: 1, status, timestamp, actor })

describe('StatusHistoryModal', () => {
    const mockHistory = [
        historyRow(11, 'Applied', '2023-01-01'),
        historyRow(22, 'Interviewing', '2023-01-15'),
    ]

    const mockApplication = {
        id: 1,
        company_name: 'Google',
        job_title: 'SWE',
        category: 'SWE',
        application_url: null, date_applied: '2023-01-01', status: 'Interviewing', notes: null, last_updated: null, actor: 'web', job_posting: null,
    }

    const makeProps = () => ({
        isOpen: true,
        onClose: jest.fn(),
        categories: ['SWE', 'MLE', 'Others'],
        application: mockApplication,
        history: mockHistory,
        onAddStatus: jest.fn(),
        onDeleteHistory: jest.fn(),
        onEditApplication: jest.fn().mockResolvedValue('saved'),
    })

    // The history list renders an icon-only Trash button per row (no accessible
    // text), so identify those rows by their empty accessible name.
    const getDeleteButtons = () =>
        screen.getAllByRole('button').filter((b) => b.textContent?.trim() === '')

    it('marks rows and applications written through MCP', () => {
        const props = makeProps()
        render(<StatusHistoryModal {...props}
            application={{ ...mockApplication, actor: 'mcp' }}
            history={[historyRow(33, 'Offer', '2023-02-01', 'mcp'), ...mockHistory]} />)
        expect(screen.getByText('logged via MCP')).toBeInTheDocument()
        expect(screen.getAllByText(/· via MCP/)).toHaveLength(1)
    })

    it('shows no MCP mark on web-written rows', () => {
        render(<StatusHistoryModal {...makeProps()} />)
        expect(screen.queryByText(/via MCP/)).toBeNull()
    })

    it('should render history items', () => {
        render(<StatusHistoryModal {...makeProps()} />)
        expect(screen.getAllByText('Applied').length).toBeGreaterThan(0)
        // 'Interviewing' also appears as a <select> option, so use
        // getAllByText (same pattern as 'Applied' above) rather than getByText.
        expect(screen.getAllByText('Interviewing').length).toBeGreaterThan(0)
    })

    it('should call onClose when close button is clicked', async () => {
        const user = userEvent.setup()
        const props = makeProps()
        render(<StatusHistoryModal {...props} />)
        const closeButton = screen.getByRole('button', { name: /close/i })
        await user.click(closeButton)
        expect(props.onClose).toHaveBeenCalled()
    })

    it('adds a new status without a notes field', async () => {
        const user = userEvent.setup()
        const props = makeProps()
        render(<StatusHistoryModal {...props} />)

        // The Update-Status form no longer has a notes input (it was silently dropped).
        expect(screen.queryByLabelText(/notes/i)).not.toBeInTheDocument()

        await user.selectOptions(screen.getByLabelText(/status/i), 'Offer')
        await user.click(screen.getByRole('button', { name: /update status/i }))

        expect(props.onAddStatus).toHaveBeenCalledWith(
            expect.objectContaining({ status: 'Offer' }))
        expect(props.onAddStatus.mock.calls[0][0]).not.toHaveProperty('notes')
    })

    it('calls onDeleteHistory with the clicked row id', async () => {
        const user = userEvent.setup()
        const props = makeProps()
        render(<StatusHistoryModal {...props} />)

        const deleteButtons = getDeleteButtons()
        // Two history rows -> two delete buttons (and only those are icon-only).
        expect(deleteButtons).toHaveLength(2)

        // Second row is the 'First round' / id 22 entry.
        await user.click(deleteButtons[1])
        expect(props.onDeleteHistory).toHaveBeenCalledWith(22)
    })

    it('enters edit mode, saves changes, and returns to view mode', async () => {
        const user = userEvent.setup()
        const props = makeProps()
        render(<StatusHistoryModal {...props} />)

        // Enter edit mode.
        await user.click(screen.getByRole('button', { name: /^edit$/i }))

        // Edit fields are pre-populated from the application defaults.
        const companyInput = screen.getByPlaceholderText('Company Name')
        const titleInput = screen.getByPlaceholderText('Job Title')
        expect(companyInput).toHaveValue('Google')
        expect(titleInput).toHaveValue('SWE')

        // Category is a constrained dropdown, not free text (no data-loss on save).
        expect(screen.queryByPlaceholderText('Category')).not.toBeInTheDocument()
        const categorySelect = screen.getByRole('combobox', { name: /category/i })
        expect(categorySelect).toHaveValue('SWE')

        await user.clear(companyInput)
        await user.type(companyInput, 'Anthropic')
        await user.clear(titleInput)
        await user.type(titleInput, 'Research Engineer')
        await user.selectOptions(categorySelect, 'MLE')

        await user.click(screen.getByRole('button', { name: /^save$/i }))

        expect(props.onEditApplication).toHaveBeenCalledWith(
            mockApplication.id,
            { company_name: 'Anthropic', job_title: 'Research Engineer', category: 'MLE' },   // the changed fields only
        )

        // After save the form collapses back to view mode (Edit button reappears).
        await waitFor(() => {
            expect(screen.getByRole('button', { name: /^edit$/i })).toBeInTheDocument()
        })
        expect(screen.queryByPlaceholderText('Company Name')).not.toBeInTheDocument()
    })

    it('cancels edit without calling onEditApplication and resets the form', async () => {
        const user = userEvent.setup()
        const props = makeProps()
        render(<StatusHistoryModal {...props} />)

        await user.click(screen.getByRole('button', { name: /^edit$/i }))

        const companyInput = screen.getByPlaceholderText('Company Name')
        await user.clear(companyInput)
        await user.type(companyInput, 'Throwaway')

        await user.click(screen.getByRole('button', { name: /^cancel$/i }))

        expect(props.onEditApplication).not.toHaveBeenCalled()

        // Back in view mode; re-opening edit shows the original (reset) value.
        await user.click(screen.getByRole('button', { name: /^edit$/i }))
        expect(screen.getByPlaceholderText('Company Name')).toHaveValue('Google')
    })

    it('stays in edit mode with what was typed when the save was refused or got no answer', async () => {
        const user = userEvent.setup()
        const props = { ...makeProps(), onEditApplication: jest.fn().mockResolvedValueOnce('not saved')
            .mockResolvedValueOnce('unknown').mockResolvedValue('saved') }
        render(<StatusHistoryModal {...props} />)
        await user.click(screen.getByRole('button', { name: /^edit$/i }))
        await user.type(screen.getByPlaceholderText('Company Name'), ' LLC')
        await user.type(screen.getByPlaceholderText('Notes...'), 'typed')
        for (const calls of [1, 2]) {
            await user.click(screen.getByRole('button', { name: /^save$/i }))
            expect(props.onEditApplication).toHaveBeenCalledTimes(calls)
            expect(screen.getByPlaceholderText('Company Name')).toHaveValue('Google LLC')
            expect(screen.getByPlaceholderText('Notes...')).toHaveValue('typed')
        }
        await user.click(screen.getByRole('button', { name: /^save$/i }))   // not stuck: the next try saves
        expect(await screen.findByRole('button', { name: /^edit$/i })).toBeInTheDocument()
    })

    it('is locked while a save is in flight, so no typing is lost when it succeeds', async () => {
        const user = userEvent.setup()
        let done!: (saved: EditResult) => void
        const props = { ...makeProps(), onEditApplication: jest.fn(() => new Promise<EditResult>((resolve) => { done = resolve })) }
        render(<StatusHistoryModal {...props} />)
        await user.click(screen.getByRole('button', { name: /^edit$/i }))
        await user.type(screen.getByPlaceholderText('Company Name'), '!')
        await user.click(screen.getByRole('button', { name: /^save$/i }))
        expect(screen.getByRole('button', { name: /^save$/i })).toBeDisabled()
        expect(screen.getByPlaceholderText('Notes...')).toBeDisabled()
        await act(async () => { done('saved') })
        expect(screen.getByRole('button', { name: /^edit$/i })).toBeInTheDocument()
    })

    it('Escape during a save does not close it, so a refused save keeps what was typed', async () => {
        const user = userEvent.setup()
        let done!: (saved: EditResult) => void
        const props = { ...makeProps(), onEditApplication: jest.fn(() => new Promise<EditResult>((resolve) => { done = resolve })) }
        render(<StatusHistoryModal {...props} />)
        await user.click(screen.getByRole('button', { name: /^edit$/i }))
        await user.type(screen.getByPlaceholderText('Notes...'), 'typed')
        await user.click(screen.getByRole('button', { name: /^save$/i }))
        await user.keyboard('{Escape}')
        await user.click(screen.getByRole('button', { name: /close/i }))
        expect(props.onClose).not.toHaveBeenCalled()
        await act(async () => { done('not saved') })
        expect(screen.getByPlaceholderText('Notes...')).toHaveValue('typed')
        await user.keyboard('{Escape}')
        expect(props.onClose).toHaveBeenCalledTimes(1)
    })

    it('shows the day the user chose, and the local day of a change stamped when it was made', () => {
        // The tests run in New York, where both days of a UTC stamp are the day before.
        render(<StatusHistoryModal {...makeProps()} history={[
            historyRow(1, 'Applied', '2026-11-10T00:00:00.000Z'),
            historyRow(2, 'Screening', '2026-11-12T12:00:00.000Z'),
            historyRow(3, 'Offer', '2026-11-21T02:30:00.000Z')]} />)
        for (const day of ['11/10/2026', '11/12/2026', '11/20/2026']) expect(screen.getByText(day)).toBeInTheDocument()
    })

    it('sends a notes edit with the text it started from, also after the application changed under it', async () => {
        const user = userEvent.setup()
        const props = { ...makeProps(), onEditApplication: jest.fn().mockResolvedValueOnce('not saved').mockResolvedValue('saved') }
        const { rerender } = render(<StatusHistoryModal {...props} application={{ ...mockApplication, notes: 'old' }} />)
        await user.click(screen.getByRole('button', { name: /^edit$/i }))
        await user.type(screen.getByPlaceholderText('Notes...'), '!')
        await user.click(screen.getByRole('button', { name: /^save$/i }))
        // Refused, and the view loads the newer row: saving again must not pass for an edit of it.
        rerender(<StatusHistoryModal {...props} application={{ ...mockApplication, notes: 'newer' }} />)
        expect(screen.getByPlaceholderText('Notes...')).toHaveValue('old!')
        await user.click(screen.getByRole('button', { name: /^save$/i }))
        expect(props.onEditApplication.mock.calls).toEqual([[1, { notes: 'old!', notes_from: 'old' }], [1, { notes: 'old!', notes_from: 'old' }]])
        // The next edit starts from the newer text.
        await user.click(screen.getByRole('button', { name: /^edit$/i }))
        expect(screen.getByPlaceholderText('Notes...')).toHaveValue('newer')
    })

    it('after a save with no answer, Cancel and Edit on a row read since start from that row alone', async () => {
        const user = userEvent.setup()
        const props = { ...makeProps(), onEditApplication: jest.fn().mockResolvedValueOnce('unknown').mockResolvedValue('saved') }
        const { rerender } = render(<StatusHistoryModal {...props} application={{ ...mockApplication, notes: 'old' }} />)
        await user.click(screen.getByRole('button', { name: /^edit$/i }))
        await user.type(screen.getByPlaceholderText('Notes...'), ' mine')
        await user.click(screen.getByRole('button', { name: /^save$/i }))
        rerender(<StatusHistoryModal {...props} application={{ ...mockApplication, notes: 'theirs' }} />)
        await user.click(screen.getByRole('button', { name: /^cancel$/i }))
        await user.click(screen.getByRole('button', { name: /^edit$/i }))
        await user.type(screen.getByPlaceholderText('Notes...'), '!')
        await user.click(screen.getByRole('button', { name: /^save$/i }))
        // Not 'old mine' as well: the row read since says what is stored, so a save over it is refused.
        expect(props.onEditApplication.mock.calls).toEqual([
            [1, { notes: 'old mine', notes_from: 'old' }], [1, { notes: 'theirs!', notes_from: 'theirs' }]])
    })

    it('after several saves with no answer, the next one names every text that may be stored', async () => {
        const user = userEvent.setup()
        const props = { ...makeProps(), onEditApplication: jest.fn().mockResolvedValueOnce('unknown')
            .mockResolvedValueOnce('unknown').mockResolvedValue('saved') }
        render(<StatusHistoryModal {...props} application={{ ...mockApplication, notes: 'old' }} />)
        await user.click(screen.getByRole('button', { name: /^edit$/i }))
        for (const typed of ['1', '2', '3']) {
            await user.type(screen.getByPlaceholderText('Notes...'), typed)
            await user.click(screen.getByRole('button', { name: /^save$/i }))
        }
        expect(props.onEditApplication.mock.calls).toEqual([
            [1, { notes: 'old1', notes_from: 'old' }],
            [1, { notes: 'old12', notes_from: ['old', 'old1'] }],
            [1, { notes: 'old123', notes_from: ['old', 'old1', 'old12'] }]])
    })

    const options = () => screen.getAllByRole('option').map((o) => o.textContent).filter((o) => !(STATUSES as readonly string[]).includes(o!))

    it('shows a category that is not configured, or none, as it is, and a save of another field leaves it alone', async () => {
        const user = userEvent.setup()
        for (const [category, label] of [['Private Equity', 'Private Equity'], ['', 'No category'], [null, 'No category']]) {
            const props = { ...makeProps(), application: { ...mockApplication, category } }
            const { rerender, unmount } = render(<StatusHistoryModal {...props} />)
            await user.click(screen.getByRole('button', { name: /^edit$/i }))
            const select = screen.getByRole('combobox', { name: /category/i })
            expect(select).toHaveDisplayValue(label!)
            expect(options()).toEqual(['SWE', 'MLE', 'Others', label])
            rerender(<StatusHistoryModal {...props} categories={['Others']} />)    // the list changed under the open form
            expect(select).toHaveDisplayValue(label!)
            await user.type(screen.getByPlaceholderText('Job Title'), '!')
            await user.click(screen.getByRole('button', { name: /^save$/i }))
            expect(props.onEditApplication.mock.calls).toEqual([[1, { job_title: 'SWE!' }]])
            unmount()
        }
    })

    it('keeps the chosen category when the configured list drops it under the open form', async () => {
        const user = userEvent.setup()
        const props = makeProps()
        const { rerender } = render(<StatusHistoryModal {...props} />)
        await user.click(screen.getByRole('button', { name: /^edit$/i }))
        const select = screen.getByRole('combobox', { name: /category/i })
        await user.selectOptions(select, 'MLE')
        rerender(<StatusHistoryModal {...props} categories={['Others']} />)
        expect(select).toHaveDisplayValue('MLE')
        expect(options()).toEqual(['Others', 'SWE', 'MLE'])    // the stored one too, to go back to
        await user.click(screen.getByRole('button', { name: /^save$/i }))
        expect(props.onEditApplication.mock.calls).toEqual([[1, { category: 'MLE' }]])
    })

    it('saves nothing when nothing was changed', async () => {
        const user = userEvent.setup()
        const props = makeProps()
        render(<StatusHistoryModal {...props} application={{ ...mockApplication, notes: null, date_applied: '1/5/2026' }} />)
        await user.click(screen.getByRole('button', { name: /^edit$/i }))
        await user.type(screen.getByPlaceholderText('Notes...'), 'x{Backspace}')
        await user.click(screen.getByRole('button', { name: /^save$/i }))
        expect(props.onEditApplication).not.toHaveBeenCalled()
        expect(screen.getByRole('button', { name: /^edit$/i })).toBeInTheDocument()
    })
})
