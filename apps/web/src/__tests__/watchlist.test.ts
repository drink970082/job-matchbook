import { prisma } from '@/lib/db'
import { getWatchedCompanies, addWatchedCompany, removeWatchedCompany } from '@/lib/watchlist-actions'
import { mockDeep, mockReset } from 'jest-mock-extended'
import { PrismaClient } from '@prisma/client'

jest.mock('@/lib/db', () => {
  const { mockDeep } = jest.requireActual('jest-mock-extended')
  return {
    __esModule: true,
    prisma: mockDeep(),
  }
})

const mockPrisma = prisma as unknown as ReturnType<typeof mockDeep<PrismaClient>>

beforeEach(() => {
  mockReset(mockPrisma)
  // Interactive transactions run against the same mock client.
  mockPrisma.$transaction.mockImplementation((fn: any) => fn(mockPrisma))
})

describe('Watchlist actions', () => {
  describe('getWatchedCompanies', () => {
    it('returns { data, total }, ordered by name', async () => {
      const rows = [{ id: 1, source: 'greenhouse', slug: 'acme', name: 'Acme' }]
      mockPrisma.watched_companies.findMany.mockResolvedValue(rows as any)
      mockPrisma.watched_companies.count.mockResolvedValue(1)
      ;(mockPrisma.job_postings.groupBy as any).mockResolvedValue([{ source: 'greenhouse', company_slug: 'acme', _count: 4 }])

      const result = await getWatchedCompanies()

      expect(result).toEqual({ data: [{ ...rows[0], postings_30d: 4, health: 'never_fetched' }], total: 1 })
      expect(mockPrisma.watched_companies.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ orderBy: { name: 'asc' } })
      )
    })
  })

  describe('addWatchedCompany', () => {
    it('creates a company (trimmed) when valid and new', async () => {
      mockPrisma.watched_companies.findFirst.mockResolvedValue(null)
      mockPrisma.watched_companies.create.mockResolvedValue({ id: 1 } as any)

      const result = await addWatchedCompany({ source: 'ashby', slug: ' acme ', name: ' Acme ' })

      expect(result.success).toBe(true)
      expect(mockPrisma.watched_companies.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ source: 'ashby', slug: 'acme', name: 'Acme' }),
        })
      )
    })

    it('rejects an unknown source without creating', async () => {
      const result = await addWatchedCompany({ source: 'linkedin', slug: 'x', name: 'X' })
      expect(result.success).toBe(false)
      expect(mockPrisma.watched_companies.create).not.toHaveBeenCalled()
    })

    it('rejects missing fields', async () => {
      const result = await addWatchedCompany({ source: 'greenhouse', slug: '', name: 'X' })
      expect(result.success).toBe(false)
      expect(mockPrisma.watched_companies.create).not.toHaveBeenCalled()
    })

    it('rejects a duplicate (source, slug)', async () => {
      mockPrisma.watched_companies.findFirst.mockResolvedValue({ id: 9 } as any)
      const result = await addWatchedCompany({ source: 'lever', slug: 'foobar', name: 'Foobar' })
      expect(result.success).toBe(false)
      expect(mockPrisma.watched_companies.create).not.toHaveBeenCalled()
    })

    it('rejects a slug with host-injection metacharacters', async () => {
      const r = await addWatchedCompany({ source: 'greenhouse', slug: 'a@evil.com', name: 'X' })
      expect(r.success).toBe(false)
      expect(mockPrisma.watched_companies.create).not.toHaveBeenCalled()
    })

    it.each(['icims', 'pinpoint'])('rejects a %s slug that is not one host label', async (source) => {
      for (const slug of ['10.0.0.5/x', '10.0.0.5', 'evil.com/x', 'acme/x', 'a.b', `careers-acme.${source}.com`]) {
        const r = await addWatchedCompany({ source, slug, name: 'X' })
        expect(r).toEqual({ success: false, error: 'slug contains invalid characters' })
      }
      expect(mockPrisma.watched_companies.create).not.toHaveBeenCalled()
    })

    it.each([
      ['icims', 'careers-acme'], ['pinpoint', 'acme_co'], ['greenhouse', 'acme.ai'], ['ashby', 'Rose Rocket'],
      ['phenom', 'apply.careers.microsoft.com/microsoft.com'],
    ])('accepts the %s slug %s', async (source, slug) => {
      mockPrisma.watched_companies.findFirst.mockResolvedValue(null)
      mockPrisma.watched_companies.create.mockResolvedValue({ id: 1 } as any)
      expect((await addWatchedCompany({ source, slug, name: 'X' })).success).toBe(true)
    })

    it('accepts a legit multi-part slug', async () => {
      mockPrisma.watched_companies.findFirst.mockResolvedValue(null)
      mockPrisma.watched_companies.create.mockResolvedValue({ id: 1 } as any)
      const r = await addWatchedCompany({ source: 'workday', slug: 'relx/wd3/relx', name: 'RELX' })
      expect(r.success).toBe(true)
    })
  })

  describe('removeWatchedCompany', () => {
    it('deletes by id', async () => {
      mockPrisma.watched_companies.delete.mockResolvedValue({ id: 1 } as any)
      const result = await removeWatchedCompany(1)
      expect(result.success).toBe(true)
      expect(mockPrisma.watched_companies.delete).toHaveBeenCalledWith({ where: { id: 1 } })
      expect(mockPrisma.audit_log.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ actor: 'web', action: 'remove', entity_id: 1 }),
      })
    })
  })
})
