import { render, screen } from '@testing-library/react'
import { QuotaBar, type Usage } from '@/components/QuotaBar'

const UNREAD = { plan_type: null, limits: [], as_of: null, auth_required: false, login_command: null }
const serve = (...snapshots: Partial<Usage>[]) => {
    global.fetch = jest.fn().mockResolvedValue({ json: async () => ({ snapshots: snapshots.map((s) => ({ ...UNREAD, ...s })) }) })
}

test.each([
    ['codex', 'Codex', 'CODEX_HOME="$HOME/.codex-work" codex login --device-auth'],
    ['claude-code', 'Claude Code', 'claude auth login'],
])('a logged-out %s shows the worker\'s login command verbatim', async (backend, label, login_command) => {
    serve({ backend, auth_required: true, login_command })
    render(<QuotaBar />)
    expect(await screen.findByRole('status')).toHaveTextContent(`${label} login needs attention`)
    expect(screen.getByText(login_command)).toBeVisible()
})

test('two backends are two blocks, each with its own numbers, age and login', async () => {
    const weekly = (used_percent: number) => [{ key: 'primary', used_percent, window_minutes: 10080, resets_at: null }]
    serve({ backend: 'codex', plan_type: 'plus', limits: weekly(32), as_of: '2026-07-17T11:27:00.000Z' },
        { backend: 'claude-code', limits: weekly(72), as_of: '2026-07-29T09:00:00.000Z' })
    const { unmount } = render(<QuotaBar />)
    expect(await screen.findByText('Codex (plus) · weekly')).toBeVisible()
    expect(screen.getByText('Claude Code · weekly')).toBeVisible()
    expect(screen.getByText('32%')).toBeVisible()
    expect(screen.getByText('72%')).toBeVisible()
    for (const at of ['2026-07-17T11:27:00.000Z', '2026-07-29T09:00:00.000Z']) {
        expect(screen.getByText(`as of ${new Date(at).toLocaleString()}`)).toBeVisible()
    }
    unmount()
    serve({ backend: 'codex', limits: weekly(32) }, { backend: 'claude-code', auth_required: true, login_command: 'claude auth login' })
    render(<QuotaBar />)
    expect(await screen.findByText('32%')).toBeVisible()
    expect(screen.getAllByRole('status')).toHaveLength(1)
})

test('a backend with no reading says so, and shows no login notice', async () => {
    serve({ backend: 'codex' })
    render(<QuotaBar />)
    await screen.findByText('No Codex usage recorded yet.')
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
})

test.each([['no subscription in the settings', { snapshots: [] }], ['an answer of another shape', { error: 'x' }]])(
    '%s leaves the empty state', async (_name, body) => {
        global.fetch = jest.fn().mockResolvedValue({ json: async () => body })
        render(<QuotaBar />)
        expect(await screen.findByText('No subscription usage recorded yet.')).toBeVisible()
    })
