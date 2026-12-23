import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { SourceSettings } from '@/components/SourceSettings'
import { getSourceSettings, saveSourceSettings } from '@/lib/source-settings-actions'
import { toast } from 'sonner'

jest.mock('sonner', () => ({ toast: { error: jest.fn(), success: jest.fn() } }))
jest.mock('@/lib/source-settings-actions', () => ({ getSourceSettings: jest.fn(), saveSourceSettings: jest.fn() }))

const loaded = (over: object = {}) => ({ settings: null, lastPass: null, container: false, ...over })

beforeEach(() => {
    jest.clearAllMocks()
    jest.mocked(saveSourceSettings).mockResolvedValue({ success: true, data: { unchanged: false } } as any)
})

it('shows the stored feed, browser sources and interval, and saves only what was changed (#554)', async () => {
    jest.mocked(getSourceSettings).mockResolvedValue(loaded({ settings: {
        feeds_enabled: true, feed_categories: '["Software","Quant"]', browser_sources: false, pass_interval_hours: 6 } }) as any)
    render(<SourceSettings />)
    expect(await screen.findByLabelText('Simplify feed')).toBeChecked()
    expect(screen.getByRole('link', { name: 'See the list on GitHub' })).toHaveAttribute('href', 'https://github.com/SimplifyJobs/New-Grad-Positions')
    expect(screen.getByText('Quant')).toBeInTheDocument()
    expect(screen.getByLabelText('Browser sources')).not.toBeChecked()
    expect(screen.getByLabelText('Run interval')).toHaveValue('6')
    fireEvent.click(screen.getByLabelText('Simplify feed'))      // disabling the feed
    fireEvent.change(screen.getByLabelText('Run interval'), { target: { value: '12' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save fetching' }))
    await waitFor(() => expect(saveSourceSettings).toHaveBeenCalledWith({
        feeds_enabled: false, pass_interval_hours: 12 }))
    expect(toast.success).toHaveBeenCalledWith('Fetching saved; it applies from the next run')
})

it('a new install starts with no feed, no browser sources and every 24 hours', async () => {
    jest.mocked(getSourceSettings).mockResolvedValue(loaded() as any)
    render(<SourceSettings />)
    expect(await screen.findByLabelText('Simplify feed')).not.toBeChecked()
    expect(screen.getByLabelText('Run interval')).toHaveValue('24')
    expect(Array.from((screen.getByLabelText('Run interval') as HTMLSelectElement).options).map((o) => o.value))
        .toEqual(['1', '2', '3', '4', '6', '8', '12', '24'])
})

it('the feed on with every category removed is refused before the server', async () => {
    jest.mocked(getSourceSettings).mockResolvedValue(loaded({ settings: {
        feeds_enabled: true, feed_categories: '["Software"]', browser_sources: false, pass_interval_hours: null } }) as any)
    render(<SourceSettings />)
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Software' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save fetching' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/^feed_categories:/)))
    expect(saveSourceSettings).not.toHaveBeenCalled()
})

it('an untouched form keeps a stored null interval (no change is audited the user did not make)', async () => {
    jest.mocked(getSourceSettings).mockResolvedValue(loaded({ settings: {
        feeds_enabled: false, feed_categories: null, browser_sources: false, pass_interval_hours: null } }) as any)
    jest.mocked(saveSourceSettings).mockResolvedValue({ success: true, data: { unchanged: true } } as any)
    render(<SourceSettings />)
    expect((await screen.findByLabelText('Run interval') as HTMLSelectElement).value).toBe('24')
    fireEvent.click(screen.getByRole('button', { name: 'Save fetching' }))
    await waitFor(() => expect(saveSourceSettings).toHaveBeenCalledWith({}))
})

it('a save that threw says so and opens the form again', async () => {
    jest.mocked(getSourceSettings).mockResolvedValue(loaded() as any)
    jest.mocked(saveSourceSettings).mockRejectedValue(Object.assign(new Error('x'), { digest: '1' }))
    render(<SourceSettings />)
    fireEvent.click(await screen.findByLabelText('Simplify feed'))
    fireEvent.click(screen.getByRole('button', { name: 'Save fetching' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('The change could not be saved'))
    expect(screen.getByRole('button', { name: 'Save fetching' })).toBeEnabled()
})

it('browser sources on where the last pass found no Playwright says so', async () => {
    jest.mocked(getSourceSettings).mockResolvedValue(loaded({
        settings: { feeds_enabled: false, feed_categories: null, browser_sources: true, pass_interval_hours: 24 },
        lastPass: { started_at: '2026-12-04T00:00:00.000Z', browser_sources: true, playwright: false } }) as any)
    render(<SourceSettings />)
    expect(await screen.findByText(/the worker has no Playwright/)).toBeInTheDocument()
    expect(screen.getByText(/playwright install chromium/)).toBeInTheDocument()
})

it('a container worker gets Playwright from its image, not from pip', async () => {
    jest.mocked(getSourceSettings).mockResolvedValue(loaded({ container: true }) as any)
    render(<SourceSettings />)
    expect(await screen.findByText('WORKER_TARGET=worker-browser')).toBeInTheDocument()
    expect(screen.getByText('docker compose up -d --build worker')).toBeInTheDocument()
    expect(screen.queryByText(/playwright install chromium/)).toBeNull()
})

it('no warning while the last pass had Playwright', async () => {
    jest.mocked(getSourceSettings).mockResolvedValue(loaded({
        settings: { feeds_enabled: false, feed_categories: null, browser_sources: true, pass_interval_hours: 24 },
        lastPass: { started_at: '2026-12-04T00:00:00.000Z', browser_sources: true, playwright: true } }) as any)
    render(<SourceSettings />)
    await screen.findByLabelText('Browser sources')
    expect(screen.queryByText(/the worker has no Playwright/)).toBeNull()
})
