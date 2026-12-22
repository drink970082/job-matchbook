/**
 * "Run a pass now" (#551), the web's side: a request row, and how its answer and the newest pass read.
 */
import { getRunState, requestPass } from '@/lib/pass-request-actions'
import { prisma, resetDb } from '@/test-utils/db'
import { listTools, READ, RW } from '@/test-utils/mcp'

beforeEach(async () => {
    await resetDb()
    process.env.ATS_API_KEY_READ = READ
    process.env.ATS_API_KEY_READ_WRITE = RW
})
afterAll(() => prisma.$disconnect())

const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
const pass = (data: Record<string, unknown>) => prisma.pass_records.create({ data: { status: 'ok', config_json: '{}', counts_json: '{}',
    started_at: ago(3_600_000), ...data } as any })

test('a request is one row; its answer reads as the worker wrote it, and silence as no answer after 40 s', async () => {
    const { id } = await requestPass()
    expect(await prisma.pass_requests.findMany()).toEqual([expect.objectContaining({ id, claimed_at: null, outcome: null })])
    expect((await getRunState(id)).request).toBe('asked')
    for (const outcome of ['started', 'already_running', 'too_soon']) {
        await prisma.pass_requests.update({ where: { id }, data: { outcome } })
        expect((await getRunState(id)).request).toBe(outcome)
    }
    await prisma.pass_requests.update({ where: { id }, data: { outcome: null, requested_at: ago(41_000) } })
    expect((await getRunState(id)).request).toBe('no_answer')
    await prisma.pass_requests.update({ where: { id }, data: { claimed_at: ago(40_000) } })
    expect((await getRunState(id)).request).toBe('not_started')
    expect((await getRunState()).request).toBeNull()
    expect((await getRunState(999)).request).toBeNull()
})

test('a request the worker expired reads as no answer, not as a pass its log explains', async () => {
    // A clock ahead of the worker's is expired at once; a late worker expires it after 40 s.
    const { id } = await requestPass()
    await prisma.pass_requests.update({ where: { id }, data: { claimed_at: new Date().toISOString(), outcome: 'expired' } })
    expect((await getRunState(id)).request).toBe('no_answer')
    await prisma.pass_requests.update({ where: { id }, data: { requested_at: ago(60_000) } })
    expect((await getRunState(id)).request).toBe('no_answer')
})

test('running is the newest pass running within its interval; its spend shows only when metered', async () => {
    expect(await getRunState()).toEqual({ request: null, lastStarted: null, running: false, spentUsd: null, container: false })
    await pass({ status: 'running', started_at: ago(60_000), config_json: '{"schedule_hours":4,"container":true}' })
    expect(await getRunState()).toMatchObject({ running: true, container: true })
    // Past its interval it may be hung (the page says so): the button is not held off by it.
    await prisma.pass_records.updateMany({ data: { started_at: ago(5 * 3_600_000) } })
    expect((await getRunState()).running).toBe(false)
    await pass({ started_at: ago(1000), config_json: '{"triage":{"backend":"openrouter-native"}}', counts_json: '{"triage":{"spent_usd":"0.0123"}}' })
    expect(await getRunState()).toMatchObject({ running: false, spentUsd: '0.0123' })
    await pass({ started_at: ago(500), config_json: '{"triage":{"backend":"extract"}}', counts_json: '{"triage":{"spent_usd":"0"}}' })
    expect((await getRunState()).spentUsd).toBeNull()
})

test('no MCP tool starts a pass', async () => {
    for (const key of [READ, RW]) expect((await listTools(key)).map((t) => t.name).filter((n) => /pass|run/.test(n))).toEqual([])
})
