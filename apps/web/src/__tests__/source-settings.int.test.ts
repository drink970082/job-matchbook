/**
 * The source settings against the real schema (#254): the feed, browser sources and the
 * pass interval share the runtime_settings row with the AI provider, and neither form's
 * save touches the other's columns.
 */
import { getActivityTimeline } from '@/lib/audit-actions'
import { getProviderSettings, saveProviderSettings } from '@/lib/provider-actions'
import { getSourceSettings, saveSourceSettings } from '@/lib/source-settings-actions'
import { prisma, resetDb } from '@/test-utils/db'

const row = () => prisma.runtime_settings.findUnique({ where: { id: 1 } })

beforeEach(resetDb)
afterAll(() => prisma.$disconnect())

test('disabling the Simplify feed stores feeds_enabled false, keeping its categories and the provider', async () => {
    await saveProviderSettings({ provider_backend: 'codex' })
    expect(await saveSourceSettings({ feeds_enabled: true, feed_categories: ['Software', 'Quant'],
        browser_sources: true, pass_interval_hours: 6 })).toEqual({ success: true, data: { unchanged: false } })
    expect(await row()).toMatchObject({ provider_backend: 'codex', feeds_enabled: true,
        feed_categories: '["Software","Quant"]', browser_sources: true, pass_interval_hours: 6 })

    await saveSourceSettings({ feeds_enabled: false, feed_categories: ['Software', 'Quant'], browser_sources: true, pass_interval_hours: 6 })
    expect(await row()).toMatchObject({ provider_backend: 'codex', feeds_enabled: false, feed_categories: '["Software","Quant"]' })
    // A provider save leaves the source columns alone.
    await saveProviderSettings({ provider_backend: 'ollama' })
    expect(await row()).toMatchObject({ provider_backend: 'ollama', feeds_enabled: false, pass_interval_hours: 6 })
})

test('a save is audited, a repeat is a no-op, and a refused row writes nothing', async () => {
    const form = { feeds_enabled: true, feed_categories: ['Software'], browser_sources: false, pass_interval_hours: 24 }
    await saveSourceSettings(form)
    expect(await saveSourceSettings(form)).toEqual({ success: true, data: { unchanged: true } })
    expect(await saveSourceSettings({ ...form, pass_interval_hours: 5 }))
        .toEqual({ success: false, error: expect.stringMatching(/^pass_interval_hours:/) })
    const audits = await prisma.audit_log.findMany({ where: { entity: 'runtime_settings' } })
    expect(audits.map((a) => a.action)).toEqual(['add'])
    expect((await getActivityTimeline()).items.map((i) => i.text)).toContain('Updated the source settings')
})

test('the last pass says whether the worker runs in a container; before one says it, the compose profile does', async () => {
    const before = process.env.COMPOSE_PROFILES
    const both = async () => [(await getSourceSettings()).container, (await getProviderSettings()).container]
    const pass = (day: number, config: object) => prisma.pass_records.create({ data: { started_at: `2026-12-0${day}T00:00:00.000Z`,
        status: 'ok', config_json: JSON.stringify(config), counts_json: '{}' } })
    try {
        delete process.env.COMPOSE_PROFILES
        expect(await both()).toEqual([false, false])
        process.env.COMPOSE_PROFILES = 'other,worker'
        expect(await both()).toEqual([true, true])
        await pass(1, {}) // a record of before the key
        expect(await both()).toEqual([true, true])
        await pass(2, { container: false })
        expect(await both()).toEqual([false, false])
        delete process.env.COMPOSE_PROFILES
        await pass(3, { container: true })
        expect(await both()).toEqual([true, true])
    } finally {
        if (before === undefined) delete process.env.COMPOSE_PROFILES
        else process.env.COMPOSE_PROFILES = before
    }
})

test('a setting left out keeps its stored value; a database failure is thrown, never answered with its text (#554)', async () => {
    await saveSourceSettings({ feeds_enabled: true, feed_categories: ['Quant'], browser_sources: true, pass_interval_hours: 6 })
    await saveSourceSettings({ browser_sources: false })
    expect(await row()).toMatchObject({ feeds_enabled: true, feed_categories: '["Quant"]', browser_sources: false, pass_interval_hours: 6 })
    expect(await saveSourceSettings({ feed_categories: [] })).toEqual({ success: false, error: expect.stringMatching(/^feed_categories:/) })

    const failing = jest.spyOn(prisma, '$transaction').mockRejectedValueOnce(new Error('/data/applications.db'))
    await expect(saveSourceSettings({ browser_sources: true })).rejects.toThrow('/data/applications.db')
    failing.mockRestore()
})

test('the last pass tells the form whether the worker has Playwright', async () => {
    await prisma.pass_records.create({ data: { started_at: '2026-12-04T00:00:00.000Z', status: 'ok',
        config_json: JSON.stringify({ browser_sources: true, playwright: false }), counts_json: '{}' } })
    expect((await getSourceSettings()).lastPass).toEqual({
        started_at: '2026-12-04T00:00:00.000Z', browser_sources: true, playwright: false })
})
