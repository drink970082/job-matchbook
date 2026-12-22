/** The line above every page (#448), read from the real schema and a real quota file. */
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pageProblem } from '@/lib/page-problem'
import { prisma, resetDb } from '@/test-utils/db'

const DONE = { complete: true, steps: { provider: true, triage: true, confirmed: true } }
const HOUR = 3_600_000
const pass = (hoursAgo: number, status: string, counts: object = {}, error_category: string | null = null) =>
    prisma.pass_records.create({ data: { started_at: new Date(Date.now() - hoursAgo * HOUR).toISOString(), status,
        error_category, config_json: '{}', counts_json: JSON.stringify(counts) } })

let dir: string
beforeEach(async () => {
    await resetDb()
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'page-problem-'))
    process.env.QUOTA_FILE = path.join(dir, 'quota.json')
})
afterEach(async () => { jest.restoreAllMocks(); await fs.rm(dir, { recursive: true }) })
afterAll(async () => { delete process.env.QUOTA_FILE; await prisma.$disconnect() })

test('the line follows the passes: failing boards say nothing, a skip and a failure do until a pass finishes', async () => {
    await pass(9, 'ok', { fetch: { boards_attempted: 168, boards_failed: 31 }, triage: { attempted: 2 } })
    expect(await pageProblem(DONE)).toBeNull()
    await pass(7, 'ok', { triage: { skipped: 'no_api_key', waiting: 2 } })
    expect(await pageProblem(DONE)).toMatch(/^Triage was skipped in the last pass/)
    const running = await pass(5, 'running')
    expect(await pageProblem(DONE)).toMatch(/^Triage was skipped in the last pass/)
    await prisma.pass_records.update({ where: { id: running.id }, data: { status: 'failed', error_category: 'abandoned' } })
    await pass(1, 'running')
    expect(await pageProblem(DONE)).toMatch(/^A pass failed since the last finished one, 5h 0m ago: abandoned/)
    await prisma.pass_records.updateMany({ where: { status: 'running' }, data: { status: 'ok' } })
    expect(await pageProblem(DONE)).toBeNull()
})

test('an answer stored after the pass ends the line: the target role, and the settings during setup', async () => {
    const updated_at = new Date(Date.now() - HOUR).toISOString()
    await pass(2, 'ok', { triage: { skipped: 'no_profile', waiting: 2 } })
    expect(await pageProblem(DONE)).toMatch(/no_profile/)
    await prisma.candidate_profile.create({ data: { id: 1, target_roles: '["Engineer"]', actor: 'web', updated_at } })
    expect(await pageProblem(DONE)).toBeNull()

    await prisma.pass_records.deleteMany()
    await pass(72, 'failed', {}, 'settings_invalid')
    const setup = { complete: false, steps: { provider: true, triage: true, confirmed: true } }
    expect(await pageProblem(setup)).toMatch(/settings_invalid/)
    await prisma.runtime_settings.create({ data: { id: 1, provider_backend: 'codex', updated_at } })
    expect(await pageProblem(setup)).toBeNull()
})

test('a logged-out subscription is named only while the settings use it', async () => {
    await pass(1, 'ok')
    await fs.writeFile(process.env.QUOTA_FILE!, JSON.stringify({ codex: { backend: 'codex', auth_required: true } }))
    expect(await pageProblem(DONE)).toBeNull()
    await prisma.runtime_settings.create({ data: { id: 1, provider_backend: 'codex' } })
    expect(await pageProblem(DONE)).toBe('Codex needs a new login.')
})

test('a read that fails shows no line and throws nothing', async () => {
    await pass(1, 'failed', {}, 'crashed')
    const log = jest.spyOn(console, 'error').mockImplementation(() => {})
    jest.spyOn(prisma.pass_records, 'findFirst').mockRejectedValue(new Error('database is locked'))
    expect(await pageProblem(DONE)).toBeNull()
    expect(log).toHaveBeenCalledTimes(1)
})
