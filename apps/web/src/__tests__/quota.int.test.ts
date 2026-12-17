/**
 * /api/quota against the real schema and a real file: it serves one snapshot per subscription
 * the stored settings use, each with its own `as_of`, and answers 200 whatever the file holds.
 */
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { GET } from '@/app/api/quota/route'
import { prisma, resetDb } from '@/test-utils/db'

const limit = (key: string, used_percent: number) => ({ key, used_percent, window_minutes: 10080, resets_at: 1784839672 })
// What ats_worker/usage.py stores: the keys it writes, at the registry's backend names.
const CODEX = { backend: 'codex', plan_type: 'plus', limits: [limit('primary', 32)], as_of: '2026-07-17T07:27:00-04:00' }
const CLAUDE = { backend: 'claude-code', plan_type: null, limits: [limit('weekly_all', 72)], as_of: '2026-07-29T05:00:00-04:00' }
const UNREAD = { plan_type: null, limits: [], as_of: null, auth_required: false, login_command: null }
const served = (s: object) => ({ ...UNREAD, ...s })

let dir: string
const store = (text: string) => fs.writeFile(process.env.QUOTA_FILE!, text)
const use = (row: object) => prisma.runtime_settings.create({ data: { id: 1, updated_at: '2026-01-01T00:00:00.000Z', ...row } as any })
const get = async () => {
    const res = await GET()
    expect(res.status).toBe(200)
    return (await res.json()).snapshots
}

beforeEach(async () => {
    await resetDb()
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'quota-'))
    process.env.QUOTA_FILE = path.join(dir, 'quota.json')
})
afterEach(() => fs.rm(dir, { recursive: true }))
afterAll(async () => { delete process.env.QUOTA_FILE; await prisma.$disconnect() })

test('serves each subscription the settings use, with the as_of the worker stamped', async () => {
    await store(JSON.stringify({ 'claude-code': CLAUDE, codex: CODEX }))
    await use({ provider_backend: 'codex', triage_backend: 'claude-code' })
    expect(await get()).toEqual([served(CODEX), served(CLAUDE)])
})

test('a stored snapshot of a subscription no stage uses any more is not served', async () => {
    await store(JSON.stringify({ 'claude-code': CLAUDE, codex: CODEX }))
    await use({ provider_backend: 'codex', requirements_backend: 'claude-code', triage_backend: 'openrouter-native' })
    expect(await get()).toEqual([served(CLAUDE)])
})

test('no settings row, or a metered provider: nothing to show', async () => {
    await store(JSON.stringify({ codex: CODEX }))
    expect(await get()).toEqual([])
    await use({ provider_backend: 'api', provider_model: 'm' })
    expect(await get()).toEqual([])
})

test('a logged-out backend is served with its login command', async () => {
    const out = { ...CLAUDE, limits: [], auth_required: true, login_command: 'claude auth login' }
    await store(JSON.stringify({ 'claude-code': out }))
    await use({ provider_backend: 'claude-code' })
    expect(await get()).toEqual([out])
})

test.each([
    ['the one-backend shape of an older worker', JSON.stringify(CODEX)],
    ['a file cut off half way', JSON.stringify({ codex: CODEX }).slice(0, 60)],
    ['an empty file', ''],
    ['another JSON value', '[1]'],
    ['an entry that is no object', '{"codex": 3}'],
    ['fields of other types', '{"codex": {"plan_type": {}, "limits": [null, 1, {"used_percent": "x"}], "as_of": 5, "login_command": {}}}'],
])('%s reads as no usage recorded', async (_name, text) => {
    await store(text)
    await use({ provider_backend: 'codex' })
    expect(await get()).toEqual([served({ backend: 'codex' })])
})

test('a missing file reads as no usage recorded', async () => {
    await use({ provider_backend: 'codex' })
    expect(await get()).toEqual([served({ backend: 'codex' })])
})

test('nothing but the fields of the bar is served, whatever the file holds', async () => {
    const secrets = { access_token: 'sk-fake-token', email: 'person@example.com', account_id: 'acct-0123456789' }
    await store(JSON.stringify({ ...secrets, codex: {
        ...CODEX, ...secrets, login_mark: 5, limits: [{ ...CODEX.limits[0], ...secrets }] } }))
    await use({ provider_backend: 'codex' })
    expect(await get()).toEqual([served(CODEX)])
})
