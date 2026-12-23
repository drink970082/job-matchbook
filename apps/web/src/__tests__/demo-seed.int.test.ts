/** The data of `make demo`: the script a demo install runs, read back as the web and MCP read it. */
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import demo from '../../prisma/demo-data.json'
import { getIntakeFunnel } from '@/lib/activity-actions'
import { getApplications } from '@/lib/application-actions'
import { getJobPostings, getStateCounts } from '@/lib/job-actions'
import { pageProblem } from '@/lib/page-problem'
import { getSetupStatus } from '@/lib/setup-actions'
import { getWatchlist } from '@/lib/watchlist-actions'
import { prisma, resetDb } from '@/test-utils/db'
import { READ, call } from '@/test-utils/mcp'
import { makeJobPosting } from '@/test-utils/factories'

const seed = () => execFileSync('node', [path.join(process.cwd(), 'prisma', 'demo-seed.mjs')], { encoding: 'utf8', env: process.env })

beforeEach(async () => {
    await resetDb()
    process.env.ATS_API_KEY_READ = READ
})
afterAll(() => prisma.$disconnect())

test('the demo opens on a finished setup with every state, and no page reports a problem', async () => {
    expect(seed()).toContain('demo data written')
    const setup = await getSetupStatus()
    expect(setup.complete).toBe(true)
    expect(await pageProblem(setup)).toBeNull()
    const counts = await getStateCounts()
    expect(counts.in_progress).toBe(0)
    expect(counts.closed).toBe(1)
    expect(counts.kept + counts.cut + counts.closed + 1).toBe(demo.postings.length) // 1: applied to
    expect(await prisma.applications.count()).toBe(demo.applications.length)
    expect(await getApplications({})).toBeTruthy()
    expect((await getWatchlist()).total).toBe(demo.boards.length)
})

test('every cut of the demo has a reason, and one posting is rescued', async () => {
    seed()
    const cut = await getJobPostings({ state: 'cut', size: 100 })
    for (const p of cut.data) expect(p.reason?.codes.length).toBeGreaterThan(0)
    expect(new Set(cut.data.map((p) => p.reason?.by))).toEqual(new Set(['requirements', 'triage']))
    const kept = await getJobPostings({ state: 'kept', size: 100 })
    expect(kept.data.filter((p) => p.reason?.by === 'human')).toHaveLength(1)
})

test('the latest pass of the demo accounts for every listing', async () => {
    seed()
    const { latest_pass } = await getIntakeFunnel()
    expect(latest_pass!.stages.find((s) => s.stage === 'new')!.reasons.unaccounted).toBe(0)
    expect(latest_pass!.kept).toBeGreaterThan(0)
})

test('an AI client reads the demo over MCP: the overview, the cuts with their reasons, one description', async () => {
    seed()
    expect((await call('get_ats_overview')).isError).toBeFalsy()
    const cuts = (await call('list_jobs', { state: 'cut' })).data
    const refusal = cuts.items.find((j: any) => j.reason.codes.includes('authorization'))
    expect(refusal.reason).toMatchObject({ by: 'requirements', text: 'no visa sponsorship offered' })
    expect((await call('get_job_description', { job_id: refusal.id })).data.text).toMatch(/sponsor/)
})

test('a database that holds data is left alone', async () => {
    await prisma.job_postings.create({ data: makeJobPosting() })
    expect(seed()).toContain('nothing written')
    expect(await prisma.job_postings.count()).toBe(1)
    expect(await prisma.applications.count()).toBe(0)
    expect(await prisma.candidate_profile.count()).toBe(0)
})
