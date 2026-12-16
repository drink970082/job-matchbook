import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { ProviderSettings } from '@/components/ProviderSettings'
import {
    clearProviderKey, getConnectionTest, getProviderSettings, requestConnectionTest, saveProviderSettings, setProviderKey,
} from '@/lib/provider-actions'
import { toast } from 'sonner'

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }))
jest.mock('sonner', () => ({ toast: { error: jest.fn(), success: jest.fn() } }))
jest.mock('@/lib/provider-actions', () => ({
    getProviderSettings: jest.fn(), saveProviderSettings: jest.fn(), setProviderKey: jest.fn(),
    clearProviderKey: jest.fn(), requestConnectionTest: jest.fn(), getConnectionTest: jest.fn(),
}))

const NULL_ROW = Object.fromEntries(['provider', 'requirements', 'triage'].flatMap((p) =>
    ['backend', 'base_url', 'model', 'effort'].map((f) => [`${p}_${f}`, null])))
const STORED = { ...NULL_ROW, requirements_call_cap: null, requirements_workers: null, triage_limit: 50, triage_spend_cap_usd: null,
    provider_backend: 'api', provider_model: 'm-1', provider_base_url: 'https://llm.example/v1', triage_backend: 'openrouter-native' }
const loaded = (over: object = {}) => ({ settings: null, keys: [], lastPass: null, ...over })
const options = (label: string) => Array.from((screen.getByLabelText(label) as HTMLSelectElement).options).map((o) => o.value)

beforeEach(() => {
    jest.clearAllMocks()
    jest.mocked(saveProviderSettings).mockResolvedValue({ success: true, data: { unchanged: false, keysCleared: [] } } as any)
    jest.mocked(setProviderKey).mockResolvedValue({ success: true })
    jest.mocked(clearProviderKey).mockResolvedValue({ success: true })
})

it('a new install starts from the initial caps and offers no none and no off', async () => {
    jest.mocked(getProviderSettings).mockResolvedValue(loaded() as any)
    render(<ProviderSettings />)
    expect(await screen.findByLabelText('Requirements stage call cap')).toHaveValue(40)
    expect(screen.getByLabelText('Triage limit (postings per pass)')).toHaveValue(300)
    expect(options('Default provider')).toEqual(['', 'ollama', 'codex', 'claude-code', 'api'])
    expect(options('Requirements stage provider')).toEqual(['', 'ollama', 'codex', 'claude-code', 'api'])
    expect(options('Triage stage provider')).toEqual(['', 'ollama', 'codex', 'claude-code', 'api', 'openrouter-native'])
    // Without a default provider the save is refused before it reaches the server.
    fireEvent.click(screen.getByRole('button', { name: 'Save AI provider' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/^provider:/)))
    expect(saveProviderSettings).not.toHaveBeenCalled()
})

it('a stage with no provider of its own uses the default; a cleared cap saves no cap; the spend cap follows openrouter-native', async () => {
    jest.mocked(getProviderSettings).mockResolvedValue(loaded() as any)
    render(<ProviderSettings />)
    fireEvent.change(await screen.findByLabelText('Default provider'), { target: { value: 'codex' } })
    expect(screen.getByText(/Requirements stage: codex gpt-5.6-luna/)).toBeInTheDocument()
    expect(screen.getByText(/Triage stage: codex gpt-5.6-luna/)).toHaveTextContent('unvalidated')
    expect(screen.queryByLabelText('Triage spend cap (USD per pass)')).toBeNull()
    fireEvent.change(screen.getByLabelText('Requirements stage call cap'), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('Triage stage provider'), { target: { value: 'openrouter-native' } })
    expect(screen.getByLabelText('Triage spend cap (USD per pass)')).toHaveValue(0.1)
    fireEvent.click(screen.getByRole('button', { name: 'Save AI provider' }))
    await waitFor(() => expect(saveProviderSettings).toHaveBeenCalledWith(expect.objectContaining({
        provider_backend: 'codex', requirements_backend: '', triage_backend: 'openrouter-native',
        requirements_call_cap: '', triage_limit: '300', triage_spend_cap_usd: '0.1' })))
})

it('a stored row is shown as stored: no initial caps, the key status only, an unvalidated label linking to EVALUATION', async () => {
    jest.mocked(getProviderSettings).mockResolvedValue(loaded({ settings: STORED,
        keys: [{ name: 'api', updated_at: '2026-12-01T10:00:00.000Z' }] }) as any)
    render(<ProviderSettings />)
    expect(await screen.findByLabelText('Requirements stage call cap')).toHaveValue(null)
    expect(screen.getByLabelText('Triage limit (postings per pass)')).toHaveValue(50)
    const api = screen.getByRole('group', { name: 'api key' })
    expect(within(api).getByText(/set 2026-12-01/)).toBeInTheDocument()
    expect(within(api).getByLabelText('New api key')).toHaveValue('')
    expect(within(screen.getByRole('group', { name: 'openrouter key' })).getByText('not set')).toBeInTheDocument()
    expect(screen.getAllByRole('link', { name: 'unvalidated' })[0]).toHaveAttribute('href', expect.stringContaining('docs/EVALUATION.md'))
})

it('a key is written, never read back: set sends the typed value once, then the field empties', async () => {
    jest.mocked(getProviderSettings).mockResolvedValue(loaded({ settings: STORED,
        keys: [{ name: 'openrouter', updated_at: '2026-12-01T10:00:00.000Z' }] }) as any)
    render(<ProviderSettings />)
    const api = await screen.findByRole('group', { name: 'api key' })
    fireEvent.change(within(api).getByLabelText('New api key'), { target: { value: 'sk-typed' } })
    fireEvent.click(within(api).getByRole('button', { name: 'Set' }))
    await waitFor(() => expect(setProviderKey).toHaveBeenCalledWith('api', 'sk-typed'))
    await waitFor(() => expect(within(api).getByLabelText('New api key')).toHaveValue(''))
    jest.spyOn(window, 'confirm').mockReturnValue(true)
    fireEvent.click(within(screen.getByRole('group', { name: 'openrouter key' })).getByRole('button', { name: 'Clear' }))
    await waitFor(() => expect(clearProviderKey).toHaveBeenCalledWith('openrouter'))
})

it('a container worker is not offered the subscription CLIs', async () => {
    jest.mocked(getProviderSettings).mockResolvedValue(loaded({ settings: STORED, lastPass: { started_at: 'x', container: true,
        requirements: { backend: 'api', model: 'm-1' }, triage: { backend: 'openrouter-native' }, sources: { provider: 'db' } } }) as any)
    render(<ProviderSettings />)
    await screen.findByLabelText('Default provider')
    expect(options('Default provider')).toEqual(['', 'ollama', 'api'])
    expect(screen.getByText(/http:\/\/host\.docker\.internal:11434/)).toBeInTheDocument()
})

it('before the first pass the compose worker profile hides them; a saved one stays, marked', async () => {
    jest.mocked(getProviderSettings).mockResolvedValue(loaded({ settings: { ...STORED, provider_backend: 'codex' },
        composeWorker: true }) as any)
    render(<ProviderSettings />)
    const select = await screen.findByLabelText('Default provider')
    expect(options('Default provider')).toEqual(['', 'ollama', 'codex', 'api'])
    expect(within(select).getByRole('option', { name: 'codex (native deploy only)' })).toBeInTheDocument()
    expect(options('Requirements stage provider')).toEqual(['', 'ollama', 'api'])
})

it('a pass row without the container key is unknown, so the compose profile decides', async () => {
    jest.mocked(getProviderSettings).mockResolvedValue(loaded({ settings: STORED, composeWorker: true,
        lastPass: { started_at: 'x', container: null, requirements: null, triage: null, sources: null } }) as any)
    render(<ProviderSettings />)
    await screen.findByLabelText('Default provider')
    expect(options('Default provider')).toEqual(['', 'ollama', 'api'])
})

it('a native pass outranks the compose profile', async () => {
    jest.mocked(getProviderSettings).mockResolvedValue(loaded({ settings: STORED, composeWorker: true,
        lastPass: { started_at: 'x', container: false, requirements: null, triage: null, sources: null } }) as any)
    render(<ProviderSettings />)
    await screen.findByLabelText('Default provider')
    expect(options('Default provider')).toEqual(['', 'ollama', 'codex', 'claude-code', 'api'])
})

it('test connection asks the worker and shows each stage, a wrong key as provider_auth', async () => {
    jest.useFakeTimers()
    try {
        jest.mocked(getProviderSettings).mockResolvedValue(loaded({ settings: STORED }) as any)
        jest.mocked(requestConnectionTest).mockResolvedValue({ id: 3 })
        jest.mocked(getConnectionTest).mockResolvedValueOnce({ finished: false, claimed: false, results: null })
            // Claimed, the provider calls still running: not a lost result.
            .mockResolvedValueOnce({ finished: false, claimed: true, results: null })
            .mockResolvedValueOnce({ finished: true, claimed: true, results: [
                { stage: 'requirements', backend: 'api', model: 'm-1', ok: false, category: 'provider_auth', setting: null },
                { stage: 'triage', backend: 'openrouter-native', model: null, ok: true, category: null, setting: null }] })
        render(<ProviderSettings />)
        fireEvent.click(await screen.findByRole('button', { name: 'Test connection' }))
        await act(async () => { await jest.advanceTimersByTimeAsync(4000) })
        expect(getConnectionTest).toHaveBeenCalledTimes(2)
        expect(screen.getByRole('button', { name: 'Testing...' })).toBeDisabled()
        expect(screen.queryByText(/recorded no result/)).toBeNull()
        await act(async () => { await jest.advanceTimersByTimeAsync(2000) })
        expect(await screen.findByText(/requirements: api m-1: provider_auth/)).toBeInTheDocument()
        expect(screen.getByText(/triage: openrouter-native: ok/)).toBeInTheDocument()
        expect(getConnectionTest).toHaveBeenCalledWith(3)
    } finally {
        jest.useRealTimers()
    }
})

it.each([
    ['claimed but never answered reads as lost', true, /recorded no result within two minutes/, /No answer from the worker/],
    ['never claimed reads as no answer', false, /No answer from the worker within two minutes/, /recorded no result/],
])('a test %s, after the two-minute wait and not before', async (_name, claimed, shown, absent) => {
    jest.useFakeTimers()
    try {
        jest.mocked(getProviderSettings).mockResolvedValue(loaded({ settings: STORED }) as any)
        jest.mocked(requestConnectionTest).mockResolvedValue({ id: 3 })
        jest.mocked(getConnectionTest).mockResolvedValue({ finished: false, claimed, results: null })
        render(<ProviderSettings />)
        fireEvent.click(await screen.findByRole('button', { name: 'Test connection' }))
        await act(async () => { await jest.advanceTimersByTimeAsync(118_000) })
        expect(screen.getByRole('button', { name: 'Testing...' })).toBeDisabled()
        expect(screen.queryByText(shown)).toBeNull()
        await act(async () => { await jest.advanceTimersByTimeAsync(2000) })
        expect(screen.getByText(shown)).toBeInTheDocument()
        expect(screen.queryByText(absent)).toBeNull()
        expect(screen.getByRole('button', { name: 'Test connection' })).toBeEnabled()
    } finally {
        jest.useRealTimers()
    }
})
