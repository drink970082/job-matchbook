import { act, fireEvent, render, screen } from '@testing-library/react'
import { RunPassButton } from '@/components/RunPassButton'
import { getRunState, requestPass, type RunState } from '@/lib/pass-request-actions'

const refresh = jest.fn()
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }))
jest.mock('sonner', () => ({ toast: { error: jest.fn(), success: jest.fn() } }))
jest.mock('@/lib/pass-request-actions')

const idle: RunState = { request: null, lastStarted: '2026-12-04T13:00:00.000Z', running: false, spentUsd: null, container: true }
const button = () => screen.getByRole('button', { name: 'Run a pass now' })

beforeEach(() => {
    jest.resetAllMocks()
    jest.useFakeTimers({ now: Date.parse('2026-12-04T14:08:00.000Z') })
    jest.mocked(requestPass).mockResolvedValue({ id: 7 })
})
afterEach(() => jest.useRealTimers())

async function click(answers: RunState[]) {
    jest.mocked(getRunState).mockResolvedValueOnce(idle)
    for (const a of answers) jest.mocked(getRunState).mockResolvedValueOnce(a)
    render(<RunPassButton />)
    await act(async () => {})
    expect(button()).toBeEnabled()
    fireEvent.click(button())
    await act(async () => {})
    for (let i = 0; i < answers.length; i++) await act(async () => { await jest.advanceTimersByTimeAsync(1000) })
}

it('asked, then running: the button is off and says since when', async () => {
    jest.mocked(getRunState).mockResolvedValue({ ...idle, request: 'asked' })
    await click([{ ...idle, request: 'asked' }])
    expect(screen.getByRole('status')).toHaveTextContent('Asked the worker to start')
    expect(button()).toBeDisabled()
    jest.mocked(getRunState).mockResolvedValue({ ...idle, request: 'started', running: true, lastStarted: '2026-12-04T14:02:00.000Z' })
    await act(async () => { await jest.advanceTimersByTimeAsync(1000) })
    expect(screen.getByRole('status')).toHaveTextContent(`Running since ${new Date('2026-12-04T14:02:00.000Z').toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`)
    expect(button()).toBeDisabled()
    expect(getRunState).toHaveBeenLastCalledWith(7)
})

it('refused: says when the last pass started and when to try again', async () => {
    await click([{ ...idle, request: 'too_soon', lastStarted: '2026-12-04T14:02:00.000Z' }])
    const at = new Date('2026-12-04T14:17:00.000Z').toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    expect(screen.getByRole('status')).toHaveTextContent(`The last pass started 6 minutes ago. Try again at ${at}`)
    expect(button()).toBeEnabled()
})

it('no answer: names the command that starts the worker where it runs', async () => {
    await click([{ ...idle, request: 'no_answer' }])
    expect(screen.getByRole('status')).toHaveTextContent('The worker did not answer. Start it with docker compose up -d worker')
})

it('no answer from a native worker names its own command', async () => {
    await click([{ ...idle, request: 'no_answer', container: false }])
    expect(screen.getByRole('status')).toHaveTextContent('systemctl --user start ats-worker')
})

it('a pass running already, whoever started it, leaves the button off; the spend of a metered pass is named', async () => {
    jest.mocked(getRunState).mockResolvedValue({ ...idle, running: true, spentUsd: '0.0123' })
    render(<RunPassButton />)
    await act(async () => {})
    expect(button()).toBeDisabled()
    expect(screen.getByText(/Uses the caps in Settings\. The last pass spent USD 0\.0123\./)).toBeInTheDocument()
    // It ends: the page is read again.
    jest.mocked(getRunState).mockResolvedValue(idle)
    await act(async () => { await jest.advanceTimersByTimeAsync(10_000) })
    expect(button()).toBeEnabled()
    expect(refresh).toHaveBeenCalled()
})
