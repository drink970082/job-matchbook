import { act, render, screen, fireEvent, waitFor } from '@testing-library/react'
import { SourcesTab, type WatchlistRow } from '@/components/SourcesTab'
import { addToWatchlist, getBoardChecks, removeFromWatchlist } from '@/lib/watchlist-actions'
import type { BoardCheck } from '@/lib/board-check'
import { toast } from 'sonner'

const refresh = jest.fn()
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }))
jest.mock('@/lib/watchlist-actions')
jest.mock('sonner', () => ({ toast: { success: jest.fn(), warning: jest.fn(), error: jest.fn() } }))

const OK = { health: 'ok', last_fetched_at: '2026-11-21T08:00:00.000Z', last_fetch_status: 'ok',
    last_fetched: 30, last_stored: 6, last_new: 2, last_bodyless: 0, last_detail_failed: 0, last_desc_median: 2100 } as const
const row = (id: number, over: Partial<WatchlistRow> = {}): WatchlistRow =>
    ({ id, source: 'greenhouse', slug: `co${id}`, name: `Company ${String(id).padStart(2, '0')}`, postings_30d: id, ...OK, ...over })

beforeEach(() => jest.clearAllMocks())

test('pages 25 at a time, searches and filters by source', () => {
    const rows = [...Array.from({ length: 30 }, (_, i) => row(i + 1)),
        row(31, { name: 'Dead Co', postings_30d: 0 }), row(32, { name: 'Lever Co', source: 'lever' })]
    render(<SourcesTab sources={rows} />)
    expect(screen.getAllByRole('row')).toHaveLength(26)            // header + 25
    expect(screen.queryByText('co1')).toBeNull()                    // slug only on hover
    expect(screen.getByText('Company 01')).toHaveAttribute('title', 'greenhouse/co1')
    fireEvent.change(screen.getByLabelText('Search boards'), { target: { value: 'DEAD' } })
    expect(screen.getAllByRole('row')).toHaveLength(2)
    expect(screen.getByText('Dead Co')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Search boards'), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('Source'), { target: { value: 'lever' } })
    expect(screen.getAllByRole('row')).toHaveLength(2)
    expect(screen.getByText('Lever Co')).toBeInTheDocument()
})

test('tells apart a failed fetch, nothing stored, teasers and a board never fetched (#231)', () => {
    const never = { health: 'never_fetched', last_fetched_at: null, last_fetch_status: null, last_fetched: null,
        last_stored: null, last_new: null, last_bodyless: null, last_detail_failed: null, last_desc_median: null } as const
    render(<SourcesTab sources={[
        row(1, { name: 'Healthy Co' }),
        row(2, { name: 'Moved Co', health: 'fetch_failed', last_fetch_status: 'http_404', last_fetched: null, last_stored: null }),
        row(3, { name: 'Empty Co', health: 'empty', last_fetched: 0, last_stored: 0, last_new: 0 }),
        row(4, { name: 'Filtered Co', health: 'stored_zero', last_fetched: 40, last_stored: 0, last_new: 0 }),
        row(5, { name: 'Teaser Co', health: 'teaser', last_desc_median: 600 }),
        row(6, { name: 'Fresh Co', ...never }),
        row(11, { name: 'Fresh Headless Co', source: 'browser', ...never }),
        row(7, { name: 'Headless Co', source: 'browser', ...never, health: 'disabled', last_fetch_status: 'disabled' }),
        row(8, { name: 'Broken Co', health: 'bodyless', last_fetched: 10, last_stored: 0, last_new: 0, last_bodyless: 6 }),
        row(9, { name: 'Throttled Co', health: 'details_failed', last_fetched: 812, last_stored: 0, last_new: 0, last_detail_failed: 812 }),
        row(10, { name: 'Partial Co', last_fetched: 10, last_stored: 8, last_new: 2, last_detail_failed: 2 }),
    ]} />)
    const cell = (name: string) => screen.getByText(name).closest('tr')!
    expect(cell('Healthy Co')).toHaveTextContent('30 listed, 6 stored, 2 new')
    expect(cell('Moved Co')).toHaveTextContent('Fetch failed: http_404')
    expect(cell('Empty Co')).toHaveTextContent('Board listed nothing')
    expect(cell('Filtered Co')).toHaveTextContent('40 listed, 0 stored')
    expect(screen.getByText('40 listed, 0 stored')).toHaveAttribute('title', expect.stringMatching(/title or age filters, cut by a requirement as it was fetched/))
    expect(cell('Teaser Co')).toHaveTextContent('Teaser descriptions (median 600 chars)')
    expect(cell('Fresh Co')).toHaveTextContent('Never fetched')
    const hover = (name: string) => cell(name).querySelector('td:nth-child(3) span')!.getAttribute('title')
    expect(hover('Fresh Co')).toBe('Fetched on the next worker pass')
    expect(hover('Fresh Headless Co')).toBe('Fetched on the next worker pass if browser sources are on')
    expect(cell('Headless Co')).toHaveTextContent('Not fetched: browser sources are off')
    expect(cell('Broken Co')).toHaveTextContent('Descriptions missing: 6 of 6')
    expect(cell('Throttled Co')).toHaveTextContent('Detail pages failing: 812 of 812')
    expect(screen.getByText(/Detail pages failing: 812/)).toHaveAttribute('title', expect.stringContaining('not a wrong slug'))
    expect(cell('Partial Co')).toHaveTextContent('10 listed, 8 stored, 2 new (2 detail failed)')
    fireEvent.change(screen.getByLabelText('Health'), { target: { value: 'fetch_failed' } })
    expect(screen.getAllByRole('row')).toHaveLength(2)
    expect(screen.getByText('Moved Co')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Health'), { target: { value: 'attention' } })
    expect(screen.getAllByRole('row').map((r) => r.textContent)).toEqual([
        expect.stringContaining('Company'), expect.stringContaining('Broken Co'), expect.stringContaining('Empty Co'),
        expect.stringContaining('Filtered Co'),
        expect.stringContaining('Moved Co'), expect.stringContaining('Teaser Co'), expect.stringContaining('Throttled Co')])
})

test('a board behind a bot wall is named so, and not as a wrong slug', () => {
    render(<SourcesTab sources={[row(1, { name: 'Walled Co', health: 'fetch_failed', last_fetch_status: 'bot_wall', last_fetched: null })]} />)
    const text = screen.getByText('Fetch failed: blocked by a bot wall')
    expect(text).toHaveAttribute('title', expect.stringContaining('not a rate limit and not a wrong slug'))
    expect(text).not.toHaveAttribute('title', expect.stringContaining('A 404'))
})

test('a recipe board that stopped listing is not named empty, and needs attention (#402)', () => {
    render(<SourcesTab sources={[row(1, { name: 'Moved Page Co', source: 'browser', health: 'stopped_listing', last_fetched: 0, last_stored: 0, last_new: 0 }), row(2)]} />)
    fireEvent.change(screen.getByLabelText('Health'), { target: { value: 'attention' } })
    expect(screen.getAllByRole('row')).toHaveLength(2)
    expect(screen.getByText('Listed nothing, and has stored postings'))
        .toHaveAttribute('title', expect.stringMatching(/same slug are stored.*the recipe matches nothing/))
    expect(screen.queryByText('Board listed nothing', { selector: 'span' })).not.toBeInTheDocument()
})

test('an empty recipe board is not blamed on its slug', () => {
    const empty = { health: 'empty', last_fetched: 0, last_stored: 0, last_new: 0 } as const
    render(<SourcesTab sources={[row(1, { name: 'Recipe Co', source: 'custom', ...empty }), row(2, { name: 'Slug Co', source: 'lever', ...empty })]} />)
    const hint = (name: string) => screen.getByText(name).closest('tr')!.querySelector('td:nth-child(3) span')!.getAttribute('title')
    expect(hint('Recipe Co')).toContain('its recipe may match nothing')
    expect(hint('Recipe Co')).not.toContain('slug')
    expect(hint('Slug Co')).toContain('Usually a wrong slug')
})

test('a board the worker stopped reading says so', () => {
    render(<SourcesTab sources={[row(1, { name: 'Down Co', health: 'fetch_failed', last_fetch_status: 'detail_breaker', last_fetched: 3 })]} />)
    expect(screen.getByText('Fetch failed: detail pages failing, stopped early'))
        .toHaveAttribute('title', expect.stringContaining('a later pass reads the rest'))
})

test('a board stopped by a rate limit is not blamed on its slug', () => {
    render(<SourcesTab sources={[row(1, { name: 'Busy Co', health: 'fetch_failed', last_fetch_status: 'http_429', last_fetched: 36 })]} />)
    const text = screen.getByText('Fetch failed: http_429')
    expect(text).toHaveAttribute('title', expect.stringContaining('A later pass asks again'))
    expect(text).not.toHaveAttribute('title', expect.stringContaining('A 404'))
})

test('sorts by postings', () => {
    render(<SourcesTab sources={[row(1), row(2), row(3)]} />)
    fireEvent.click(screen.getByRole('button', { name: /Postings \(30d\)/ }))
    fireEvent.click(screen.getByRole('button', { name: /Postings \(30d\)/ }))
    expect(screen.getAllByRole('row')[1]).toHaveTextContent('Company 03')
})

test('adds a board from a pasted URL, with the name prefilled and editable', async () => {
    ;(addToWatchlist as jest.Mock).mockResolvedValue({ success: true })
    render(<SourcesTab sources={[]} />)
    fireEvent.change(screen.getByLabelText('Careers or job URL'), { target: { value: 'https://jobs.lever.co/acme-robotics' } })
    expect(screen.getByText('lever board "acme-robotics"')).toBeInTheDocument()
    expect(screen.getByLabelText('Company name')).toHaveValue('Acme Robotics')
    fireEvent.change(screen.getByLabelText('Company name'), { target: { value: 'Typo' } })
    fireEvent.change(screen.getByLabelText('Careers or job URL'), { target: { value: 'https://jobs.lever.co/globex' } })
    expect(screen.getByLabelText('Company name')).toHaveValue('Globex')        // a new board resets the name
    fireEvent.change(screen.getByLabelText('Careers or job URL'), { target: { value: 'https://jobs.lever.co/acme-robotics' } })
    fireEvent.change(screen.getByLabelText('Company name'), { target: { value: 'Acme' } })
    fireEvent.change(screen.getByLabelText('Careers or job URL'), { target: { value: 'https://jobs.lever.co/acme-robotics/123' } })
    expect(screen.getByLabelText('Company name')).toHaveValue('Acme')          // same board keeps the edit
    fireEvent.click(screen.getByRole('button', { name: 'Add board' }))
    await waitFor(() => expect(addToWatchlist).toHaveBeenCalledWith({ url: 'https://jobs.lever.co/acme-robotics/123', name: 'Acme', check: true }))
    await waitFor(() => expect(refresh).toHaveBeenCalled())
})

test('an add the worker would skip shows its warning instead of promising a fetch (#233)', async () => {
    ;(addToWatchlist as jest.Mock).mockResolvedValue({ success: true, data: { warning: 'Browser sources were off.' } })
    render(<SourcesTab sources={[]} />)
    fireEvent.change(screen.getByLabelText('Careers or job URL'), { target: { value: 'https://jobs.lever.co/acme' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add board' }))
    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith('Added Acme. Browser sources were off.'))
    expect(toast.success).not.toHaveBeenCalled()
})

test('an unresolvable URL points at the onboard-board skill and cannot be added', () => {
    render(<SourcesTab sources={[]} />)
    fireEvent.change(screen.getByLabelText('Careers or job URL'), { target: { value: 'https://www.acme.com/careers' } })
    expect(screen.getByText(/needs a custom recipe .* onboard-board skill/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add board' })).toBeDisabled()
})

test('remove asks first', async () => {
    ;(removeFromWatchlist as jest.Mock).mockResolvedValue({ success: true })
    const confirm = jest.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    render(<SourcesTab sources={[row(1, { source: 'custom' })]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Remove Company 01' }))
    expect(removeFromWatchlist).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Remove Company 01' }))
    await waitFor(() => expect(removeFromWatchlist).toHaveBeenCalledWith(1))
    confirm.mockRestore()
})

describe('the board check of a web add (#415)', () => {
    const NEVER = { health: 'never_fetched', last_fetched_at: null, last_fetch_status: null } as const
    const boards = [row(1, { name: 'New Co', ...NEVER }), row(2, { name: 'Old Co' })]
    const cell = () => screen.getByText('New Co').closest('tr')!
    const turn = (ms = 2000) => act(async () => { await jest.advanceTimersByTimeAsync(ms) })
    const server = (check: BoardCheck | null) => (getBoardChecks as jest.Mock).mockResolvedValue(check ? { 1: check } : {})
    const open = { 1: { state: 'checking' } } as const
    beforeEach(() => { jest.useFakeTimers(); server({ state: 'checking' }) })
    afterEach(() => { jest.useRealTimers() })

    test('asks until there is an answer, then shows it and stops', async () => {
        const { rerender } = render(<SourcesTab sources={boards} checks={open} />)
        expect(cell()).toHaveTextContent('Checking the board...')
        await turn(6000)
        expect(getBoardChecks).toHaveBeenCalledTimes(3)
        expect(refresh).not.toHaveBeenCalled()
        server({ state: 'lists_postings' })
        await turn()
        expect(refresh).toHaveBeenCalledTimes(1)
        rerender(<SourcesTab sources={boards} checks={{ 1: { state: 'lists_postings' } }} />)
        expect(cell()).toHaveTextContent('Lists postings')
        expect(screen.queryByRole('button', { name: 'Remove board' })).toBeNull()
        await turn(60_000)
        expect(getBoardChecks).toHaveBeenCalledTimes(4)
    })

    test('a refusal shows its reason and a remove that asks first, and needs attention', async () => {
        const confirm = jest.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
        ;(removeFromWatchlist as jest.Mock).mockResolvedValue({ success: true })
        render(<SourcesTab sources={boards} checks={{ 1: { state: 'refused', reason: 'board not found (HTTP 404): check the slug' } }} />)
        expect(cell()).toHaveTextContent('Board check: board not found (HTTP 404): check the slug.')
        expect(cell()).toHaveTextContent('It stays on the list')
        fireEvent.change(screen.getByLabelText('Health'), { target: { value: 'attention' } })
        expect(screen.getAllByRole('row')).toHaveLength(2)
        fireEvent.click(screen.getByRole('button', { name: 'Remove board' }))
        expect(removeFromWatchlist).not.toHaveBeenCalled()
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove board' })) })
        expect(confirm).toHaveBeenCalledTimes(2)
        expect(removeFromWatchlist).toHaveBeenCalledWith(1)
        expect(getBoardChecks).not.toHaveBeenCalled()
        confirm.mockRestore()
    })

    test('no answer is not checked, never a failure', () => {
        render(<SourcesTab sources={boards} checks={{ 1: { state: 'not_checked' } }} />)
        expect(cell()).toHaveTextContent('Not checked: no answer from the worker yet')
        fireEvent.change(screen.getByLabelText('Health'), { target: { value: 'attention' } })
        expect(screen.queryByText('New Co')).toBeNull()
    })

    test('a board removed in another tab, or fetched by a pass meanwhile, re-reads the page', async () => {
        render(<SourcesTab sources={boards} checks={open} />)
        server(null)
        await turn()
        expect(refresh).toHaveBeenCalledTimes(1)
    })

    test('a server that does not answer is asked again, and after five minutes no more', async () => {
        ;(getBoardChecks as jest.Mock).mockRejectedValue(new Error('offline'))
        render(<SourcesTab sources={boards} checks={open} />)
        await turn(400_000)
        expect(cell()).toHaveTextContent('Not checked')
        const asked = (getBoardChecks as jest.Mock).mock.calls.length
        expect(asked).toBeGreaterThan(100)
        await turn(60_000)
        expect(getBoardChecks).toHaveBeenCalledTimes(asked)
        expect(refresh).not.toHaveBeenCalled()
    })

    test('leaving the page stops the polling, also while a request is out', async () => {
        const { unmount } = render(<SourcesTab sources={boards} checks={open} />)
        let late!: (v: unknown) => void
        ;(getBoardChecks as jest.Mock).mockReturnValueOnce(new Promise((r) => { late = r }))
        await turn()
        unmount()
        await act(async () => late({}))
        await turn(60_000)
        expect(getBoardChecks).toHaveBeenCalledTimes(1)
        expect(refresh).not.toHaveBeenCalled()
    })
})
