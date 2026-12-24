// Deterministic e2e seed data + helpers, the single source of truth imported
// directly by every spec (re-seed in beforeEach for isolation). Schema init
// happens separately, in the webServer command (see playwright.config.ts).
// Seeds via a PrismaClient pointed at the throwaway DB.
import { PrismaClient } from '@prisma/client'
import { DATABASE_URL } from './db-path.mjs'

// A candidate profile with a target role exists, so triage is set up (#207): only Acme
// (verdict kept) is in the kept list. Globex (cut by triage), Recent Synthetic (in progress),
// Initech (cut by a requirement), Umbrella (closed at its source) and the 30 older
// rows (in progress) are not.
// `requirements` and `triage` are created as related rows in seed().
export const POSTINGS = [
    {
        source: 'synthetic', external_id: 'e2e-inventory-new', company_slug: 'inventory-new', company_name: 'Recent Synthetic Systems',
        job_title: 'Senior Systems Engineer', location: 'Remote',
        job_url: 'https://synthetic.example/jobs/recent',
        description:
            'SYNTHETIC FULL JD START. This role builds distributed storage, reliability tooling, and ' +
            'developer workflows. It includes a uniquely searchable phrase inventory-long-jd-keyword. ' +
            'The complete fixture description is intentionally long enough to exercise the detail ' +
            'view and includes operating production services, writing design documents, reviewing ' +
            'code, mentoring engineers, and partnering with security and product teams. ' +
            'SYNTHETIC FULL JD END.',
        created_at: '2026-01-03T00:00:00.000Z',
    },
    {
        source: 'greenhouse', external_id: 'e2e-1', company_slug: 'acme', company_name: 'Acme Robotics',
        job_title: 'Backend Engineer', location: 'Remote',
        job_url: 'https://acme.example/jobs/1',
        description:
            'We are looking for a Backend Engineer to design, build, and operate backend ' +
            "systems using Python and AWS. You'll partner with the platform team to scale " +
            'services, write tests, and ship production code that supports our core product.',
        verdict: 'kept', created_at: '2026-01-02T00:00:00.000Z', posted_at: '2025-12-30',
        requirements: '{"disqualified":false,"requirements":{"location":{"pass":true}}}',
        triage: { verdict: 'kept', reasons_json: '[]' },
    },
    {
        source: 'lever', external_id: 'e2e-2', company_slug: 'globex', company_name: 'Globex Analytics',
        job_title: 'ML Engineer', location: 'NYC',
        job_url: 'https://globex.example/jobs/2',
        description:
            'Train and deploy machine learning models for production workloads, working ' +
            'across the full lifecycle from data pipelines to monitoring. You will ' +
            'collaborate with backend and data teams to ship reliable, well-tested models at scale.',
        verdict: 'cut', created_at: '2026-01-01T00:00:00.000Z',
        requirements: '{"disqualified":false,"requirements":{"location":{"pass":true}}}',
        triage: { verdict: 'cut', reasons_json: '["preference_weak"]' },
    },
    {
        source: 'ashby', external_id: 'e2e-3', company_slug: 'initech', company_name: 'Initech Cloud',
        job_title: 'Platform Engineer', location: 'Austin',
        job_url: 'https://initech.example/jobs/3', description: 'Run the platform.',
        verdict: 'cut', created_at: '2026-01-01T00:00:00.000Z',
        requirements: '{"disqualified":true,"disqualification_reason":"degree: requires a PhD","requirements":{"degree":{"pass":false,"note":"requires a PhD"}}}',
    },
    {
        source: 'greenhouse', external_id: 'e2e-4', company_slug: 'umbrella', company_name: 'Umbrella Labs',
        job_title: 'Data Engineer', location: 'Remote',
        job_url: 'https://umbrella.example/jobs/4', description: 'Build data pipelines.',
        verdict: 'kept', source_state: 'closed', created_at: '2026-01-01T00:00:00.000Z',
    },
]

export const EXISTING_APPLICATION = {
    company_name: 'Wayne Enterprises', job_title: 'Software Engineer',
    application_url: 'https://wayne.example', date_applied: '2026-01-02',
    category: 'SWE', status: 'Applied', notes: '',
    last_updated: '2026-01-02T00:00:00.000Z',
}

export const WATCHLIST = [
    { source: 'greenhouse', slug: 'acme', name: 'Acme Robotics', created_at: '2026-01-01T00:00:00.000Z' },
    { source: 'lever', slug: 'globex', name: 'Globex Analytics', created_at: '2026-01-01T00:00:00.000Z' },
]

// Every spec drives an ALREADY-CONFIGURED install. Without a stored categories
// row the dashboard treats the DB as a first run and auto-opens the category
// picker (Dashboard.tsx), whose overlay swallows the very first tab click — so
// omitting this fails every spec on `getByRole('button', {name:/Jobs/})`.
const CATEGORIES = {
    key: 'categories',
    value: JSON.stringify(['SWE', 'Quant', 'Data', 'Others']),
    updated_at: '2026-01-01T00:00:00.000Z',
}

function client(url) {
    return new PrismaClient({ datasourceUrl: url })
}

async function clear(prisma) {
    await prisma.status_history.deleteMany()
    await prisma.audit_log.deleteMany()
    await prisma.job_postings.deleteMany()
    await prisma.applications.deleteMany()
    await prisma.watchlist.deleteMany()
    await prisma.board_checks.deleteMany()
    await prisma.app_settings.deleteMany()
    await prisma.app_settings.create({ data: CATEGORIES })
    await prisma.overrides.deleteMany()
    await prisma.candidate_profile.deleteMany()
    await prisma.application_answers.deleteMany()
    await prisma.runtime_settings.deleteMany()
    await prisma.api_keys.deleteMany()
    await prisma.pass_requests.deleteMany()
    await prisma.pass_records.deleteMany()
}

export async function seed(url = DATABASE_URL) {
    const prisma = client(url)
    try {
        await clear(prisma)
        await prisma.applications.create({ data: EXISTING_APPLICATION })
        await prisma.candidate_profile.create({ data: { id: 1, target_roles: '["Engineer"]',
            actor: 'config', updated_at: '2026-01-01T00:00:00.000Z' } })
        for (const { requirements, triage, ...p } of POSTINGS) {
            const row = await prisma.job_postings.create({ data: p })
            if (requirements) {
                await prisma.requirements_verdicts.create({ data: { job_posting_id: row.id, state: 'complete',
                    result_json: requirements, backend: 'synthetic', evaluator_version: 'requirements-v1',
                    last_attempted_at: '2026-01-03T00:00:00.000Z', completed_at: '2026-01-03T00:00:00.000Z',
                    created_at: '2026-01-03T00:00:00.000Z' } })
            }
            if (triage) {
                await prisma.triage_verdicts.create({ data: { job_posting_id: row.id, state: 'complete', ...triage,
                    last_attempted_at: '2026-01-03T00:00:00.000Z', created_at: '2026-01-03T00:00:00.000Z' } })
            }
        }
        // A deterministic second page proves All jobs recency and pagination without
        // depending on any provider or production database.
        for (let i = 1; i <= 30; i++) {
            await prisma.job_postings.create({ data: {
                source: 'synthetic', external_id: `e2e-inventory-old-${i}`, company_slug: `fixture-${i}`,
                company_name: `Older Synthetic Company ${String(i).padStart(2, '0')}`,
                job_title: `Synthetic Engineer ${String(i).padStart(2, '0')}`,
                location: 'Remote', job_url: `https://synthetic.example/jobs/old-${i}`,
                description: `Synthetic older listing ${i}.`,
                created_at: `2025-12-${String(31 - Math.floor((i - 1) / 1)).padStart(2, '0')}T00:00:00.000Z`,
            } })
        }
        for (const c of WATCHLIST) await prisma.watchlist.create({ data: { last_fetch_status: 'ok', ...c } })
    } finally {
        await prisma.$disconnect()
    }
}

export async function seedEmpty(url = DATABASE_URL) {
    const prisma = client(url)
    try {
        await clear(prisma)
    } finally {
        await prisma.$disconnect()
    }
}

// An override on a seeded posting, as MCP override_job would write it.
export async function addOverride(companyName, decision, url = DATABASE_URL) {
    const prisma = client(url)
    try {
        const p = await prisma.job_postings.findFirstOrThrow({ where: { company_name: companyName } })
        await prisma.overrides.create({ data: { job_posting_id: p.id, decision, actor: 'mcp',
            created_at: '2026-01-04T00:00:00.000Z' } })
    } finally {
        await prisma.$disconnect()
    }
}

// Close a seeded posting at its source, as a worker pass would behind an open page.
export async function closePosting(companyName, url = DATABASE_URL) {
    const prisma = client(url)
    try {
        await prisma.job_postings.updateMany({ where: { company_name: companyName }, data: { source_state: 'closed' } })
    } finally {
        await prisma.$disconnect()
    }
}

export async function setDescription(companyName, description, url = DATABASE_URL) {
    const prisma = client(url)
    try {
        await prisma.job_postings.updateMany({ where: { company_name: companyName }, data: { description } })
    } finally {
        await prisma.$disconnect()
    }
}

// Change the seeded profile's columns, as another client would behind an open page.
export async function editProfile(data, url = DATABASE_URL) {
    const prisma = client(url)
    try {
        await prisma.candidate_profile.update({ where: { id: 1 }, data })
    } finally {
        await prisma.$disconnect()
    }
}

// Store the default provider, as Settings does; null is an install without one.
export async function setProvider(provider_backend, url = DATABASE_URL) {
    const prisma = client(url)
    try {
        await prisma.runtime_settings.upsert({ where: { id: 1 }, create: { id: 1, provider_backend }, update: { provider_backend } })
    } finally {
        await prisma.$disconnect()
    }
}

export async function readProfile(url = DATABASE_URL) {
    const prisma = client(url)
    try {
        return await prisma.candidate_profile.findUniqueOrThrow({ where: { id: 1 } })
    } finally {
        await prisma.$disconnect()
    }
}

// Answer the open check of a board added in Sources, as the worker daemon would.
export async function answerBoardCheck(slug, reason, url = DATABASE_URL) {
    const prisma = client(url)
    const at = new Date().toISOString()
    try {
        await prisma.board_checks.updateMany({ where: { slug, finished_at: null }, data: { claimed_at: at, finished_at: at, reason } })
    } finally {
        await prisma.$disconnect()
    }
}

// Write one run as the worker would: the row `started_at` names is created, then updated.
export async function writeRun(started_at, status, counts, url = DATABASE_URL) {
    const prisma = client(url)
    try {
        const data = { status, counts_json: JSON.stringify(counts), config_json: '{}', finished_at: status === 'running' ? null : started_at }
        const { count } = await prisma.pass_records.updateMany({ where: { started_at }, data })
        if (!count) await prisma.pass_records.create({ data: { started_at, ...data } })
    } finally {
        await prisma.$disconnect()
    }
}

// Answer "Run now" as the worker daemon would; returns how many asked.
export async function answerRunRequests(url = DATABASE_URL) {
    const prisma = client(url)
    try {
        return (await prisma.pass_requests.updateMany({ where: { claimed_at: null },
            data: { claimed_at: new Date().toISOString(), outcome: 'started' } })).count
    } finally {
        await prisma.$disconnect()
    }
}

// Postings the fetch stored (no verdict), or the verdict triage gave one of them.
/** @param {string} job_title @param {{ verdict?: string, reasons?: string[], company?: string }} given */
export async function storePosting(job_title, { verdict, reasons = [], company = 'Acme' } = {}, url = DATABASE_URL) {
    const prisma = client(url)
    const at = new Date().toISOString()
    try {
        const row = await prisma.job_postings.findFirst({ where: { job_title } })
            ?? await prisma.job_postings.create({ data: { source: 'lever', external_id: job_title, company_slug: company, company_name: company, job_title,
                location: 'Remote', job_url: `https://jobs.lever.co/acme/${encodeURIComponent(job_title)}`, description: 'A job.', created_at: at } })
        if (!verdict) return
        await prisma.job_postings.update({ where: { id: row.id }, data: { verdict, verdict_at: at } })
        await prisma.triage_verdicts.create({ data: { job_posting_id: row.id, state: 'complete', verdict, reasons_json: JSON.stringify(reasons),
            last_attempted_at: at, created_at: at } })
    } finally {
        await prisma.$disconnect()
    }
}

// An install set up and confirmed, with no posting yet.
export async function seedProfile(url = DATABASE_URL) {
    const prisma = client(url)
    try {
        await prisma.candidate_profile.create({ data: { id: 1, target_roles: '["Engineer"]', locations: '["Canada"]', max_age_days: 30, actor: 'web',
            confirmed_at: '2026-01-06T00:00:00.000Z', updated_at: '2026-01-06T00:00:00.000Z' } })
        await prisma.runtime_settings.create({ data: { id: 1, provider_backend: 'codex' } })
        await prisma.watchlist.create({ data: WATCHLIST[0] })
    } finally {
        await prisma.$disconnect()
    }
}
