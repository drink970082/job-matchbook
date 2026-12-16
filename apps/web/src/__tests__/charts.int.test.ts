/**
 * Integration tests for the chart-data aggregations (getStatusFlow / getTimelineData
 * / getCategoryData) against a REAL throwaway SQLite. These actions feed the Sankey /
 * heatmap / donut and had no unit, integration, or e2e coverage — only their
 * components render — so a regression in the aggregation would have passed CI.
 */
import { getStatusFlow, getTimelineData, getCategoryData } from '@/lib/analytics-actions'
import { prisma, resetDb } from '@/test-utils/db'
import { makeApplication, makeStatusHistory } from '@/test-utils/factories'

beforeEach(resetDb)
afterAll(() => prisma.$disconnect())

// Create an application plus its ordered status_history chain, returning the app id.
async function appWithHistory(status: string, historyStatuses: string[]) {
    const app = await prisma.applications.create({ data: makeApplication({ status }) })
    for (let i = 0; i < historyStatuses.length; i++) {
        await prisma.status_history.create({
            data: makeStatusHistory({
                application_id: app.id,
                status: historyStatuses[i],
                // Distinct ascending timestamps so the `orderBy timestamp asc` is exercised.
                timestamp: `2026-01-0${i + 1}T00:00:00.000Z`,
            }),
        })
    }
    return app.id
}

test('a failed read throws: it is not an empty chart', async () => {
    await prisma.$executeRawUnsafe('ALTER TABLE applications RENAME TO applications_gone')
    const log = jest.spyOn(console, 'error').mockImplementation(() => {})
    try {
        for (const read of [getStatusFlow, getTimelineData, getCategoryData]) await expect(read()).rejects.toThrow()
    } finally {
        log.mockRestore()
        await prisma.$executeRawUnsafe('ALTER TABLE applications_gone RENAME TO applications')
    }
})

// --- getStatusFlow --------------------------------------------------------

test('getStatusFlow returns no flows for an empty DB', async () => {
    const res = await getStatusFlow()
    expect(res).toEqual([])
})

test('getStatusFlow: no history + Applied collapses to Applied -> No Response', async () => {
    await prisma.applications.create({ data: makeApplication({ status: 'Applied' }) })
    const res = await getStatusFlow()
    expect(res).toEqual([{ from: 'Applied', to: 'No Response', value: 1 }])
})

test('getStatusFlow reads the history chain only; a status outside history adds no edge', async () => {
    // Every application starts with an Applied row (#243), so status is the history tail.
    await appWithHistory('Interview', ['Applied'])
    const res = await getStatusFlow()
    expect(res).toEqual([{ from: 'Applied', to: 'No Response', value: 1 }])
})

test('getStatusFlow: a history chain becomes consecutive transitions (dedup)', async () => {
    // history starts with a redundant 'Applied' — must be de-duped against the seed.
    await appWithHistory('Offer', ['Applied', 'Interview', 'Offer'])
    const res = await getStatusFlow()
    expect(res).toEqual([
        { from: 'Applied', to: 'Interview', value: 1 },
        { from: 'Interview', to: 'Offer', value: 1 },
    ])
})

test('getStatusFlow: a chain that collapses to just Applied -> No Response', async () => {
    await appWithHistory('Applied', ['Applied'])
    const res = await getStatusFlow()
    expect(res).toEqual([{ from: 'Applied', to: 'No Response', value: 1 }])
})

test('getStatusFlow: identical transitions across apps are counted', async () => {
    await prisma.applications.create({ data: makeApplication({ status: 'Applied' }) })
    await prisma.applications.create({ data: makeApplication({ status: 'Applied' }) })
    const res = await getStatusFlow()
    expect(res).toEqual([{ from: 'Applied', to: 'No Response', value: 2 }])
})

test('getStatusFlow: a multi-hop chain (>=3 distinct statuses) emits every consecutive edge once', async () => {
    // Applied -> OA -> Interviewing -> Rejected. No edge should be skipped or
    // duplicated (no phantom Applied->Interviewing or Applied->Rejected edges).
    await appWithHistory('Rejected', ['Applied', 'OA', 'Interviewing', 'Rejected'])
    const res = await getStatusFlow()
    expect(res).toEqual([
        { from: 'Applied', to: 'OA', value: 1 },
        { from: 'OA', to: 'Interviewing', value: 1 },
        { from: 'Interviewing', to: 'Rejected', value: 1 },
    ])
})

// --- getTimelineData ------------------------------------------------------

test('getTimelineData returns no buckets for an empty DB', async () => {
    const res = await getTimelineData()
    expect(res).toEqual([])
})

test('getTimelineData counts per day (T-split) sorted ascending', async () => {
    await prisma.applications.create({ data: makeApplication({ date_applied: '2026-01-02' }) })
    await prisma.applications.create({ data: makeApplication({ date_applied: '2026-01-01' }) })
    // A timestamped value must bucket to the same day as the bare date.
    await prisma.applications.create({ data: makeApplication({ date_applied: '2026-01-01T09:00:00.000Z' }) })
    const res = await getTimelineData()
    expect(res).toEqual([
        { date: '2026-01-01', count: 2 },
        { date: '2026-01-02', count: 1 },
    ])
})

// --- getCategoryData ------------------------------------------------------

test('getCategoryData counts per category (null -> Others) sorted desc', async () => {
    for (const category of ['SWE', 'SWE', 'SWE', 'MLE', 'MLE']) {
        await prisma.applications.create({ data: makeApplication({ category }) })
    }
    await prisma.applications.create({ data: makeApplication({ category: null }) })
    const res = await getCategoryData()
    expect(res).toEqual([
        { name: 'SWE', value: 3 },
        { name: 'MLE', value: 2 },
        { name: 'Others', value: 1 },
    ])
})

test('getCategoryData: a tie on count still returns both categories with correct values', async () => {
    for (const category of ['SWE', 'SWE', 'MLE', 'MLE']) {
        await prisma.applications.create({ data: makeApplication({ category }) })
    }
    const res = await getCategoryData()
    // Both tied entries must be present with the right counts. The sort
    // (`b.value - a.value`) is stable, but which of the two ties first depends on
    // Map-insertion order, which in turn depends on findMany's row order — not
    // guaranteed absent an orderBy. So assert membership, not the tie order.
    expect(res).toHaveLength(2)
    expect(res).toEqual(expect.arrayContaining([
        { name: 'SWE', value: 2 },
        { name: 'MLE', value: 2 },
    ]))
})
