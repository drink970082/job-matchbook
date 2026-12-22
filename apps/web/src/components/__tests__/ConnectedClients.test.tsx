import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { AiClientSettings } from '@/components/AiClientSettings'
import { createClientKey, getConnectedClients, revokeClientKey, type ConnectedClient } from '@/lib/client-key-actions'
import { getMcpTemplates, mcpUrl } from '@/lib/mcp/templates'
import { toast } from 'sonner'

jest.mock('sonner', () => ({ toast: { error: jest.fn(), success: jest.fn() } }))
jest.mock('@/lib/client-key-actions')

const KEY = `ats_${'k'.repeat(43)}`
const row = (over: Partial<ConnectedClient>): ConnectedClient => ({ kind: 'key', id: 1, name: 'Laptop', scope: 'read_write',
    created_at: '2026-12-01T15:00:00.000Z', last_used_at: null, revoked_at: null, ...over })

beforeEach(() => {
    jest.resetAllMocks()
    jest.mocked(getConnectedClients).mockResolvedValue([])
    jest.mocked(createClientKey).mockResolvedValue({ success: true, key: KEY })
    jest.mocked(revokeClientKey).mockResolvedValue({ success: true })
})

async function create() {
    const view = render(<AiClientSettings templates={getMcpTemplates()} url={mcpUrl()} />)
    await screen.findByText('No key yet, so no client can connect.')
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
    // The key alone, and the five clients.
    expect(shown.textContent!.split(KEY)).toHaveLength(7)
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
