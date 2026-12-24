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
const YESTERDAY = new Date(Date.now() - 30 * 3_600_000).toISOString()
const row = (over: Partial<ConnectedClient>): ConnectedClient => ({ kind: 'key', id: 1, name: 'Laptop', scope: 'read_write', redirect_host: null, inactive: null,
    created_at: YESTERDAY, last_used_at: null, revoked_at: null, ...over })
const URL_SET = 'https://box.example.ts.net'

const OK = { success: true as const, result: { ok: true, note: 'This check runs from this machine', lines: [{ what: 'MCP endpoint', ok: true, detail: 'reachable' }] } }
const DOWN = { success: true as const, result: { ok: false, note: '', lines: [{ what: 'MCP endpoint', ok: false, detail: 'answered 404' }] } }

beforeEach(() => {
    jest.resetAllMocks()
    jest.mocked(checkPublicUrl).mockResolvedValue(OK)
    jest.mocked(getConnectedClients).mockResolvedValue([])
    jest.mocked(createClientKey).mockResolvedValue({ success: true, id: 2, key: KEY })
    jest.mocked(revokeClientKey).mockResolvedValue({ success: true })
    jest.mocked(revokeGrant).mockResolvedValue({ success: true })
    jest.mocked(getPublicUrl).mockResolvedValue(null)
})
afterEach(() => jest.useRealTimers())

async function pick(name: string) {
    const view = render(<AiClientSettings templates={getMcpTemplates()} url={mcpUrl()} />)
    await screen.findByText('None yet.')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
    return view
}
const click = (name: string | RegExp) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })

it.each([
    ['Claude Code', 'command', `claude mcp add --scope user --transport http ats http://127.0.0.1:3001/mcp \\\n  --header "Authorization: Bearer ${KEY}"`],
    ['Codex', 'command', `export ATS_MCP_KEY="${KEY}"`],
    ['Antigravity CLI', 'command', `agy mcp add --type http -H "Authorization: Bearer ${KEY}" ats http://127.0.0.1:3001/mcp`],
    ['Claude Desktop', 'config', `"ATS_MCP_AUTH": "Bearer ${KEY}"`],
])('one button makes the %s %s, its key filled in, and shows no other client', async (name, what, text) => {
    await pick(name)
    await click(`Create the ${what} for ${name}`)
    expect(createClientKey).toHaveBeenCalledWith(name, 'read_write')
    const steps = screen.getByRole('list', { name: `Connect ${name}` })
    expect(steps).toHaveTextContent(text, { normalizeWhitespace: false })
    expect(steps).not.toHaveTextContent('<key>')
    expect(steps.textContent!.split(KEY)).toHaveLength(2)
    expect(screen.getAllByRole('list', { name: /^Connect / })).toHaveLength(1)
})

it('another client gets the address and the header; read only is asked for', async () => {
    await pick('Another client')
    fireEvent.click(screen.getByLabelText(/^Read only/))
    await click('Create a key')
    expect(createClientKey).toHaveBeenCalledWith('Another client', 'read')
    const steps = screen.getByRole('list', { name: 'Connect Another client' })
    expect(steps).toHaveTextContent('http://127.0.0.1:3001/mcp')
    expect(steps).toHaveTextContent(`Authorization: Bearer ${KEY}`)
})

it('says when the client has connected: the new key was used', async () => {
    jest.useFakeTimers()
    render(<AiClientSettings templates={getMcpTemplates()} url={mcpUrl()} />)
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Codex' }))
    // An older key of the same name that was used is not this one.
    const old = row({ id: 1, name: 'Codex', last_used_at: '2026-12-02T15:00:00.000Z' })
    jest.mocked(getConnectedClients).mockResolvedValue([row({ id: 2, name: 'Codex' }), old])
    await click('Create the command for Codex')
    await act(async () => { await jest.advanceTimersByTimeAsync(2100) })
    expect(screen.getByText('Waiting for Codex to connect.')).toBeInTheDocument()
    jest.mocked(getConnectedClients).mockResolvedValue([row({ id: 2, name: 'Codex', last_used_at: '2026-12-02T16:00:00.000Z' }), old])
    await act(async () => { await jest.advanceTimersByTimeAsync(2100) })
    expect(screen.getByText('Codex is connected.')).toBeInTheDocument()
})

it('the key is gone once another client is chosen, and from a page the browser keeps in memory', async () => {
    const { container } = await pick('Codex')
    await click('Create the command for Codex')
    expect(container).toHaveTextContent(KEY)
    await click('Claude Code')
    await click('Codex')
    expect(container).not.toHaveTextContent(KEY)
    await click('Create the command for Codex')
    // Gone at once, in the event itself: the browser freezes the page right after it.
    let during = ''
    window.addEventListener('pagehide', () => { during = container.textContent ?? '' }, { once: true })
    act(() => { window.dispatchEvent(new Event('pagehide')) })
    expect(container).not.toHaveTextContent(KEY)
    expect(during).not.toContain(KEY)
})

it('a refused creation shows why and no key', async () => {
    jest.mocked(createClientKey).mockResolvedValue({ success: false, error: 'only from localhost' })
    await pick('Codex')
    await click('Create the command for Codex')
    expect(toast.error).toHaveBeenCalledWith('only from localhost')
    expect(screen.queryByRole('list', { name: 'Connect Codex' })).toBeNull()
})

it('lists what can connect; only a live key of the web has Revoke, after a confirm; revoked ones are folded', async () => {
    jest.mocked(getConnectedClients).mockResolvedValue([
        row({ kind: 'env', id: null, name: 'ATS_API_KEY_READ', scope: 'read', created_at: null }),
        row({ last_used_at: new Date().toISOString() }), row({ id: 7, name: 'Unused' }),
        row({ id: 2, name: 'Old', revoked_at: '2026-12-03T15:00:00.000Z' })])
    render(<AiClientSettings templates={getMcpTemplates()} url={mcpUrl()} />)
    const line = async (name: string) => (await screen.findByText(name)).closest('li')!
    expect(await line('ATS_API_KEY_READ')).toHaveTextContent('Key from .env, read onlyRemove it in .env')
    expect(await line('Laptop')).toHaveTextContent('last used 0m ago')
    expect(await line('Unused')).toHaveTextContent('not used yet')
    expect(within(screen.getByText('Revoked (1)').closest('details')!).getByText('Old')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /^Revoke/ })).toHaveLength(2)
    const confirm = jest.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    await click('Revoke Laptop')
    expect(revokeClientKey).not.toHaveBeenCalled()
    await click('Revoke Laptop')
    expect(revokeClientKey).toHaveBeenCalledWith(1)
    expect(getConnectedClients).toHaveBeenCalledTimes(2)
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
    const list = await screen.findByRole('list', { name: 'Connected clients' })
    expect(within(list).getAllByRole('listitem').map((li) => li.querySelector('div')!.textContent)).toEqual([
        'ClaudeSigns in from claude.ai, added 1d ago, not used yet', 'Old oneSigns in from chatgpt.com, read only, added 1d ago, off: the public URL has changed',
        'Unset oneSigns in from chatgpt.com, added 1d ago, off: no public URL is set', 'Key threeadded 1d ago, not used yet'])
    const confirm = jest.spyOn(window, 'confirm').mockReturnValue(true)
    await click('Revoke Claude')
    expect(revokeGrant).toHaveBeenCalledWith(3)
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('(claude.ai)'))
    expect(revokeClientKey).not.toHaveBeenCalled()
    confirm.mockRestore()
})

it('a web client with no public URL says why one is needed and how to get it; saving checks it, then shows the steps', async () => {
    jest.mocked(setPublicUrl).mockResolvedValueOnce({ success: true, url: URL_SET })
    await pick('claude.ai')
    const steps = await screen.findByRole('list', { name: 'Get a public URL' })
    expect(steps).toHaveTextContent('tailscale funnel --bg http://127.0.0.1:3001')
    expect(screen.queryByRole('button', { name: 'Make a connect code' })).toBeNull()
    fireEvent.change(screen.getByLabelText('Public URL'), { target: { value: `${URL_SET}/` } })
    await click('Save')
    expect(setPublicUrl).toHaveBeenCalledWith(`${URL_SET}/`)
    expect(checkPublicUrl).toHaveBeenCalled()
    expect(await screen.findByRole('list', { name: 'Connect claude.ai' })).toHaveTextContent(`${URL_SET}/mcp`)
})

it('a stored public URL that does not answer says so every time, above the steps, until a check passes', async () => {
    jest.mocked(getPublicUrl).mockResolvedValue(URL_SET)
    jest.mocked(checkPublicUrl).mockResolvedValue(DOWN)
    await pick('ChatGPT')
    expect(await screen.findByRole('alert')).toHaveTextContent('The public URL does not answer, so ChatGPT cannot connect yet.')
    expect(screen.getByRole('list', { name: 'Check of the public URL' })).toHaveTextContent('failed: MCP endpoint, answered 404')
    await click('Gemini app')
    expect(await screen.findByRole('alert')).toHaveTextContent('Gemini app cannot connect yet')
    jest.mocked(checkPublicUrl).mockResolvedValue(OK)
    await click('Check')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText(/^The public URL answers from this computer/)).toBeInTheDocument()
})

it.each([[URL_SET, true], [`${URL_SET}/ats`, false], ['https://mcp.example.com', false]])('a failing %s gets the Tailscale command only where it repairs it: %s', async (stored, shown) => {
    jest.mocked(getPublicUrl).mockResolvedValue(stored)
    jest.mocked(checkPublicUrl).mockResolvedValue(DOWN)
    await pick('ChatGPT')
    await screen.findByRole('alert')
    expect(screen.queryAllByText(/tailscale funnel --bg/)).toHaveLength(shown ? 1 : 0)
    expect(screen.getByRole('link', { name: 'the setup guide' })).toBeInTheDocument()
})

it('says that a check runs or could not be made, and drops the answer for a URL cleared meanwhile', async () => {
    jest.mocked(getPublicUrl).mockResolvedValue(URL_SET)
    jest.mocked(setPublicUrl).mockResolvedValue({ success: true, url: null })
    let answer: (r: typeof DOWN) => void = () => {}
    jest.mocked(checkPublicUrl).mockRejectedValueOnce(new Error('down')).mockImplementationOnce(() => new Promise((r) => { answer = r }))
    await pick('ChatGPT')
    expect(await screen.findByText('The public URL could not be checked.')).toBeInTheDocument()
    await click('Gemini app')
    expect(await screen.findByText('Checking the public URL...')).toBeInTheDocument()
    await click('Clear')
    await act(async () => { answer(DOWN) })
    expect(screen.getByRole('list', { name: 'Get a public URL' })).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Check of the public URL' })).toBeNull()
})

it('a URL being typed stays when the check that runs meanwhile fails, and the failure stays while another runs', async () => {
    jest.mocked(getPublicUrl).mockResolvedValue(URL_SET)
    let answer: (r: typeof DOWN) => void = () => {}
    jest.mocked(checkPublicUrl).mockImplementation(() => new Promise((r) => { answer = r }))
    await pick('ChatGPT')
    fireEvent.change(screen.getByLabelText('Public URL'), { target: { value: 'https://new.example.com' } })
    await act(async () => { answer(DOWN) })
    expect(screen.getByLabelText('Public URL')).toHaveValue('https://new.example.com')
    await click('Check')
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(screen.getByText('Checking the public URL...')).toBeInTheDocument()
})

it('clearing the public URL goes back to the steps to get one', async () => {
    jest.mocked(getPublicUrl).mockResolvedValue(URL_SET)
    jest.mocked(setPublicUrl).mockResolvedValue({ success: true, url: null })
    await pick('ChatGPT')
    await click('Clear')
    expect(screen.getByRole('list', { name: 'Get a public URL' })).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Connect ChatGPT' })).toBeNull()
})

it('a public URL that could not be read is asked for again', async () => {
    jest.mocked(getPublicUrl).mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce(URL_SET)
    await pick('ChatGPT')
    await click('Try again')
    expect(await screen.findByRole('list', { name: 'Connect ChatGPT' })).toBeInTheDocument()
})

it('a web client is connected only by its own new grant, once it has signed in; a new code asks again', async () => {
    jest.useFakeTimers()
    jest.mocked(getPublicUrl).mockResolvedValue(URL_SET)
    jest.mocked(createConnectCode).mockResolvedValueOnce({ success: true, code: 'AB12-CD34', expires_at: '2026-12-22T10:10:00.000Z', server_url: '' })
        .mockResolvedValueOnce({ success: true, code: 'EF56-GH78', expires_at: '2026-12-22T10:10:00.000Z', server_url: '' })
    const used = new Date().toISOString()
    const grant = (id: number, redirect_host: string, last_used_at: string | null) => row({ kind: 'grant', id, name: 'G', redirect_host, last_used_at })
    const old = grant(1, 'oauth-redirect.googleusercontent.com', used)
    jest.mocked(getConnectedClients).mockResolvedValue([old])
    render(<AiClientSettings templates={getMcpTemplates()} url={mcpUrl()} />)
    await act(async () => {})
    await click('Gemini app')
    await click('Make a connect code')
    const poll = (list: ConnectedClient[]) => { jest.mocked(getConnectedClients).mockResolvedValue(list); return act(async () => { await jest.advanceTimersByTimeAsync(2100) }) }
    // Another client's grant, and its own that was approved but not signed in with yet.
    await poll([grant(3, 'oauth-redirect.googleusercontent.com', null), grant(2, 'claude.ai', used), old])
    expect(screen.getByText('Waiting for Gemini app to connect.')).toBeInTheDocument()
    await poll([grant(3, 'oauth-redirect.googleusercontent.com', used), old])
    expect(screen.getByText('Gemini app is connected.')).toBeInTheDocument()
    await click('Make a new code')
    expect(screen.getByText('Waiting for Gemini app to connect.')).toBeInTheDocument()
})

it('no other client can be chosen while a key is being made; a lost key is replaced by a new one', async () => {
    let answer: (r: { success: true; id: number; key: string }) => void = () => {}
    jest.mocked(createClientKey).mockImplementationOnce(() => new Promise((r) => { answer = r }))
    await pick('Codex')
    await click('Create the command for Codex')
    expect(screen.getByRole('button', { name: 'Claude Code' })).toBeDisabled()
    await act(async () => { answer({ success: true, id: 2, key: KEY }) })
    expect(screen.getByRole('button', { name: 'Claude Code' })).toBeEnabled()
    await click('Make a new one')
    expect(screen.getByRole('button', { name: 'Create the command for Codex' })).toBeInTheDocument()
})

it('a refused public URL says why and keeps what was typed', async () => {
    jest.mocked(setPublicUrl).mockResolvedValue({ success: false, error: 'Hosted AI clients reach port 443 only: leave the port out' })
    await pick('Gemini app')
    fireEvent.change(await screen.findByLabelText('Public URL'), { target: { value: `${URL_SET}:8443` } })
    await click('Save')
    expect(toast.error).toHaveBeenCalledWith('Hosted AI clients reach port 443 only: leave the port out')
    expect(checkPublicUrl).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Public URL')).toHaveValue(`${URL_SET}:8443`)
})

it('with a public URL a web client gets the address and a connect code; a refusal says why', async () => {
    jest.mocked(getPublicUrl).mockResolvedValue(URL_SET)
    jest.mocked(createConnectCode).mockResolvedValueOnce({ success: false, error: 'A connect code is made only from a page opened at localhost' })
        .mockResolvedValueOnce({ success: true, code: 'AB12-CD34', expires_at: '2026-12-22T10:10:00.000Z', server_url: `${URL_SET}/mcp` })
    await pick('claude.ai')
    const steps = await screen.findByRole('list', { name: 'Connect claude.ai' })
    expect(steps).toHaveTextContent(`${URL_SET}/mcp`)
    await click('Make a connect code')
    expect(toast.error).toHaveBeenCalledWith('A connect code is made only from a page opened at localhost')
    await click('Make a connect code')
    expect(within(steps).getByText('AB12-CD34')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByText('Waiting for claude.ai to connect.')).toBeInTheDocument())
})
