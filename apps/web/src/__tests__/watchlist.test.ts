import { prisma } from '@/lib/db'
import { getWatchlist, addToWatchlist, removeFromWatchlist } from '@/lib/watchlist-actions'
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
  describe('getWatchlist', () => {
    it('returns { data, total }, ordered by name', async () => {
      const rows = [{ id: 1, source: 'greenhouse', slug: 'acme', name: 'Acme' }]
      mockPrisma.watchlist.findMany.mockResolvedValue(rows as any)
      mockPrisma.watchlist.count.mockResolvedValue(1)
      ;(mockPrisma.job_postings.groupBy as any).mockResolvedValue([{ source: 'greenhouse', company_slug: 'acme', _count: 4 }])

      const result = await getWatchlist()

      expect(result).toEqual({ data: [{ ...rows[0], postings_30d: 4, health: 'never_fetched', posted_dates: true }], total: 1 })
      expect(mockPrisma.watchlist.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ orderBy: { name: 'asc' } })
      )
    })
  })

  describe('addToWatchlist', () => {
    it('creates a company (trimmed) when valid and new', async () => {
      mockPrisma.watchlist.findFirst.mockResolvedValue(null)
      mockPrisma.watchlist.create.mockResolvedValue({ id: 1 } as any)

      const result = await addToWatchlist({ source: 'ashby', slug: ' acme ', name: ' Acme ' })

      expect(result.success).toBe(true)
      expect(mockPrisma.watchlist.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ source: 'ashby', slug: 'acme', name: 'Acme' }),
        })
      )
    })

    it('rejects an unknown source without creating', async () => {
      const result = await addToWatchlist({ source: 'linkedin', slug: 'x', name: 'X' })
      expect(result.success).toBe(false)
      expect(mockPrisma.watchlist.create).not.toHaveBeenCalled()
    })

    it('rejects missing fields', async () => {
      const result = await addToWatchlist({ source: 'greenhouse', slug: '', name: 'X' })
      expect(result.success).toBe(false)
      expect(mockPrisma.watchlist.create).not.toHaveBeenCalled()
    })

    it('rejects a duplicate (source, slug)', async () => {
      mockPrisma.watchlist.findFirst.mockResolvedValue({ id: 9 } as any)
      const result = await addToWatchlist({ source: 'lever', slug: 'foobar', name: 'Foobar' })
      expect(result.success).toBe(false)
      expect(mockPrisma.watchlist.create).not.toHaveBeenCalled()
    })

    it('rejects a slug with host-injection metacharacters', async () => {
      const r = await addToWatchlist({ source: 'greenhouse', slug: 'a@evil.com', name: 'X' })
      expect(r.success).toBe(false)
      expect(mockPrisma.watchlist.create).not.toHaveBeenCalled()
    })

    it.each(['icims', 'pinpoint'])('rejects a %s slug that is not one host label', async (source) => {
      for (const slug of ['10.0.0.5/x', '10.0.0.5', 'evil.com/x', 'acme/x', 'a.b', `careers-acme.${source}.com`]) {
        const r = await addToWatchlist({ source, slug, name: 'X' })
        expect(r).toEqual({ success: false, error: 'slug contains invalid characters' })
      }
      expect(mockPrisma.watchlist.create).not.toHaveBeenCalled()
    })

    it.each([
      ['icims', 'careers-acme'], ['pinpoint', 'acme_co'], ['greenhouse', 'acme.ai'], ['ashby', 'Rose Rocket'],
      ['phenom', 'apply.careers.microsoft.com/microsoft.com'],
    ])('accepts the %s slug %s', async (source, slug) => {
      mockPrisma.watchlist.findFirst.mockResolvedValue(null)
      mockPrisma.watchlist.create.mockResolvedValue({ id: 1 } as any)
      expect((await addToWatchlist({ source, slug, name: 'X' })).success).toBe(true)
    })

    it('accepts a legit multi-part slug', async () => {
      mockPrisma.watchlist.findFirst.mockResolvedValue(null)
      mockPrisma.watchlist.create.mockResolvedValue({ id: 1 } as any)
      const r = await addToWatchlist({ source: 'workday', slug: 'relx/wd3/relx', name: 'RELX' })
      expect(r.success).toBe(true)
    })
  })

  describe('removeFromWatchlist', () => {
    it('deletes by id', async () => {
      mockPrisma.watchlist.delete.mockResolvedValue({ id: 1 } as any)
      mockPrisma.audit_log.create.mockResolvedValue({ id: 5 } as any)
      const result = await removeFromWatchlist(1)
      expect(result).toMatchObject({ success: true, change: 5 })
      expect(mockPrisma.watchlist.delete).toHaveBeenCalledWith({ where: { id: 1 } })
      expect(mockPrisma.audit_log.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ actor: 'web', action: 'remove', entity_id: 1 }),
      })
    })
  })
})
