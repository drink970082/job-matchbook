import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { prisma } from '@/lib/db'
import {
    clearProviderKey, getConnectionTest, getProviderSettings, requestConnectionTest, saveProviderSettings, setProviderKey,
} from '@/lib/provider-actions'
import { mockDeep, mockReset } from 'jest-mock-extended'
import { PrismaClient } from '@prisma/client'

jest.mock('@/lib/db', () => {
    const { mockDeep } = jest.requireActual('jest-mock-extended')
    return { __esModule: true, prisma: mockDeep() }
})

const db = prisma as unknown as ReturnType<typeof mockDeep<PrismaClient>> & Record<string, any>
const SENTINEL = 'sk-SENTINEL-web-0123456789'
const audits = () => db.audit_log.create.mock.calls.map(([arg]: any) => arg.data)

beforeEach(() => {
    mockReset(db)
    db.$transaction.mockImplementation((fn: any) => fn(db))
    db.runtime_secrets.deleteMany.mockResolvedValue({ count: 0 })
})

describe('the provider key: write-only', () => {
    it('the status read selects only name and updated_at', async () => {
        // The select returns these two columns only.
        db.runtime_secrets.findMany.mockResolvedValue([{ name: 'api', updated_at: '2026-12-03T00:00:00.000Z' }] as Awaited<ReturnType<typeof db.runtime_secrets.findMany>>)
        const out = await getProviderSettings()
        expect(db.runtime_secrets.findMany).toHaveBeenCalledWith({ select: { name: true, updated_at: true } })
        expect(out.keys).toEqual([{ name: 'api', updated_at: '2026-12-03T00:00:00.000Z' }])
    })

    it('set binds the key to its provider base URL, returns no value, and audits only the name and the action', async () => {
        db.runtime_settings.findUnique.mockResolvedValue({ provider_backend: 'api', provider_model: 'm',
            provider_base_url: 'https://llm.example/v1' } as any)
        db.runtime_secrets.count.mockResolvedValue(0)
        expect(await setProviderKey('api', `  ${SENTINEL} `)).toEqual({ success: true })
        const upsert = db.runtime_secrets.upsert.mock.calls[0][0]
        expect(upsert).toMatchObject({ where: { name: 'api' }, select: { name: true },
            create: { name: 'api', value: SENTINEL, base_url: 'https://llm.example/v1' },
            update: { value: SENTINEL, base_url: 'https://llm.example/v1' } })
        expect(audits()).toEqual([expect.objectContaining({ action: 'add', entity: 'runtime_secrets', payload: '{"name":"api"}' })])
    })

    it('replace audits an update; the openrouter key is bound to OpenRouter', async () => {
        db.runtime_settings.findUnique.mockResolvedValue(null)
        db.runtime_secrets.count.mockResolvedValue(1)
        expect(await setProviderKey('openrouter', SENTINEL)).toEqual({ success: true })
        expect(db.runtime_secrets.upsert.mock.calls[0][0].create.base_url).toBe('https://openrouter.ai/api/v1')
        expect(audits()).toEqual([expect.objectContaining({ action: 'update', payload: '{"name":"openrouter"}' })])
    })

    it('an api key needs an api provider to bind to; a blank, multi-line or unknown key is refused', async () => {
        db.runtime_settings.findUnique.mockResolvedValue({ provider_backend: 'codex' } as any)
        expect(await setProviderKey('api', SENTINEL)).toEqual({ success: false, error: expect.stringMatching(/api provider/) })
        expect(await setProviderKey('api', '  ')).toMatchObject({ success: false })
        expect(await setProviderKey('openrouter', 'a\nb')).toMatchObject({ success: false })
        expect(await setProviderKey('codex' as any, SENTINEL)).toMatchObject({ success: false })
        expect(db.runtime_secrets.upsert).not.toHaveBeenCalled()
    })

    it('clear deletes the row and audits the name', async () => {
        db.runtime_secrets.deleteMany.mockResolvedValue({ count: 1 })
        expect(await clearProviderKey('openrouter')).toEqual({ success: true })
        expect(db.runtime_secrets.deleteMany).toHaveBeenCalledWith({ where: { name: 'openrouter' } })
        expect(audits()).toEqual([expect.objectContaining({ action: 'remove', entity: 'runtime_secrets', payload: '{"name":"openrouter"}' })])
    })
})

describe('saving the provider settings', () => {
    const SAVED = { provider_backend: 'api', provider_model: 'm', provider_base_url: 'https://new.example/v1' }

    it('a base URL change clears the key stored for another URL, in the same write', async () => {
        db.runtime_settings.findUnique.mockResolvedValue({ provider_backend: 'api', provider_model: 'm',
            provider_base_url: 'https://old.example/v1' } as any)
        db.runtime_secrets.deleteMany.mockResolvedValue({ count: 1 })
        const out = await saveProviderSettings(SAVED)
        expect(out).toEqual({ success: true, data: { unchanged: false, keysCleared: ['api'] } })
        expect(db.runtime_secrets.deleteMany).toHaveBeenCalledWith({ where: { name: 'api', NOT: { base_url: 'https://new.example/v1' } } })
        expect(db.$transaction).toHaveBeenCalledTimes(1)
        expect(audits().map((a: any) => [a.entity, a.action])).toEqual([['runtime_settings', 'update'], ['runtime_secrets', 'remove']])
        expect(audits()[1].payload).toBe('{"name":"api","reason":"base_url_changed"}')
    })

    it('stores NULL for a cleared cap, and refuses an invalid combination without writing', async () => {
        db.runtime_settings.findUnique.mockResolvedValue(null)
        await saveProviderSettings({ provider_backend: 'codex', requirements_call_cap: '', triage_limit: '300' })
        const upsert = db.runtime_settings.upsert.mock.calls[0][0]
        expect(upsert.create).toMatchObject({ id: 1, provider_backend: 'codex', requirements_call_cap: null, triage_limit: 300 })
        expect(audits()[0]).toMatchObject({ entity: 'runtime_settings', action: 'add' })

        mockReset(db)
        expect(await saveProviderSettings({ provider_backend: 'codex', triage_spend_cap_usd: 0.1 }))
            .toEqual({ success: false, error: expect.stringMatching(/^triage_spend_cap_usd:/) })
        expect(await saveProviderSettings({ requirements_backend: 'codex' }))
            .toEqual({ success: false, error: expect.stringMatching(/^provider:/) })
        expect(db.runtime_settings.upsert).not.toHaveBeenCalled()
    })

    it('a save that changes nothing writes nothing', async () => {
        db.runtime_settings.findUnique.mockResolvedValue({ ...Object.fromEntries(
            ['provider', 'requirements', 'triage'].flatMap((p) => ['backend', 'base_url', 'model', 'effort'].map((f) => [`${p}_${f}`, null]))),
            requirements_call_cap: null, requirements_workers: null, triage_limit: null, triage_spend_cap_usd: null,
            provider_backend: 'codex' } as any)
        expect(await saveProviderSettings({ provider_backend: 'codex' })).toEqual({ success: true, data: { unchanged: true, keysCleared: [] } })
        expect(db.runtime_settings.upsert).not.toHaveBeenCalled()
        expect(db.audit_log.create).not.toHaveBeenCalled()
    })
})

describe('test connection: the web asks, the worker answers', () => {
    it('a request is one row; its answer passes through only the closed fields', async () => {
        db.connection_tests.create.mockResolvedValue({ id: 7 } as any)
        expect(await requestConnectionTest()).toEqual({ id: 7 })
        db.connection_tests.findUnique.mockResolvedValue({ requested_at: 'x', finished_at: 'y', result_json: JSON.stringify([
            { stage: 'requirements', backend: 'api', model: 'm', ok: false, category: 'provider_auth', extra: 'Bearer sk-x' }]) } as any)
        expect(await getConnectionTest(7)).toEqual({ finished: true, claimed: true, results: [
            { stage: 'requirements', backend: 'api', model: 'm', ok: false, category: 'provider_auth', setting: null }] })
        db.connection_tests.findUnique.mockResolvedValue({ requested_at: 'x', finished_at: null, result_json: null } as any)
        expect(await getConnectionTest(7)).toEqual({ finished: false, claimed: false, results: null })
        // Claimed, no result yet: the worker is still calling the providers.
        db.connection_tests.findUnique.mockResolvedValue({ requested_at: 'x', finished_at: 'y', result_json: null } as any)
        expect(await getConnectionTest(7)).toEqual({ finished: false, claimed: true, results: null })
    })
})

// The structural half of the leak test (it replaces the worker's
// test_no_web_code_reads_the_secrets_table): one web file touches runtime_secrets, and it
// never selects a value. The data half is provider-settings.int.test.ts.
test('only provider-actions.ts queries runtime_secrets, and never reads a value', () => {
    const src = path.join(__dirname, '..')
    const files: string[] = []
    const walk = (dir: string) => readdirSync(dir).forEach((f) => {
        const p = path.join(dir, f)
        if (statSync(p).isDirectory()) { if (!['__tests__', 'test-utils'].includes(f)) walk(p) } else if (/\.tsx?$/.test(f)) files.push(p)
    })
    walk(src)
    // A Prisma accessor or raw SQL on the table; the audit entity name alone reads nothing.
    const reads = /\.runtime_secrets\b|\b(from|join|into|update)\s+"?runtime_secrets/i
    const hits = files.filter((f) => reads.test(readFileSync(f, 'utf8'))).map((f) => path.relative(src, f))
    expect(hits).toEqual(['lib/provider-actions.ts'])
    const code = readFileSync(path.join(src, 'lib/provider-actions.ts'), 'utf8')
    const methods = new Set([...code.matchAll(/runtime_secrets\.(\w+)/g)].map((m) => m[1]))
    expect([...methods].sort()).toEqual(['count', 'deleteMany', 'findMany', 'upsert'])
    expect(code).not.toMatch(/value:\s*true/)
})
