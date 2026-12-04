import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { getJobPostings, markJobApplied } from '@/lib/job-actions'
import { prisma, resetDb } from '@/test-utils/db'
import { makeApplication, makeJobPosting } from '@/test-utils/factories'

const sharedFixture = JSON.parse(readFileSync(
    resolve(__dirname, '../../../worker/tests/fixtures/standalone_requirements_contract.json'),
    'utf8',
))
const triageFixture = JSON.parse(readFileSync(
    resolve(__dirname, '../../../worker/tests/fixtures/job_triage_contract.json'),
    'utf8',
))

beforeEach(resetDb)
afterAll(() => prisma.$disconnect())

async function createPostingWithRequirements(name: string, state: string | null, resultJson: string | null, extra: Record<string, unknown> = {}) {
    const posting = await prisma.job_postings.create({
        data: makeJobPosting({
            external_id: name,
            job_title: name,
            ...extra,
        }),
    })
    if (state !== null) {
        await prisma.requirements_verdicts.create({
            data: {
                job_posting_id: posting.id,
                state,
                result_json: resultJson,
                error_category: null,
                error_message: null,
                backend: 'synthetic',
                model: 'fixture-model',
                effort: 'medium',
                evaluator_version: 'fixture-v1',
                last_attempted_at: '2026-10-22T10:00:00Z',
                completed_at: '2026-10-22T10:00:01Z',
                created_at: '2026-10-22T10:00:00Z',
                updated_at: '2026-10-22T10:00:01Z',
            },
        })
    }
    return posting
}

test('All: puts a recent row ahead of more than one page of older rows', async () => {
    for (let index = 0; index < 30; index += 1) {
        await prisma.job_postings.create({
            data: makeJobPosting({
                external_id: `old-${index}`,
                job_title: `Older ${index}`,
                created_at: '2026-01-01T00:00:00.000Z',
            }),
        })
    }
    const recent = await prisma.job_postings.create({
        data: makeJobPosting({
            external_id: 'recent-new',
            job_title: 'Recent role',
            created_at: '2026-10-22T12:00:00.000Z',
        }),
    })

    const firstPage = await getJobPostings({ state: 'all', size: 25 })

    expect(firstPage.total).toBe(31)
    expect(firstPage.data[0].id).toBe(recent.id)
    expect(firstPage.data[0].requirements_summary.outcome).toBe('not_run')
    expect(firstPage.data).toHaveLength(25)
})

test('All: includes every stored posting, in a state or none, and uses id as a stable recency tie-breaker', async () => {
    const app = await prisma.applications.create({ data: makeApplication() })
    const rows: Record<string, unknown>[] = [
        { verdict: 'in_progress' }, { verdict: 'kept' }, { verdict: 'cut' }, { verdict: 'kept', source_state: 'closed' },
        { verdict: 'not_evaluated' }, { verdict: 'kept', application_id: app.id },
    ]
    const ids: number[] = []
    for (const [index, over] of rows.entries()) {
        const posting = await prisma.job_postings.create({
            data: makeJobPosting({ external_id: `row-${index}`, created_at: '2026-10-22T12:00:00.000Z', ...over }),
        })
        ids.push(posting.id)
    }

    const result = await getJobPostings({ state: 'all' })

    expect(result.data.map((row) => row.state)).toEqual([null, null, 'closed', 'cut', 'kept', 'in_progress'])
    expect(result.data.map((row) => row.id)).toEqual(ids.reverse())
    expect(result.total).toBe(6)
})

test('a large view counts in SQL without binding one ID per posting', async () => {
    const postings = Array.from({ length: 1_050 }, (_, index) => makeJobPosting({
        external_id: `large-${index}`,
    }))
    await prisma.job_postings.createMany({ data: postings })

    const result = await getJobPostings({ state: 'all', size: 25 })

    expect(result.total).toBe(1_050)
    expect(result.data).toHaveLength(25)
})

test('web standalone summaries match the shared worker contract fixture', async () => {
    for (const item of sharedFixture.cases) {
        await createPostingWithRequirements(item.name, item.state, item.result_json_raw)
    }
    const all = await getJobPostings({ state: 'all', size: 100 })
    const byName = new Map(all.data.map((item) => [item.job_title, item]))
    for (const item of sharedFixture.cases) {
        const row = byName.get(item.name)!
        expect(row.requirements_summary.outcome).toBe(item.expected_outcome)
        expect(row.requirements_summary.is_advisory).toBe(true)
        expect(row.requirements_summary.origin).toBe(item.state === null ? 'none' : 'requirements_verdicts')
    }
})

test('web triage summaries match the shared worker fixture', async () => {
    const expectedIds = new Map<string, number>()
    for (const item of triageFixture.cases) {
        const posting = await createPostingWithRequirements(
            item.name,
            item.requirements?.state ?? null,
            item.requirements?.result_json_raw ?? null,
            { created_at: '2026-10-22T12:00:00.000Z' },
        )
        expectedIds.set(item.name, posting.id)
    }

    const all = await getJobPostings({ state: 'all', size: 100 })
    const byId = new Map(all.data.map((row) => [row.id, row]))
    expect(all.total).toBe(triageFixture.cases.length)
    for (const item of triageFixture.cases) {
        const row = byId.get(expectedIds.get(item.name)!)!
        expect(row.triage_summary.status).toBe(item.expected_status)
        expect(row.triage_summary.provenance).toBe(item.expected_provenance)
        expect(row.triage_summary.reason).not.toContain('Synthetic private error text')
    }
    expect(byId.get(expectedIds.get('standalone_unrecognized_check')!)?.requirements_summary.outcome)
        .toBe('disqualified')
    expect(byId.get(expectedIds.get('standalone_duplicate_root_member')!)?.requirements_summary.outcome)
        .toBe('unknown')
    expect(byId.get(expectedIds.get('no_assessment_evidence')!)?.requirements_summary.outcome)
        .toBe('not_run')

    // The state is the stored verdict's (all in progress here), never the requirements evidence.
    for (const item of triageFixture.cases) {
        expect([item.name, byId.get(expectedIds.get(item.name)!)!.state]).toEqual([item.name, 'in_progress'])
    }
})

test('All: all-text search treats LIKE metacharacters literally and scopes description explicitly', async () => {
    const literalPercent = await prisma.job_postings.create({
        data: makeJobPosting({ external_id: 'literal-percent', description: 'coverage 100% guarantee' }),
    })
    await prisma.job_postings.create({
        data: makeJobPosting({ external_id: 'wildcard-percent', description: 'coverage 100x guarantee' }),
    })
    const literalUnderscore = await prisma.job_postings.create({
        data: makeJobPosting({ external_id: 'literal-underscore', description: 'role_id phrase' }),
    })
    await prisma.job_postings.create({
        data: makeJobPosting({ external_id: 'wildcard-underscore', description: 'roleXid phrase' }),
    })
    const literalBang = await prisma.job_postings.create({
        data: makeJobPosting({ external_id: 'literal-bang', description: 'bang! marker' }),
    })

    expect((await getJobPostings({ state: 'all', search: '%', searchScope: 'all_text' })).data.map((row) => row.id))
        .toContain(literalPercent.id)
    expect((await getJobPostings({ state: 'all', search: '%', searchScope: 'all_text' })).data.map((row) => row.external_id))
        .toEqual(['literal-percent'])
    expect((await getJobPostings({ state: 'all', search: '_', searchScope: 'all_text' })).data.map((row) => row.external_id))
        .toEqual(['literal-underscore'])
    expect((await getJobPostings({ state: 'all', search: '!', searchScope: 'all_text' })).data.map((row) => row.external_id))
        .toContain('literal-bang')
    expect((await getJobPostings({ state: 'all', search: '100%', searchScope: 'metadata' })).data).toHaveLength(0)
    expect(literalUnderscore.id).toBeGreaterThan(0)
})

test('Mark Applied validates the exact view/filter scope it was offered from', async () => {
    const inScope = await prisma.job_postings.create({
        data: makeJobPosting({ external_id: 'scope-hit', company_name: 'Acme Search' }),
    })
    const outsideScope = await prisma.job_postings.create({
        data: makeJobPosting({ external_id: 'scope-miss', company_name: 'Other Co' }),
    })
    const scope = { state: 'all' as const, search: 'Acme Search', searchScope: 'metadata' as const }

    expect(await markJobApplied(outsideScope.id, 'SWE', scope)).toMatchObject({ success: false })
    expect((await prisma.job_postings.findUnique({ where: { id: outsideScope.id } }))!.application_id).toBeNull()
    expect(await markJobApplied(inScope.id, 'SWE', scope)).toMatchObject({ success: true })
})

test('All: Mark Applied keeps the application transaction and rejects an applied row', async () => {
    const posting = await prisma.job_postings.create({
        data: makeJobPosting({ external_id: 'apply-scope' }),
    })
    const scope = { state: 'all' as const }

    const result = await markJobApplied(posting.id, 'SWE', scope)
    expect(result.success).toBe(true)
    const after = await prisma.job_postings.findUnique({ where: { id: posting.id } })
    expect(after?.application_id).not.toBeNull()
    expect(await markJobApplied(posting.id, 'SWE', scope)).toMatchObject({ success: false })
    expect(await prisma.applications.count()).toBe(1)
})

test('server actions reject unknown or retired filters instead of falling through', async () => {
    await expect(getJobPostings({ bucket: 'all' } as any)).rejects.toThrow(/unsupported job filter: bucket/i)
    await expect(getJobPostings({ state: 'future-state' as any })).rejects.toThrow(/posting state/i)
    await expect(getJobPostings({ state: 'all', searchScope: 'everything' as any })).rejects.toThrow(/search scope/i)
    await expect(getJobPostings({ triageStatus: 'candidate' } as any)).rejects.toThrow(/unsupported job filter: triageStatus/i)
})

test('mark applied rejects paging and unsupported filters before changing a row', async () => {
    const posting = await prisma.job_postings.create({
        data: makeJobPosting({ external_id: 'invalid-mutation-scope' }),
    })

    expect(await markJobApplied(posting.id, 'SWE', { state: 'all', page: 0 } as any)).toMatchObject({ success: false })
    expect(await markJobApplied(posting.id, 'SWE', { bucket: 'matched' } as any)).toMatchObject({ success: false })
    expect((await prisma.job_postings.findUnique({ where: { id: posting.id } }))?.application_id).toBeNull()
    expect(await prisma.applications.count()).toBe(0)
})

test('a column dropped from the schema but still in the database is never returned', async () => {
    // A column the schema dropped stays in a database until its operator pushes the schema.
    await prisma.$executeRawUnsafe('ALTER TABLE job_postings ADD COLUMN stale_column TEXT')
    await prisma.$executeRawUnsafe('ALTER TABLE job_postings ADD COLUMN pipeline_error TEXT')
    try {
        const posting = await prisma.job_postings.create({ data: makeJobPosting({ external_id: 'leak' }) })
        await prisma.$executeRawUnsafe(
            'UPDATE job_postings SET stale_column = ?, pipeline_error = ? WHERE id = ?',
            'SCORE_SENTINEL', 'fetch failed: https://board.test/x?token=SENTINEL', posting.id,
        )

        const { data } = await getJobPostings({ state: 'all' })

        expect(data).toHaveLength(1)
        expect(data[0]).not.toHaveProperty('stale_column')
        expect(data[0]).not.toHaveProperty('pipeline_error')
        expect(JSON.stringify(data)).not.toContain('SENTINEL')
    } finally {
        await prisma.$executeRawUnsafe('ALTER TABLE job_postings DROP COLUMN stale_column')
        await prisma.$executeRawUnsafe('ALTER TABLE job_postings DROP COLUMN pipeline_error')
    }
})
