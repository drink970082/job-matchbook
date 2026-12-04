import { prisma } from '@/lib/db'
import { getJobPostings } from '@/lib/job-actions'
import { STATE_SQL } from '@/lib/posting-state.mjs'
import { mockDeep, mockReset } from 'jest-mock-extended'
import { PrismaClient } from '@prisma/client'

jest.mock('@/lib/db', () => {
    const { mockDeep } = jest.requireActual('jest-mock-extended')
    return { __esModule: true, prisma: mockDeep() }
})

const mockPrisma = prisma as unknown as ReturnType<typeof mockDeep<PrismaClient>>

beforeEach(() => mockReset(mockPrisma))

describe('Discovered Jobs query', () => {
    it('uses one bounded SQL list/count predicate and never materializes an ID list', async () => {
        mockPrisma.$queryRaw
            .mockResolvedValueOnce([] as any)
            .mockResolvedValueOnce([{ total: 0 }] as any)

        await getJobPostings({})

        expect((mockPrisma.$queryRaw.mock.calls[0][0] as any).values).toContain('kept') // the kept state by default
        expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(2)
        expect(mockPrisma.job_postings.findMany).not.toHaveBeenCalled()
        expect(mockPrisma.job_postings.count).not.toHaveBeenCalled()
        for (const [query] of mockPrisma.$queryRaw.mock.calls) {
            const sql = (query as any).sql as string
            expect(sql).toContain(STATE_SQL)
            expect(sql).not.toContain('matchedIds')
            expect(sql).not.toContain('belowBarIds')
            expect(sql).not.toContain('lowContextIds')
        }
    })

    it('keeps the search predicate in SQL instead of materializing ID lists', async () => {
        mockPrisma.$queryRaw
            .mockResolvedValueOnce([] as any)
            .mockResolvedValueOnce([{ total: 0 }] as any)

        await getJobPostings({
            state: 'all',
            search: '100%_! complete',
            searchScope: 'all_text',
            page: 2,
            size: 10,
        })

        const calls = mockPrisma.$queryRaw.mock.calls
        expect(calls).toHaveLength(2)
        for (const [query] of calls) {
            const sql = (query as any).sql as string
            const values = (query as any).values as unknown[]
            expect(sql).toContain("p.description LIKE ? ESCAPE '!'")
            expect(sql).not.toContain('id IN (')
            expect(values).toContain('%100!%!_!! complete%')
        }
        expect(calls[0][0]).toMatchObject({ values: expect.arrayContaining([20, 10]) })
    })

    it('filters the state in SQL before pagination and count, through the one derivation', async () => {
        mockPrisma.$queryRaw
            .mockResolvedValueOnce([] as any)
            .mockResolvedValueOnce([{ total: 0 }] as any)

        await getJobPostings({ state: 'cut', page: 1, size: 10 })

        const calls = mockPrisma.$queryRaw.mock.calls
        expect(calls).toHaveLength(2)
        for (const [query] of calls) {
            const sql = (query as any).sql as string
            const values = (query as any).values as unknown[]
            expect(sql).toContain(STATE_SQL)
            expect(sql).not.toContain('app_settings')
            expect(sql).toContain('LEFT JOIN triage_verdicts j')
            expect(sql).toContain('LEFT JOIN overrides o')
            expect(sql).not.toContain('id IN (')
            expect(values).toContain('cut')
        }
        expect(calls[0][0]).toMatchObject({ values: expect.arrayContaining([10, 10]) })
    })
})
