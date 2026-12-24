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

const STORED = { provider_backend: 'api', provider_model: 'm-1', provider_base_url: 'https://llm.example/v1', provider_effort: null,
    triage_limit: 50, triage_spend_cap_usd: null }
const loaded = (over: object = {}) => ({ settings: null, keys: [], lastPass: null, container: false, ...over })
const options = (label: string) => Array.from((screen.getByLabelText(label) as HTMLSelectElement).options).map((o) => o.value)

const listModels = (models: object[] | null) => { global.fetch = jest.fn(async () => ({ json: async () => ({ models }) })) as any }
// A name typed in full and left in the field.
const typeModel = (value: string) => { const m = screen.getByLabelText('Model'); fireEvent.change(m, { target: { value } }); fireEvent.blur(m) }

beforeEach(() => {
    jest.clearAllMocks()
    jest.mocked(saveProviderSettings).mockResolvedValue({ success: true, data: { unchanged: false, keyCleared: false } } as any)
    jest.mocked(setProviderKey).mockResolvedValue({ success: true })
    listModels(null)
    jest.mocked(clearProviderKey).mockResolvedValue({ success: true })
})

it('a new install picks one provider: no none, no provider per stage, and no key field until one needs it', async () => {
    jest.mocked(getProviderSettings).mockResolvedValue(loaded() as any)
    render(<ProviderSettings />)
    expect(await screen.findByLabelText('Postings read per run')).toHaveValue(300)
    expect(options('Provider')).toEqual(['', 'openrouter', 'api', 'codex', 'claude-code', 'ollama'])
    expect(screen.getAllByRole('combobox')).toHaveLength(1)
    expect(screen.queryByRole('group', { name: /key$/ })).toBeNull()
    // Without a provider the save is refused before it reaches the server.
    fireEvent.click(screen.getByRole('button', { name: 'Save AI provider' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/^provider:/)))
    expect(saveProviderSettings).not.toHaveBeenCalled()
})

it('the key field and the spend cap follow the chosen provider; a cleared limit saves no limit', async () => {
    jest.mocked(getProviderSettings).mockResolvedValue(loaded() as any)
    render(<ProviderSettings />)
    fireEvent.change(await screen.findByLabelText('Provider'), { target: { value: 'codex' } })
    expect(screen.queryByRole('group', { name: /key$/ })).toBeNull()
    expect(screen.queryByLabelText('Spend cap (USD per run)')).toBeNull()
    expect(screen.queryByRole('link')).toBeNull()       // measured: nothing to warn of
    fireEvent.change(screen.getByLabelText('Provider'), { target: { value: 'openrouter' } })
    expect(screen.getByRole('group', { name: 'openrouter key' })).toBeInTheDocument()
    expect(screen.getByLabelText('Spend cap (USD per run)')).toHaveValue(0.1)
    fireEvent.change(screen.getByLabelText('Postings read per run'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save AI provider' }))
    await waitFor(() => expect(saveProviderSettings).toHaveBeenCalledWith(expect.objectContaining({
        provider_backend: 'openrouter-native', triage_limit: '', triage_spend_cap_usd: '0.1' })))
})

it('OpenRouter and the CLIs let the user pick a model, or type one, and the CLIs an effort', async () => {
    jest.mocked(getProviderSettings).mockResolvedValue(loaded() as any)
    render(<ProviderSettings />)
    const provider = await screen.findByLabelText('Provider')
    const pick = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
    const saved = async (row: object) => {
        fireEvent.click(screen.getByRole('button', { name: 'Save AI provider' }))
        await waitFor(() => expect(saveProviderSettings).toHaveBeenLastCalledWith(expect.objectContaining(row)))
    }
    fireEvent.change(provider, { target: { value: 'openrouter' } })
    expect(screen.getByLabelText('Model')).toHaveValue('typesafe/jev-1.13')
    expect(screen.queryByLabelText('Effort')).toBeNull()
    typeModel('openai/gpt-6-luna')
    // Another model there reports no cost to cap, and keeps the same key.
    expect(screen.queryByLabelText('Spend cap (USD per run)')).toBeNull()
    expect(screen.getByRole('group', { name: 'openrouter key' })).toBeInTheDocument()
    await saved({ provider_backend: 'api', provider_model: 'openai/gpt-6-luna', provider_base_url: 'https://openrouter.ai/api/v1', triage_spend_cap_usd: '' })
})

it('OpenRouter models are its own list: searched, chosen by mouse or keyboard, with the price; a typed name not in it is said', async () => {
    listModels([
        { id: 'typesafe/jev-1.13', name: 'Jev', input: 0.042, output: 0 }, { id: 'openai/gpt-6-luna', name: 'GPT-6 Luna', input: 0.1, output: 0.5 },
        { id: 'new-lab/brand-new', name: 'New Lab: Brand New', input: 2, output: 10 }])
    jest.mocked(getProviderSettings).mockResolvedValue(loaded() as any)
    render(<ProviderSettings />)
    fireEvent.change(await screen.findByLabelText('Provider'), { target: { value: 'openrouter' } })
    expect(await screen.findByText('Roughly $0.013 to read 100 postings.')).toBeInTheDocument()
    const model = screen.getByLabelText('Model')
    const names = () => screen.getAllByRole('option').filter((o) => o.closest('#p-model-list')).map((o) => o.textContent)
    fireEvent.focus(model)
    // Opened to look: all of them, not only what matches the stored name.
    expect(names()).toEqual(['typesafe/jev-1.13recommended$0.042 in, $0.00 out', 'openai/gpt-6-lunameasured$0.10 in, $0.50 out', 'new-lab/brand-new$2.00 in, $10.00 out'])
    fireEvent.change(model, { target: { value: 'lab brand' } })
    expect(names()).toHaveLength(1)
    fireEvent.keyDown(model, { key: 'ArrowDown' })
    fireEvent.keyDown(model, { key: 'Enter' })
    expect(model).toHaveValue('new-lab/brand-new')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(screen.getByText(/^Roughly \$0.60 to read 100 postings. What it writes is extra/)).toBeInTheDocument()
    fireEvent.click(model)
    fireEvent.click(screen.getByText('openai/gpt-6-luna'))
    expect(model).toHaveValue('openai/gpt-6-luna')
    typeModel('some/unknown')
    expect(screen.getByText(/^Not in this list/)).toBeInTheDocument()
})

it('a search is never saved as the model: what is no whole name puts the stored one back, cap included', async () => {
    jest.mocked(getProviderSettings).mockResolvedValue(loaded({ settings: { ...STORED, provider_backend: 'openrouter-native',
        provider_model: null, provider_base_url: null, triage_spend_cap_usd: 0.5 } }) as any)
    render(<ProviderSettings />)
    const model = await screen.findByLabelText('Model')
    for (const search of ['gpt', 'openai/gpt']) for (const end of [() => fireEvent.keyDown(model, { key: 'Enter' }), () => fireEvent.keyDown(model, { key: 'Escape' }), () => fireEvent.blur(model)]) {
        fireEvent.focus(model)
        fireEvent.change(model, { target: { value: search } }) // more than one match
        end()
        fireEvent.blur(model)
        expect(model).toHaveValue('typesafe/jev-1.13')
    }
    fireEvent.click(screen.getByRole('button', { name: 'Save AI provider' }))
    await waitFor(() => expect(saveProviderSettings).toHaveBeenCalledWith(expect.objectContaining({ provider_backend: 'openrouter-native', triage_spend_cap_usd: '0.5' })))
    fireEvent.change(model, { target: { value: 'haiku' } })
    fireEvent.keyDown(model, { key: 'Enter' }) // the only match
    expect(model).toHaveValue('anthropic/claude-haiku-5.5')
    // Saved with the field still in focus, as a tap on a phone can: the typed name counts.
    act(() => model.focus())
    fireEvent.change(model, { target: { value: 'some/unlisted' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save AI provider' }))
    await waitFor(() => expect(saveProviderSettings).toHaveBeenLastCalledWith(expect.objectContaining({ provider_backend: 'api', provider_model: 'some/unlisted', triage_spend_cap_usd: '' })))
})

it('a CLI takes a listed or a typed model and its own efforts; another provider starts afresh', async () => {
    jest.mocked(getProviderSettings).mockResolvedValue(loaded({ settings: { ...STORED, provider_backend: 'claude-code',
        provider_model: 'my-model', provider_base_url: null, provider_effort: 'high' } }) as any)
    render(<ProviderSettings />)
    // A stored model outside the list is shown as typed.
    expect(await screen.findByLabelText('Model name')).toHaveValue('my-model')
    expect(screen.getByLabelText('Effort')).toHaveValue('high')
    expect(options('Effort')).not.toContain('none')
    fireEvent.change(screen.getByLabelText('Provider'), { target: { value: 'codex' } })
    expect([screen.getByLabelText('Model'), screen.getByLabelText('Effort')].map((x) => (x as HTMLSelectElement).value)).toEqual(['', ''])
    expect(options('Effort')).toContain('none')
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'other' } })
    fireEvent.change(screen.getByLabelText('Model name'), { target: { value: 'gpt-7' } })
    fireEvent.change(screen.getByLabelText('Effort'), { target: { value: 'low' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save AI provider' }))
    await waitFor(() => expect(saveProviderSettings).toHaveBeenCalledWith(expect.objectContaining({
        provider_backend: 'codex', provider_model: 'gpt-7', provider_effort: 'low', provider_base_url: '' })))
})

it('JEV typed under api at the OpenRouter URL is saved as JEV, with its spend cap', async () => {
    jest.mocked(getProviderSettings).mockResolvedValue(loaded({ settings: { ...STORED, provider_backend: 'api',
        provider_model: 'm', provider_base_url: 'https://llm.example/v1', triage_spend_cap_usd: null } }) as any)
    render(<ProviderSettings />)
    fireEvent.change(await screen.findByLabelText('Model'), { target: { value: 'typesafe/jev-1.13' } })
    fireEvent.change(screen.getByLabelText('Base URL'), { target: { value: 'https://openrouter.ai/api/v1' } })
    expect(screen.getByLabelText('Spend cap (USD per run)')).toHaveValue(0.1)
    fireEvent.click(screen.getByRole('button', { name: 'Save AI provider' }))
    await waitFor(() => expect(saveProviderSettings).toHaveBeenCalledWith(expect.objectContaining({
        provider_backend: 'openrouter-native', provider_model: '' })))
})

it('a stored api row that names JEV at the OpenRouter URL loads as JEV with the initial spend cap', async () => {
    jest.mocked(getProviderSettings).mockResolvedValue(loaded({ settings: { ...STORED, provider_backend: 'api',
        provider_model: 'typesafe/jev-1.13', provider_base_url: 'https://openrouter.ai/api/v1', triage_spend_cap_usd: null } }) as any)
    render(<ProviderSettings />)
    expect(await screen.findByLabelText('Model')).toHaveValue('typesafe/jev-1.13')
    expect(screen.getByLabelText('Spend cap (USD per run)')).toHaveValue(0.1)
})

it('a typed model name can be cleared and pass through a listed one while it is edited', async () => {
    jest.mocked(getProviderSettings).mockResolvedValue(loaded({ settings: { ...STORED, provider_backend: 'codex',
        provider_model: 'gpt-7', provider_base_url: null, triage_spend_cap_usd: null } }) as any)
    render(<ProviderSettings />)
    for (const value of ['', 'gpt-6-luna', 'gpt-6-luna-x']) {
        fireEvent.change(await screen.findByLabelText('Model name'), { target: { value } })
        expect(screen.getByLabelText('Model name')).toHaveValue(value)
    }
    fireEvent.change(screen.getByLabelText('Model name'), { target: { value: '' } })
    expect(screen.getByLabelText('Model name')).toHaveAttribute('placeholder', 'empty: gpt-5.6-luna (default)')
})

it('a stored JEV with no spend cap keeps none after a look at another model', async () => {
    jest.mocked(getProviderSettings).mockResolvedValue(loaded({ settings: { ...STORED, provider_backend: 'openrouter-native',
        provider_model: null, provider_base_url: null, provider_effort: null, triage_spend_cap_usd: null } }) as any)
    render(<ProviderSettings />)
    await screen.findByLabelText('Model')
    typeModel('openai/gpt-6-luna')
    typeModel('typesafe/jev-1.13')
    expect(screen.getByLabelText('Spend cap (USD per run)')).toHaveValue(null)
})

it('the local default model is marked not recommended, linking to EVALUATION', async () => {
    jest.mocked(getProviderSettings).mockResolvedValue(loaded() as any)
    render(<ProviderSettings />)
    fireEvent.change(await screen.findByLabelText('Provider'), { target: { value: 'ollama' } })
    expect(screen.getByRole('link', { name: 'not recommended' })).toHaveAttribute('href', expect.stringContaining('docs/EVALUATION.md'))
})

it('a stored row is shown as stored: its own limit, the key status only, an unvalidated label', async () => {
    jest.mocked(getProviderSettings).mockResolvedValue(loaded({ settings: STORED,
        keys: [{ name: 'api', updated_at: '2026-12-01T10:00:00.000Z' }] }) as any)
    render(<ProviderSettings />)
    expect(await screen.findByLabelText('Postings read per run')).toHaveValue(50)
    const api = screen.getByRole('group', { name: 'api key' })
    expect(within(api).getByText(/set 2026-12-01/)).toBeInTheDocument()
    expect(within(api).getByText('Sent only to https://llm.example/v1.')).toBeInTheDocument()
    expect(within(api).getByLabelText('New api key')).toHaveValue('')
    expect(screen.queryByRole('group', { name: 'openrouter key' })).toBeNull()
    expect(screen.getByRole('link', { name: 'unvalidated' })).toBeInTheDocument()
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
    jest.mocked(getProviderSettings).mockResolvedValue(loaded({ settings: STORED, container: true, lastPass: { started_at: 'x',
        triage: { backend: 'api', model: 'm-1' } } }) as any)
    render(<ProviderSettings />)
    await screen.findByLabelText('Provider')
    expect(options('Provider')).toEqual(['', 'openrouter', 'api', 'ollama'])
    fireEvent.change(screen.getByLabelText('Provider'), { target: { value: 'ollama' } })
    expect(screen.getByText(/http:\/\/host\.docker\.internal:11434/)).toBeInTheDocument()
})

it('a saved subscription CLI stays for a container worker, marked', async () => {
    jest.mocked(getProviderSettings).mockResolvedValue(loaded({ settings: { ...STORED, provider_backend: 'codex' },
        container: true }) as any)
    render(<ProviderSettings />)
    const select = await screen.findByLabelText('Provider')
    expect(options('Provider')).toEqual(['', 'openrouter', 'api', 'codex', 'ollama'])
    expect(within(select).getByRole('option', { name: 'codex (native deploy only)' })).toBeInTheDocument()
})

it('test connection asks the worker and shows its answer, a wrong key as provider_auth', async () => {
    jest.useFakeTimers()
    try {
        jest.mocked(getProviderSettings).mockResolvedValue(loaded({ settings: STORED }) as any)
        jest.mocked(requestConnectionTest).mockResolvedValue({ id: 3 })
        jest.mocked(getConnectionTest).mockResolvedValueOnce({ finished: false, claimed: false, result: null })
            // Claimed, the provider call still running: not a lost result.
            .mockResolvedValueOnce({ finished: false, claimed: true, result: null })
            .mockResolvedValueOnce({ finished: true, claimed: true, result:
                { backend: 'api', model: 'm-1', ok: false, category: 'provider_auth', setting: null } })
        render(<ProviderSettings />)
        fireEvent.click(await screen.findByRole('button', { name: 'Test connection' }))
        await act(async () => { await jest.advanceTimersByTimeAsync(4000) })
        expect(getConnectionTest).toHaveBeenCalledTimes(2)
        expect(screen.getByRole('button', { name: 'Testing...' })).toBeDisabled()
        expect(screen.queryByText(/recorded no result/)).toBeNull()
        await act(async () => { await jest.advanceTimersByTimeAsync(2000) })
        expect(await screen.findByText('api m-1: provider_auth')).toBeInTheDocument()
        expect(getConnectionTest).toHaveBeenCalledWith(3)
    } finally {
        jest.useRealTimers()
    }
})

it.each([
    ['claimed but never answered reads as lost', true, /recorded no result within two minutes/, /No answer from the worker/, false],
    ['never claimed reads as no answer', false, /No answer from the worker within two minutes/, /recorded no result|docker/, false],
    ['never claimed by a container worker gives its command', false, /No answer from the worker within two minutes/, /python3/, true],
])('a test %s, after the two-minute wait and not before', async (_name, claimed, shown, absent, container) => {
    jest.useFakeTimers()
    try {
        jest.mocked(getProviderSettings).mockResolvedValue(loaded({ settings: STORED, container }) as any)
        jest.mocked(requestConnectionTest).mockResolvedValue({ id: 3 })
        jest.mocked(getConnectionTest).mockResolvedValue({ finished: false, claimed, result: null })
        render(<ProviderSettings />)
        fireEvent.click(await screen.findByRole('button', { name: 'Test connection' }))
        await act(async () => { await jest.advanceTimersByTimeAsync(118_000) })
        expect(screen.getByRole('button', { name: 'Testing...' })).toBeDisabled()
        expect(screen.queryByText(shown)).toBeNull()
        await act(async () => { await jest.advanceTimersByTimeAsync(2000) })
        expect(screen.getByText(shown)).toBeInTheDocument()
        expect(screen.queryByText(absent)).toBeNull()
        if (!claimed) expect(screen.getByText(container ? 'docker compose run --rm worker --test-connection'
            : 'python3 -m ats_worker.run --test-connection')).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Test connection' })).toBeEnabled()
    } finally {
        jest.useRealTimers()
    }
})
