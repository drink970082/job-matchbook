/**
 * The AI provider settings against the real schema (#253): the web is the writer of
 * runtime_settings and runtime_secrets. The structural half of the leak test (no other
 * web file touches the key table) is provider-actions.test.ts.
 */
import { handleMcpRequest } from '@/lib/mcp/server'
import { getActivityTimeline } from '@/lib/activity-actions'
import {
    clearProviderKey, getConnectionTest, getProviderSettings, requestConnectionTest, saveProviderSettings, setProviderKey,
} from '@/lib/provider-actions'
import { getSetupStatus } from '@/lib/setup-actions'
import { prisma, resetDb } from '@/test-utils/db'

const SENTINEL = 'sk-SENTINEL-int-0123456789'
const API = { provider_backend: 'api', provider_model: 'm-1', provider_base_url: 'https://llm.example/v1' }
const keys = () => prisma.runtime_secrets.findMany({ orderBy: { name: 'asc' } })
const keyAudits = () => prisma.audit_log.findMany({ where: { entity: 'runtime_secrets' }, orderBy: { id: 'asc' },
    select: { action: true, payload: true } })

beforeEach(resetDb)
afterAll(() => prisma.$disconnect())

test('set, replace and clear a key; each audit row carries the name and the action, never the value', async () => {
    expect(await saveProviderSettings(API)).toMatchObject({ success: true })
    expect(await setProviderKey('api', SENTINEL)).toEqual({ success: true })
    expect(await keys()).toEqual([expect.objectContaining({ name: 'api', value: SENTINEL, base_url: 'https://llm.example/v1' })])
    expect(await setProviderKey('api', `${SENTINEL}-2`)).toEqual({ success: true })
    expect((await keys())[0].value).toBe(`${SENTINEL}-2`)
    expect(await clearProviderKey('api')).toEqual({ success: true })
    expect(await keys()).toEqual([])
    expect(await keyAudits()).toEqual([
        { action: 'add', payload: '{"name":"api"}' }, { action: 'update', payload: '{"name":"api"}' },
        { action: 'remove', payload: '{"name":"api"}' }])
})

test('changing a provider base URL clears its key in the same write; keeping the URL keeps it', async () => {
    await saveProviderSettings({ ...API, triage_backend: 'openrouter-native' })
    await setProviderKey('api', SENTINEL)
    await setProviderKey('openrouter', SENTINEL)
    // Another field changes, the URL does not: both keys stay.
    expect(await saveProviderSettings({ ...API, provider_model: 'm-2', triage_backend: 'openrouter-native' }))
        .toEqual({ success: true, data: { unchanged: false, keysCleared: [] } })
    expect((await keys()).map((k) => k.name)).toEqual(['api', 'openrouter'])
    // The api provider moves: its key goes, OpenRouter's stays.
    expect(await saveProviderSettings({ ...API, provider_base_url: 'https://elsewhere.example/v1', triage_backend: 'openrouter-native' }))
        .toEqual({ success: true, data: { unchanged: false, keysCleared: ['api'] } })
    expect((await keys()).map((k) => k.name)).toEqual(['openrouter'])
    expect((await keyAudits()).at(-1)).toEqual({ action: 'remove', payload: '{"name":"api","reason":"base_url_changed"}' })
})

test('a stage with no provider of its own and an empty cap are stored as NULL', async () => {
    await saveProviderSettings({ provider_backend: 'codex', requirements_backend: '', requirements_call_cap: '', triage_limit: '300' })
    expect(await prisma.runtime_settings.findUnique({ where: { id: 1 } })).toMatchObject({
        provider_backend: 'codex', requirements_backend: null, triage_backend: null, requirements_call_cap: null, triage_limit: 300 })
})

test('a stored key appears in no web read, MCP read or audit row', async () => {
    process.env.ATS_API_KEY_READ = 'read-key-0123456789'
    await saveProviderSettings({ ...API, triage_backend: 'openrouter-native' })
    await setProviderKey('api', SENTINEL)
    await setProviderKey('openrouter', SENTINEL)
    await saveProviderSettings({ ...API, provider_base_url: 'https://elsewhere.example/v1', triage_backend: 'openrouter-native' })
    const { id } = await requestConnectionTest()
    await prisma.connection_tests.update({ where: { id }, data: { finished_at: 'x', result_json: JSON.stringify([
        { stage: 'requirements', backend: 'api', model: 'm-1', ok: false, category: 'provider_auth' }]) } })
    const mcp = await handleMcpRequest(new Request('http://127.0.0.1:3001/mcp', { method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream',
            authorization: 'Bearer read-key-0123456789' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_setup_status', arguments: {} } }) }))
    const reads: Record<string, unknown> = {
        getProviderSettings: await getProviderSettings(),
        getSetupStatus: await getSetupStatus(),
        getConnectionTest: await getConnectionTest(id),
        getActivityTimeline: await getActivityTimeline(),
        mcp_get_setup_status: await mcp.text(),
        audit_log: await prisma.audit_log.findMany(),
        connection_tests: await prisma.connection_tests.findMany(),
    }
    expect((await keys()).map((k) => k.value)).toEqual([SENTINEL]) // it is stored...
    for (const [name, value] of Object.entries(reads)) {
        expect([name, JSON.stringify(value)]).toEqual([name, expect.not.stringContaining('SENTINEL')]) // ...and read nowhere
    }
    expect((reads.getProviderSettings as any).keys).toEqual([{ name: 'openrouter', updated_at: expect.any(String) }])
    expect((reads.getActivityTimeline as any).items.map((i: any) => i.text)).toEqual(expect.arrayContaining([
        'Updated the AI provider settings', 'Set the api key', 'Cleared the api key (its base URL changed)']))
})
