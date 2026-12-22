import { StrictMode } from 'react'
import { act, render, screen, fireEvent, within } from '@testing-library/react'
import { SourcesTab, type WatchlistRow } from '@/components/SourcesTab'
import { addToWatchlist, editBoard, getBoardCheck, putBackBoard, removeFromWatchlist, requestBoardCheck } from '@/lib/watchlist-actions'
import { toast } from 'sonner'

const refresh = jest.fn()
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }))
jest.mock('@/lib/watchlist-actions')
jest.mock('sonner', () => ({ toast: { success: jest.fn(), warning: jest.fn(), error: jest.fn() } }))

const OK = { health: 'ok', posted_dates: true, last_fetched_at: '2026-11-21T08:00:00.000Z', last_fetch_status: 'ok',
    last_fetched: 30, last_stored: 6, last_new: 2, last_bodyless: 0, last_detail_failed: 0, last_desc_median: 2100,
    last_dropped_title: 0, last_dropped_age: 0, last_cut: 0, last_inactive: 0, last_ok_at: '2026-11-21T08:00:00.000Z', ever_listed: 1 } as const
const row = (id: number, over: Partial<WatchlistRow> = {}): WatchlistRow =>
    ({ id, source: 'greenhouse', slug: `co${id}`, name: `Company ${String(id).padStart(2, '0')}`, postings_30d: id, ...OK, ...over })

// The worker's answer to every board check; null = still open.
const worker = (got: { reason: string | null } | null) => (getBoardCheck as jest.Mock).mockResolvedValue(got)
const paste = (url: string, label = 'Careers or job URL') => fireEvent.change(screen.getByLabelText(label), { target: { value: url } })
const press = (name: string | RegExp) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
const turn = (ms = 1000) => act(async () => { await jest.advanceTimersByTimeAsync(ms) })

beforeEach(() => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    ;(requestBoardCheck as jest.Mock).mockResolvedValue({ success: true, data: { check: 5 } })
    ;(addToWatchlist as jest.Mock).mockResolvedValue({ success: true, data: {} })
    worker({ reason: null })
})
afterEach(() => jest.useRealTimers())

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
    const text = screen.getByText(/^Fetch failed: blocked by a bot wall/)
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
    const empty = { health: 'empty', last_fetched: 0, last_stored: 0, last_new: 0, ever_listed: null } as const
    render(<SourcesTab sources={[row(1, { name: 'Recipe Co', source: 'custom', ...empty }), row(2, { name: 'Slug Co', source: 'lever', ...empty })]} />)
    const hint = (name: string) => screen.getByText(name).closest('tr')!.querySelector('td:nth-child(3) span')!.getAttribute('title')
    expect(hint('Recipe Co')).toContain('its recipe may match nothing')
    expect(hint('Recipe Co')).not.toContain('slug')
    expect(hint('Slug Co')).toContain('Usually a wrong slug')
})

test('says when a failing board was last fetched well, why nothing was stored, and that it never listed a posting (#556)', () => {
    const failed = { health: 'fetch_failed', last_fetch_status: 'http_404', last_fetched: null, last_stored: null, last_new: null } as const
    const empty = { health: 'empty', last_fetched: 0, last_stored: 0, last_new: 0 } as const
    const zero = { health: 'stored_zero', last_fetched: 40, last_stored: 0, last_new: 0 } as const
    render(<SourcesTab sources={[
        row(1, { name: 'Weeks Co', ...failed, last_ok_at: '2026-10-02T08:00:00.000Z' }),
        row(2, { name: 'Old Row Co', ...failed, last_ok_at: null, ever_listed: null }),
        row(3, { name: 'Never Co', ...failed, last_ok_at: null, ever_listed: 0 }),
        row(4, { name: 'Filtered Co', ...zero, last_dropped_title: 30, last_dropped_age: 5, last_cut: 4, last_inactive: 1 }),
        row(5, { name: 'Before Co', ...zero, last_dropped_title: null, last_dropped_age: null, last_cut: null, last_inactive: null }),
        row(6, { name: 'Wrong Co', ...empty, ever_listed: 0 }),
        row(7, { name: 'Quiet Co', ...empty }),
        row(8, { name: 'Fine Co', last_dropped_title: 24 }),
    ]} />)
    const cell = (name: string) => screen.getByText(name).closest('tr')!.querySelector('td:nth-child(3) span')!
    expect(cell('Weeks Co').textContent).toBe('Fetch failed: http_404 (last fetched well 2026-10-02)')
    expect(cell('Weeks Co')).toHaveAttribute('title', expect.stringContaining('Last fetched well 2026-10-02T08:00:00.000Z'))
    expect(cell('Old Row Co').textContent).toBe('Fetch failed: http_404 (last fetched well: not known yet)')
    expect(cell('Never Co').textContent).toBe('Fetch failed: http_404 (never fetched well since it was added)')
    expect(cell('Filtered Co').textContent).toBe('40 listed, 0 stored: 30 dropped by title, 5 dropped by age, 4 cut by a requirement, 1 already closed')
    expect(cell('Before Co').textContent).toBe('40 listed, 0 stored')
    expect(cell('Wrong Co').textContent).toBe('Listed nothing since it was added: check its address')
    expect(cell('Quiet Co').textContent).toBe('Board listed nothing')
    expect(cell('Quiet Co')).not.toHaveAttribute('title', expect.stringContaining('wrong slug'))
    expect(cell('Fine Co')).toHaveAttribute('title', expect.stringContaining('The rest: 24 dropped by title'))
})

test('a board with no posted dates says that the age limit does not apply (#557)', () => {
    render(<SourcesTab sources={[row(1, { name: 'Undated Co', posted_dates: false }), row(2, { name: 'Dated Co' })]} />)
    const cell = (name: string) => screen.getByText(name).closest('tr')!
    expect(cell('Undated Co')).toHaveTextContent('No posted dates: the age limit does not apply')
    expect(cell('Dated Co')).not.toHaveTextContent('No posted dates')
})

test('a board the worker stopped reading says so', () => {
    render(<SourcesTab sources={[row(1, { name: 'Down Co', health: 'fetch_failed', last_fetch_status: 'detail_breaker', last_fetched: 3 })]} />)
    expect(screen.getByText(/^Fetch failed: detail pages failing, stopped early/))
        .toHaveAttribute('title', expect.stringContaining('a later pass reads the rest'))
})

test('a board stopped by a rate limit is not blamed on its slug', () => {
    render(<SourcesTab sources={[row(1, { name: 'Busy Co', health: 'fetch_failed', last_fetch_status: 'http_429', last_fetched: 36 })]} />)
    const text = screen.getByText(/^Fetch failed: http_429/)
    expect(text).toHaveAttribute('title', expect.stringContaining('A later pass asks again'))
    expect(text).not.toHaveAttribute('title', expect.stringContaining('A 404'))
})

test('sorts by postings', () => {
    render(<SourcesTab sources={[row(1), row(2), row(3)]} />)
    fireEvent.click(screen.getByRole('button', { name: /Postings \(30d\)/ }))
    fireEvent.click(screen.getByRole('button', { name: /Postings \(30d\)/ }))
    expect(screen.getAllByRole('row')[1]).toHaveTextContent('Company 03')
})

test('adds a board from a pasted URL once its check passed, with the name prefilled and editable', async () => {
    render(<SourcesTab sources={[]} />)
    paste('https://jobs.lever.co/acme-robotics')
    expect(screen.getByText('lever board "acme-robotics"')).toBeInTheDocument()
    expect(screen.getByLabelText('Company name')).toHaveValue('Acme Robotics')
    fireEvent.change(screen.getByLabelText('Company name'), { target: { value: 'Typo' } })
    paste('https://jobs.lever.co/globex')
    expect(screen.getByLabelText('Company name')).toHaveValue('Globex')        // a new board resets the name
    paste('https://jobs.lever.co/acme-robotics')
    fireEvent.change(screen.getByLabelText('Company name'), { target: { value: 'Acme' } })
    paste('https://jobs.lever.co/acme-robotics/123')
    expect(screen.getByLabelText('Company name')).toHaveValue('Acme')          // same board keeps the edit
    worker(null)
    await press('Add board')
    const board = { url: 'https://jobs.lever.co/acme-robotics/123', name: 'Acme' }
    expect(requestBoardCheck).toHaveBeenCalledWith(board)
    await turn(3000)
    expect(screen.getByRole('status')).toHaveTextContent('Checking the board')
    expect(screen.getByRole('button', { name: 'Add board' })).toBeDisabled()
    expect(addToWatchlist).not.toHaveBeenCalled()
    worker({ reason: null })
    await turn()
    expect(addToWatchlist).toHaveBeenCalledWith(board)
    expect(refresh).toHaveBeenCalled()
    expect(screen.getByLabelText('Careers or job URL')).toHaveValue('')
})

test('an add the worker would skip shows its warning instead of promising a fetch (#233)', async () => {
    ;(addToWatchlist as jest.Mock).mockResolvedValue({ success: true, data: { warning: 'Browser sources were off.' } })
    render(<SourcesTab sources={[]} />)
    paste('https://jobs.lever.co/acme')
    await press('Add board')
    await turn()
    expect(toast.warning).toHaveBeenCalledWith('Added Acme. Browser sources were off.')
    expect(toast.success).not.toHaveBeenCalled()
})

test('an unresolvable URL points at the onboard-board skill and cannot be added', () => {
    render(<SourcesTab sources={[]} />)
    paste('https://www.acme.com/about')
    expect(screen.getByText(/needs a custom recipe .* onboard-board skill, in a coding agent .*a hosted AI client cannot do it/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add board' })).toBeDisabled()
})

describe('a board that did not pass its check (#558)', () => {
    test('is not added, says why, and is added only with "Add anyway"', async () => {
        worker({ reason: 'board not found (HTTP 404)' })
        render(<SourcesTab sources={[]} />)
        paste('https://jobs.lever.co/gone')
        await press('Add board')
        await turn()
        expect(screen.getByRole('alert')).toHaveTextContent('Not added: board not found (HTTP 404).')
        expect(addToWatchlist).not.toHaveBeenCalled()
        await press('Add anyway')
        expect(addToWatchlist).toHaveBeenCalledWith({ url: 'https://jobs.lever.co/gone', name: 'Gone' })
        expect(screen.queryByRole('alert')).toBeNull()
    })

    test('another address drops the refusal', async () => {
        worker({ reason: 'board lists no postings' })
        render(<SourcesTab sources={[]} />)
        paste('https://jobs.lever.co/gone')
        await press('Add board')
        await turn()
        paste('https://jobs.lever.co/other')
        expect(screen.queryByRole('button', { name: 'Add anyway' })).toBeNull()
    })

    test('a duplicate is refused before the check and cannot be added anyway', async () => {
        ;(requestBoardCheck as jest.Mock).mockResolvedValue({ success: false, error: 'lever/acme is already on the watchlist' })
        render(<SourcesTab sources={[]} />)
        paste('https://jobs.lever.co/acme')
        await press('Add board')
        expect(toast.error).toHaveBeenCalledWith('lever/acme is already on the watchlist')
        expect(screen.queryByRole('button', { name: 'Add anyway' })).toBeNull()
        expect(getBoardCheck).not.toHaveBeenCalled()
    })

    test('a server that does not answer is asked again for a minute, then offers the choice', async () => {
        ;(getBoardCheck as jest.Mock).mockRejectedValue(new Error('offline'))
        render(<SourcesTab sources={[]} />)
        paste('https://jobs.lever.co/acme')
        await press('Add board')
        await turn(70_000)
        expect((getBoardCheck as jest.Mock).mock.calls.length).toBeGreaterThan(30)
        expect(screen.getByRole('alert')).toHaveTextContent('no answer from the server')
        expect(addToWatchlist).not.toHaveBeenCalled()
    })

    test('leaving the page stops the check, and nothing is added', async () => {
        const { unmount } = render(<SourcesTab sources={[]} />)
        let late!: (v: unknown) => void
        ;(getBoardCheck as jest.Mock).mockReturnValueOnce(new Promise((r) => { late = r }))
        paste('https://jobs.lever.co/acme')
        await press('Add board')
        await turn()
        unmount()
        await act(async () => late({ reason: null }))
        await turn(60_000)
        expect(getBoardCheck).toHaveBeenCalledTimes(1)
        expect(addToWatchlist).not.toHaveBeenCalled()
    })
})

test('a site that may be a Phenom board is tried as one, and never added anyway (#558)', async () => {
    worker({ reason: 'board not found (HTTP 404)' })
    render(<SourcesTab sources={[]} />)
    paste('https://careers.acme.com/jobs')
    expect(screen.getByText(/may be a Phenom board \(careers.acme.com\/acme.com\)/)).toBeInTheDocument()
    expect(screen.getByLabelText('Company name')).toHaveValue('Acme')
    await press('Add board')
    await turn()
    expect(screen.getByRole('alert')).toHaveTextContent(/tried .*Phenom board.*404.*api\/pcsx\/search\?domain=.*custom recipe/)
    expect(screen.queryByRole('button', { name: 'Add anyway' })).toBeNull()
    worker({ reason: null })
    await press('Add board')
    await turn()
    expect(addToWatchlist).toHaveBeenCalledWith({ url: 'https://careers.acme.com/jobs', name: 'Acme' })
})

describe('adding several boards at once (#585)', () => {
    const LIST = 'URLs to add, one per line'
    const results = () => within(screen.getByRole('list', { name: 'Results' })).getAllByRole('listitem').map((li) => li.textContent)

    test('checks and adds one line after another, and reports every line', async () => {
        render(<SourcesTab sources={[row(1, { source: 'lever', slug: 'watched-co' })]} />)
        paste(['https://jobs.lever.co/acme-robotics', 'Globex Corp', 'https://www.example.com/about', '',
            'https://jobs.lever.co/watched-co', 'https://jobs.lever.co/acme-robotics/123', 'https://jobs.lever.co/gone',
            'https://jobs.lever.co/late'].join('\n'), LIST)
        expect(screen.getByText('7 of 40 lines')).toBeInTheDocument()
        ;(requestBoardCheck as jest.Mock)
            .mockResolvedValueOnce({ success: true, data: { check: 1 } })
            .mockResolvedValueOnce({ success: true, data: { check: 2 } })
            .mockResolvedValueOnce({ success: true, data: { check: 3 } })
        ;(addToWatchlist as jest.Mock).mockResolvedValueOnce({ success: true, data: {} })
            .mockResolvedValueOnce({ success: false, error: 'lever/late is already on the watchlist' })
        worker(null)
        await press('Add boards')
        // One check at a time: the next is asked only once the worker answered this one.
        expect(requestBoardCheck).toHaveBeenCalledTimes(1)
        expect(requestBoardCheck).toHaveBeenCalledWith({ url: 'https://jobs.lever.co/acme-robotics', name: 'Acme Robotics' })
        await turn(3000)
        expect(requestBoardCheck).toHaveBeenCalledTimes(1)
        expect(screen.getByRole('status')).toHaveTextContent('4 of 7 lines done')      // the four refused before any check
        expect(screen.getByRole('button', { name: 'Add boards' })).toBeDisabled()
        ;(getBoardCheck as jest.Mock).mockImplementation(async (check: number) => (check === 2 ? { reason: 'board not found (HTTP 404)' } : { reason: null }))
        await turn()
        await turn()
        await turn()
        expect(requestBoardCheck).toHaveBeenCalledTimes(3)
        expect(addToWatchlist).toHaveBeenCalledTimes(2)
        expect(addToWatchlist).toHaveBeenNthCalledWith(1, { url: 'https://jobs.lever.co/acme-robotics', name: 'Acme Robotics' })
        expect(results()).toEqual([
            'https://jobs.lever.co/acme-robotics - Added: Acme Robotics: fetched on the next worker pass',
            'Globex Corp - Not added: not a URL: give a careers or job address that starts with https://',
            expect.stringMatching(/^https:\/\/www.example.com\/about - Not added: This site needs a custom recipe/),
            'https://jobs.lever.co/watched-co - Already watched: lever/watched-co',
            'https://jobs.lever.co/acme-robotics/123 - Same board as an earlier line: https://jobs.lever.co/acme-robotics',
            'https://jobs.lever.co/gone - Not added: board not found (HTTP 404)',
            'https://jobs.lever.co/late - Not added: lever/late is already on the watchlist',
        ])
        expect(screen.queryByRole('button', { name: 'Add anyway' })).toBeNull()
        expect(screen.queryByRole('status')).toBeNull()
        expect(screen.getByLabelText(LIST)).toHaveValue('')
        expect(refresh).toHaveBeenCalledTimes(1)
    })

    test('runs under StrictMode, whose effects mount twice (next dev)', async () => {
        render(<StrictMode><SourcesTab sources={[]} /></StrictMode>)
        paste('https://jobs.lever.co/one\nhttps://jobs.lever.co/two', LIST)
        await press('Add boards')
        await turn()
        await turn()
        expect(addToWatchlist).toHaveBeenCalledTimes(2)
        expect(results()).toEqual(['https://jobs.lever.co/one - Added: One: fetched on the next worker pass',
            'https://jobs.lever.co/two - Added: Two: fetched on the next worker pass'])
        expect(screen.getByRole('button', { name: 'Add boards' })).toBeDisabled()     // the list is empty again
        expect(screen.getByLabelText(LIST)).toHaveValue('')
    })

    test('a check no worker took leaves the remaining lines not checked, and in the list', async () => {
        worker({ reason: 'the worker did not answer the board check within 40 seconds: its daemon may not be running' })
        render(<SourcesTab sources={[]} />)
        paste('https://jobs.lever.co/one\nnot a url\nhttps://jobs.lever.co/two\nhttps://jobs.lever.co/three', LIST)
        await press('Add boards')
        await turn()
        expect(requestBoardCheck).toHaveBeenCalledTimes(1)
        expect(addToWatchlist).not.toHaveBeenCalled()
        expect(results()).toEqual([
            'https://jobs.lever.co/one - Not added: the worker did not answer the board check within 40 seconds: its daemon may not be running',
            'not a url - Not added: not a URL: give a careers or job address that starts with https://',
            'https://jobs.lever.co/two - Not checked: the worker is not answering',
            'https://jobs.lever.co/three - Not checked: the worker is not answering',
        ])
        expect(screen.getByLabelText(LIST)).toHaveValue('https://jobs.lever.co/two\nhttps://jobs.lever.co/three')
        expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull()
    })

    test('Cancel stops before the next line', async () => {
        worker(null)
        render(<SourcesTab sources={[]} />)
        paste('https://jobs.lever.co/one\nhttps://jobs.lever.co/two', LIST)
        await press('Add boards')
        await turn()
        await press('Cancel')
        expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
        worker({ reason: null })
        await turn()
        expect(requestBoardCheck).toHaveBeenCalledTimes(1)
        expect(results()).toEqual(['https://jobs.lever.co/one - Added: One: fetched on the next worker pass',
            'https://jobs.lever.co/two - Not checked: cancelled'])
        expect(screen.getByLabelText(LIST)).toHaveValue('https://jobs.lever.co/two')
        expect(refresh).toHaveBeenCalledTimes(1)
    })

    test('an add with a warning shows it as one (#233)', async () => {
        ;(addToWatchlist as jest.Mock).mockResolvedValue({ success: true, data: { warning: 'Browser sources were off.' } })
        render(<SourcesTab sources={[]} />)
        paste('https://jobs.lever.co/one', LIST)
        await press('Add boards')
        await turn()
        expect(results()).toEqual(['https://jobs.lever.co/one - Added: One: Browser sources were off.'])
        expect(screen.getByText('Added: One: Browser sources were off.')).toHaveClass('text-amber-600')
    })

    test('a guessed board that did not pass says it was tried as Phenom', async () => {
        worker({ reason: 'board not found (HTTP 404)' })
        render(<SourcesTab sources={[]} />)
        paste('https://careers.acme.com/jobs', LIST)
        await press('Add boards')
        await turn()
        expect(results()[0]).toMatch(/Not added: the address does not say what the site runs on, so it was tried as a Phenom board/)
        expect(addToWatchlist).not.toHaveBeenCalled()
        expect(refresh).not.toHaveBeenCalled()
    })

    test(`takes at most 40 lines per add`, () => {
        render(<SourcesTab sources={[]} />)
        paste(Array.from({ length: 41 }, (_, i) => `https://jobs.lever.co/co${i}`).join('\n'), LIST)
        expect(screen.getByText('41 lines: at most 40 per add')).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Add boards' })).toBeDisabled()
    })

    test('leaving the page stops at the line being checked, and adds none after it', async () => {
        worker(null)
        const { unmount } = render(<SourcesTab sources={[]} />)
        paste('https://jobs.lever.co/one\nhttps://jobs.lever.co/two', LIST)
        await press('Add boards')
        await turn()
        unmount()
        worker({ reason: null })
        await turn(120_000)
        expect(requestBoardCheck).toHaveBeenCalledTimes(1)
        expect(addToWatchlist).not.toHaveBeenCalled()
    })
})

describe('editing a board (#558)', () => {
    const NEW = 'New address, if the company moved'
    const open = (over: Partial<WatchlistRow> = {}) => {
        ;(editBoard as jest.Mock).mockResolvedValue({ success: true, data: {} })
        render(<SourcesTab sources={[row(1, over)]} />)
        fireEvent.click(screen.getByRole('button', { name: 'Edit Company 01' }))
    }

    test('a name alone is saved without a check', async () => {
        open()
        expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
        fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Acme' } })
        await press('Save')
        expect(editBoard).toHaveBeenCalledWith(1, { name: 'Acme' })
        expect(requestBoardCheck).not.toHaveBeenCalled()
        expect(screen.queryByRole('dialog')).toBeNull()
        expect(refresh).toHaveBeenCalled()
    })

    test('a new address is checked first, says what happens to the postings, and is taken anyway only when asked', async () => {
        worker({ reason: 'board lists no postings' })
        open()
        paste('https://jobs.lever.co/moved', NEW)
        expect(screen.getByText(/Postings already stored stay/)).toHaveTextContent(/still lists stays open and is not stored twice.*can be stored a second time/)
        await press('Save')
        await turn()
        expect(requestBoardCheck).toHaveBeenCalledWith({ url: 'https://jobs.lever.co/moved', name: 'Company 01' })
        expect(screen.getByRole('alert')).toHaveTextContent('Not changed: board lists no postings.')
        expect(editBoard).not.toHaveBeenCalled()
        await press('Change anyway')
        expect(editBoard).toHaveBeenCalledWith(1, { address: { url: 'https://jobs.lever.co/moved', from: { source: 'greenhouse', slug: 'co1' } } })
    })

    test('a guessed address that did not pass offers no "Change anyway"', async () => {
        worker({ reason: 'board not found (HTTP 404)' })
        open()
        paste('https://careers.acme.com/jobs', NEW)
        await press('Save')
        await turn()
        expect(screen.getByRole('alert')).toHaveTextContent('Not changed:')
        expect(screen.queryByRole('button', { name: 'Change anyway' })).toBeNull()
        expect(editBoard).not.toHaveBeenCalled()
    })

    test('a recipe board offers its name only', () => {
        open({ source: 'custom' })
        expect(screen.queryByLabelText(NEW)).toBeNull()
        expect(screen.getByText(/address of this board is in its recipe/)).toBeInTheDocument()
    })
})

test('the removal message puts the board back (#558)', async () => {
    ;(removeFromWatchlist as jest.Mock).mockResolvedValue({ success: true, change: 42 })
    ;(putBackBoard as jest.Mock).mockResolvedValue({ success: true })
    const confirm = jest.spyOn(window, 'confirm').mockReturnValue(true)
    render(<SourcesTab sources={[row(1)]} />)
    await press('Remove Company 01')
    const { action } = (toast.success as jest.Mock).mock.calls[0][1]
    expect(action.label).toBe('Put back')
    await act(async () => action.onClick())
    expect(putBackBoard).toHaveBeenCalledWith(42)
    expect(refresh).toHaveBeenCalledTimes(2)
    ;(putBackBoard as jest.Mock).mockResolvedValue({ success: true, data: { warning: 'Browser sources were off.' } })
    await act(async () => action.onClick())
    expect(toast.warning).toHaveBeenCalledWith('Put back Company 01. Browser sources were off.')
    confirm.mockRestore()
})

test('remove asks first', async () => {
    ;(removeFromWatchlist as jest.Mock).mockResolvedValue({ success: true })
    const confirm = jest.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    render(<SourcesTab sources={[row(1, { source: 'custom' })]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Remove Company 01' }))
    expect(removeFromWatchlist).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Remove Company 01' }))
    await turn(0)
    expect(removeFromWatchlist).toHaveBeenCalledWith(1)
    confirm.mockRestore()
})

test('a 404 points at Edit only where Edit can change the address (#558)', () => {
    const gone = { health: 'fetch_failed', last_fetch_status: 'http_404', last_fetched: null } as const
    render(<SourcesTab sources={[row(1, gone), row(2, { ...gone, source: 'custom' })]} />)
    const hint = (name: string) => screen.getByText(name).closest('tr')!.querySelector('td:nth-child(3) span')!.getAttribute('title')
    expect(hint('Company 01')).toContain('Edit changes the address')
    expect(hint('Company 02')).not.toContain('Edit changes the address')
    expect(hint('Company 02')).toContain('recipe')
})
