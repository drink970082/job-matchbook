import { getJobPostings, markJobApplied } from '@/lib/job-actions'
import { prisma, resetDb } from '@/test-utils/db'
import { makeJobPosting } from '@/test-utils/factories'

beforeEach(resetDb)
afterAll(() => prisma.$disconnect())

test('the list puts a recent row ahead of more than one page of older rows', async () => {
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

    const firstPage = await getJobPostings({ state: 'in_progress', size: 25 })

    expect(firstPage.total).toBe(31)
    expect(firstPage.data[0].id).toBe(recent.id)
    expect(firstPage.data).toHaveLength(25)
})

test('rows posted on the same day are ordered by id, newest first', async () => {
    const ids: number[] = []
    for (let index = 0; index < 4; index += 1) {
        ids.push((await prisma.job_postings.create({ data: makeJobPosting({ external_id: `row-${index}`, posted_at: '2026-10-22' }) })).id)
    }

    const result = await getJobPostings({ state: 'in_progress' })

    expect(result.data.map((row) => row.id)).toEqual(ids.reverse())
    expect(result.total).toBe(4)
})

test('a large view counts in SQL without binding one ID per posting', async () => {
    const postings = Array.from({ length: 1_050 }, (_, index) => makeJobPosting({
        external_id: `large-${index}`,
    }))
    await prisma.job_postings.createMany({ data: postings })

    const result = await getJobPostings({ state: 'in_progress', size: 25 })

    expect(result.total).toBe(1_050)
    expect(result.data).toHaveLength(25)
})

test('all-text search treats LIKE metacharacters literally and scopes description explicitly', async () => {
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

    expect((await getJobPostings({ state: 'in_progress', search: '%', searchScope: 'all_text' })).data.map((row) => row.id))
        .toContain(literalPercent.id)
    expect((await getJobPostings({ state: 'in_progress', search: '%', searchScope: 'all_text' })).data.map((row) => row.external_id))
        .toEqual(['literal-percent'])
    expect((await getJobPostings({ state: 'in_progress', search: '_', searchScope: 'all_text' })).data.map((row) => row.external_id))
        .toEqual(['literal-underscore'])
    expect((await getJobPostings({ state: 'in_progress', search: '!', searchScope: 'all_text' })).data.map((row) => row.external_id))
        .toContain('literal-bang')
    expect((await getJobPostings({ state: 'in_progress', search: '100%', searchScope: 'metadata' })).data).toHaveLength(0)
    expect(literalUnderscore.id).toBeGreaterThan(0)
})

test('Mark Applied keeps the application transaction and rejects an applied row', async () => {
    const posting = await prisma.job_postings.create({
        data: makeJobPosting({ external_id: 'apply' }),
    })

    const result = await markJobApplied(posting.id, 'SWE')
    expect(result.success).toBe(true)
    const after = await prisma.job_postings.findUnique({ where: { id: posting.id } })
    expect(after?.application_id).not.toBeNull()
    expect(await markJobApplied(posting.id, 'SWE')).toMatchObject({ success: false })
    expect(await prisma.applications.count()).toBe(1)
})

test('server actions reject unknown or retired filters instead of falling through', async () => {
    await expect(getJobPostings({ bucket: 'all' } as any)).rejects.toThrow(/unsupported job filter: bucket/i)
    await expect(getJobPostings({ state: 'future-state' as any })).rejects.toThrow(/posting state/i)
    await expect(getJobPostings({ state: 'in_progress', searchScope: 'everything' as any })).rejects.toThrow(/search scope/i)
    await expect(getJobPostings({ triageStatus: 'candidate' } as any)).rejects.toThrow(/unsupported job filter: triageStatus/i)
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

        const { data } = await getJobPostings({ state: 'in_progress' })

        expect(data).toHaveLength(1)
        expect(data[0]).not.toHaveProperty('stale_column')
        expect(data[0]).not.toHaveProperty('pipeline_error')
        expect(JSON.stringify(data)).not.toContain('SENTINEL')
    } finally {
        await prisma.$executeRawUnsafe('ALTER TABLE job_postings DROP COLUMN stale_column')
        await prisma.$executeRawUnsafe('ALTER TABLE job_postings DROP COLUMN pipeline_error')
    }
})
