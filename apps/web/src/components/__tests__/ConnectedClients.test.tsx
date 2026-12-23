import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { AiClientSettings } from '@/components/AiClientSettings'
import { createClientKey, getConnectedClients, revokeClientKey, revokeGrant, type ConnectedClient } from '@/lib/client-key-actions'
import { checkPublicUrl, createConnectCode, getPublicUrl, setPublicUrl } from '@/lib/public-url-actions'
import { getMcpTemplates, mcpUrl } from '@/lib/mcp/templates'
import { toast } from 'sonner'

jest.mock('sonner', () => ({ toast: { error: jest.fn(), success: jest.fn() } }))
jest.mock('@/lib/client-key-actions')
jest.mock('@/lib/public-url-actions')

const KEY = `ats_${'k'.repeat(43)}`
const row = (over: Partial<ConnectedClient>): ConnectedClient => ({ kind: 'key', id: 1, name: 'Laptop', scope: 'read_write', redirect_host: null, inactive: null,
    created_at: '2026-12-01T15:00:00.000Z', last_used_at: null, revoked_at: null, ...over })

beforeEach(() => {
    jest.resetAllMocks()
    jest.mocked(getConnectedClients).mockResolvedValue([])
    jest.mocked(createClientKey).mockResolvedValue({ success: true, key: KEY })
    jest.mocked(revokeClientKey).mockResolvedValue({ success: true })
    jest.mocked(revokeGrant).mockResolvedValue({ success: true })
    jest.mocked(getPublicUrl).mockResolvedValue(null)
})

async function create() {
    const view = render(<AiClientSettings templates={getMcpTemplates()} url={mcpUrl()} />)
    await screen.findByText('No key or grant yet, so no client can connect.')
    fireEvent.change(screen.getByLabelText('Name of the new key'), { target: { value: 'Laptop' } })
    fireEvent.change(screen.getByLabelText('It may'), { target: { value: 'read' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create key' }))
    await screen.findByRole('region', { name: 'New key' })
    return view
}

it('a new key shows once, inside the text of each client, and is gone once hidden', async () => {
    const { container } = await create()
    expect(createClientKey).toHaveBeenCalledWith('Laptop', 'read')
    const shown = screen.getByRole('region', { name: 'New key' })
    for (const text of [`Bearer ${KEY}"`, `ATS_MCP_KEY="${KEY}"`, `printf 'Bearer %s' '${KEY}'`]) expect(shown).toHaveTextContent(text, { normalizeWhitespace: false })
    // The key alone, and the six clients.
    expect(shown.textContent!.split(KEY)).toHaveLength(8)
    expect(shown).toHaveTextContent('<public URL>/mcp') // none set yet
    expect(shown).not.toHaveTextContent('<key>')
    fireEvent.click(within(shown).getByRole('button', { name: 'Done, hide the key' }))
    expect(container).not.toHaveTextContent(KEY)
})

it('a page the browser keeps in memory does not keep the key', async () => {
    const { container } = await create()
    // Gone at once, in the event itself: the browser freezes the page right after it.
    let during = ''
    window.addEventListener('pagehide', () => { during = container.textContent ?? '' }, { once: true })
    window.dispatchEvent(new Event('pagehide'))
    expect(container).not.toHaveTextContent(KEY)
    expect(during).not.toContain(KEY)
})

it('a refused creation shows why and no key', async () => {
    jest.mocked(createClientKey).mockResolvedValue({ success: false, error: 'only from localhost' })
    render(<AiClientSettings templates={getMcpTemplates()} url={mcpUrl()} />)
    fireEvent.change(await screen.findByLabelText('Name of the new key'), { target: { value: 'Laptop' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create key' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('only from localhost'))
    expect(screen.queryByRole('region', { name: 'New key' })).toBeNull()
})

it('lists what can connect; only a live key of the web has Revoke, after a confirm', async () => {
    jest.mocked(getConnectedClients).mockResolvedValue([
        row({ kind: 'env', id: null, name: 'ATS_API_KEY_READ', scope: 'read', created_at: null }),
        row({ last_used_at: '2026-12-02T15:00:00.000Z' }),
        row({ id: 2, name: 'Old', revoked_at: '2026-12-03T15:00:00.000Z' })])
    render(<AiClientSettings templates={getMcpTemplates()} url={mcpUrl()} />)
    const line = async (name: string) => (await screen.findByText(name)).closest('tr')!
    expect(await line('ATS_API_KEY_READ')).toHaveTextContent('Key from .envRead onlynot recordedRemove it in .env')
    expect(await line('Laptop')).toHaveTextContent('12/2/2026')
    expect(await line('Old')).toHaveTextContent(/never.*Revoked 12\/3\/2026/)
    expect(screen.getAllByRole('button', { name: /^Revoke/ })).toHaveLength(1)
    const confirm = jest.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    fireEvent.click(screen.getByRole('button', { name: 'Revoke Laptop' }))
    expect(revokeClientKey).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Revoke Laptop' }))
    await waitFor(() => expect(revokeClientKey).toHaveBeenCalledWith(1))
    await waitFor(() => expect(getConnectedClients).toHaveBeenCalledTimes(2))
    confirm.mockRestore()
})

it('a grant is listed by its client and redirect host, and revoked as a grant', async () => {
    jest.mocked(getConnectedClients).mockResolvedValue([
        row({ kind: 'grant', id: 3, name: 'Claude', redirect_host: 'claude.ai' }),
        row({ kind: 'grant', id: 4, name: 'Old one', redirect_host: 'chatgpt.com', scope: 'read', inactive: 'other_url' }),
        row({ kind: 'grant', id: 5, name: 'Unset one', redirect_host: 'chatgpt.com', inactive: 'no_url' }),
        // A key and a grant can share an id: each is its own row.
        row({ kind: 'key', id: 3, name: 'Key three' })])
    render(<AiClientSettings templates={getMcpTemplates()} url={mcpUrl()} />)
    const line = (await screen.findByText(/^Claude via/)).closest('tr')!
    expect(line).toHaveTextContent('Claude via claude.aiSign-inRead and write')
    expect((await screen.findByText(/^Old one/)).closest('tr')!).toHaveTextContent('Sign-in, inactive while the public URL differs')
    expect((await screen.findByText(/^Unset one/)).closest('tr')!).toHaveTextContent('Sign-in, inactive: the public URL is not set')
    expect(screen.getByText('Key three').closest('tr')).toHaveTextContent('Key')
    expect(screen.getAllByRole('row')).toHaveLength(5)
    const confirm = jest.spyOn(window, 'confirm').mockReturnValue(true)
    fireEvent.click(screen.getByRole('button', { name: 'Revoke Claude' }))
    await waitFor(() => expect(revokeGrant).toHaveBeenCalledWith(3))
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('(claude.ai)'))
    expect(revokeClientKey).not.toHaveBeenCalled()
    confirm.mockRestore()
})

it('saving the public URL checks it, fills it into the claude.ai text, and clearing it takes it out', async () => {
    jest.mocked(setPublicUrl).mockResolvedValueOnce({ success: true, url: 'https://box.example.ts.net/ats' })
        .mockResolvedValueOnce({ success: true, url: null })
    jest.mocked(checkPublicUrl).mockResolvedValue({ success: true, result: { ok: false, note: 'This check runs from this machine', lines: [
        { what: 'Protected resource metadata', ok: true, detail: 'reachable' },
        { what: 'MCP endpoint', ok: false, detail: 'answered 404' }] } })
    await create()
    fireEvent.change(screen.getByLabelText('Public URL'), { target: { value: 'https://box.example.ts.net/ats/' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    const check = await screen.findByRole('list', { name: 'Check of the public URL' })
    expect(setPublicUrl).toHaveBeenCalledWith('https://box.example.ts.net/ats/')
    expect(check).toHaveTextContent('ok: Protected resource metadata, reachablefailed: MCP endpoint, answered 404')
    expect(screen.getByText('This check runs from this machine')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'New key' })).toHaveTextContent('https://box.example.ts.net/ats/mcp')
    expect(screen.getByLabelText('Public URL')).toHaveValue('https://box.example.ts.net/ats')
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull())
    expect(setPublicUrl).toHaveBeenLastCalledWith('')
    expect(screen.queryByRole('list', { name: 'Check of the public URL' })).toBeNull()
    expect(screen.getByRole('region', { name: 'New key' })).toHaveTextContent('<public URL>/mcp')
})

it('a refused public URL says why and keeps what was typed', async () => {
    jest.mocked(setPublicUrl).mockResolvedValue({ success: false, error: 'Hosted AI clients reach port 443 only: leave the port out' })
    render(<AiClientSettings templates={getMcpTemplates()} url={mcpUrl()} />)
    fireEvent.change(await screen.findByLabelText('Public URL'), { target: { value: 'https://box.example.ts.net:8443' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Hosted AI clients reach port 443 only: leave the port out'))
    expect(checkPublicUrl).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Public URL')).toHaveValue('https://box.example.ts.net:8443')
})

it('with a public URL, makes a connect code and shows it once with the server URL; a refusal says why', async () => {
    jest.mocked(getPublicUrl).mockResolvedValue('https://box.example.ts.net')
    jest.mocked(createConnectCode).mockResolvedValueOnce({ success: false, error: 'A connect code is made only from a page opened at localhost' })
        .mockResolvedValueOnce({ success: true, code: 'AB12-CD34', expires_at: '2026-12-22T10:10:00.000Z', server_url: 'https://box.example.ts.net/mcp' })
    render(<AiClientSettings templates={getMcpTemplates()} url={mcpUrl()} />)
    const section = await screen.findByRole('region', { name: 'Connect a hosted AI client' })
    fireEvent.click(within(section).getByRole('button', { name: 'Make a connect code' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('A connect code is made only from a page opened at localhost'))
    expect(within(section).queryByText('AB12-CD34')).toBeNull()
    fireEvent.click(within(section).getByRole('button', { name: 'Make a connect code' }))
    expect(await within(section).findByText('AB12-CD34')).toBeInTheDocument()
    expect(section).toHaveTextContent('for https://box.example.ts.net/mcp')
})

it('with no public URL there is no connect code to make', async () => {
    render(<AiClientSettings templates={getMcpTemplates()} url={mcpUrl()} />)
    await screen.findByLabelText('Public URL')
    expect(screen.queryByRole('region', { name: 'Connect a hosted AI client' })).toBeNull()
})
