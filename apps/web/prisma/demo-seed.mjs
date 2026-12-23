// The data of the demo install (`make demo`, docker-compose.demo.yml): demo-data.json, all
// invented, written with dates relative to now. It seeds an empty database only: one that holds a
// posting, an application or a profile is left alone, so it cannot touch a real install.
// Run: DATABASE_URL=file:/abs/path/demo.db node prisma/demo-seed.mjs (the schema pushed first)
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { PrismaClient } from '@prisma/client'

export const DEMO = JSON.parse(readFileSync(new URL('./demo-data.json', import.meta.url), 'utf8'))

const HOUR = 3_600_000
const DAY = 24 * HOUR
const CLOSING = 'This posting is sample data from the Job Matchbook demo. The company is invented, and there is nothing to apply to.'

const describe = (p, about) => [`${p.company} ${about}.`, `The role. ${p.role}`, `What you bring. ${p.need}`, CLOSING].join('\n\n')

function requirementsResult(p) {
    const checks = Object.fromEntries(['location', 'authorization', 'clearance', 'degree'].map((c) => [c, { pass: true, note: '' }]))
    if (p.cut?.by !== 'requirements') return { disqualified: false, disqualification_reason: '', requirements: checks }
    checks[p.cut.check] = { pass: false, note: p.cut.note }
    return { disqualified: true, disqualification_reason: `${p.cut.check}: ${p.cut.note}`, requirements: checks }
}

const count = (rows, test) => rows.filter(test).length

// One pass record that adds up to the postings it stored, as the worker's tallies do.
function passRow(startedAt, postings, alreadyStored) {
    const drops = (key) => DEMO.boards.reduce((sum, b) => sum + b[key], 0)
    const failed = (check) => count(postings, (p) => p.cut?.check === check)
    const atFetch = failed('location')
    const byModel = count(postings, (p) => p.cut?.by === 'requirements') - atFetch
    const toTriage = postings.length - atFetch - byModel
    const triageCut = count(postings, (p) => p.cut?.by === 'triage')
    return {
        started_at: startedAt.toISOString(), finished_at: new Date(+startedAt + 94_000).toISOString(), status: 'ok',
        config_json: JSON.stringify({ schedule_hours: 24, container: true, feeds: [], browser_sources: false, max_age_days: DEMO.profile.max_age_days,
            requirements: { backend: 'ollama', model: 'qwen3.5:4b', effort: null, workers: 1 }, triage: { backend: 'ollama', model: 'qwen3.5:4b' } }),
        counts_json: JSON.stringify({
            fetch: { boards_attempted: DEMO.boards.length, boards_failed: 0,
                listed: drops('dropped_title') + drops('dropped_age') + alreadyStored + postings.length,
                dropped_title: drops('dropped_title'), dropped_age: drops('dropped_age'), already_stored: alreadyStored,
                inserted: postings.length, cut: atFetch, cut_by_reason: { location: atFetch } },
            feed: {}, closures: { checked: 0, closed: 0, inconclusive: 0 },
            requirements: { attempted: postings.length - atFetch, passed: toTriage, cut: byModel, unknown: 0, errors: 0, given_up: 0, uncalled: 0, stopped: null },
            triage: { attempted: toTriage, kept: toTriage - triageCut, cut: triageCut, errors: 0, given_up: 0, deferred: 0, waiting: 0, spent_usd: '0', stopped: null },
        }),
    }
}

export async function seedDemo(prisma, now = new Date()) {
    const [postings, applications, profile] = await Promise.all([prisma.job_postings.count(), prisma.applications.count(), prisma.candidate_profile.count()])
    if (postings + applications + profile > 0) return false

    const ago = (ms) => new Date(+now - ms)
    const day = (days) => ago(days * DAY).toISOString().slice(0, 10)
    const passAt = { latest: ago(2 * HOUR), previous: ago(26 * HOUR) }
    const list = (v) => JSON.stringify(v)
    const { profile: p } = DEMO

    await prisma.$transaction(async (tx) => {
        await tx.app_settings.create({ data: { key: 'categories', updated_at: now.toISOString(),
            value: list(['Software Engineering', 'Data & Analytics', 'Others']) } })
        await tx.runtime_settings.create({ data: { id: 1, provider_backend: 'ollama', updated_at: ago(3 * DAY).toISOString() } })
        await tx.candidate_profile.create({ data: { ...p, id: 1, actor: 'web', updated_at: ago(3 * DAY).toISOString(), confirmed_at: ago(2 * DAY).toISOString(),
            ...Object.fromEntries(['title_include', 'title_exclude', 'locations', 'education', 'experience', 'target_roles', 'open_to', 'not_interested']
                .map((field) => [field, list(p[field])])) } })

        const passOf = (name) => DEMO.postings.filter((x) => x.pass === name)
        await tx.pass_records.create({ data: passRow(passAt.previous, passOf('previous'), 0) })
        await tx.pass_records.create({ data: passRow(passAt.latest, passOf('latest'), passOf('previous').length) })

        for (const b of DEMO.boards) {
            const own = DEMO.postings.filter((x) => x.company === b.name)
            await tx.watchlist.create({ data: { source: b.source, slug: b.slug, name: b.name, created_at: ago(3 * DAY).toISOString(),
                last_fetched_at: passAt.latest.toISOString(), last_ok_at: passAt.latest.toISOString(), last_fetch_status: 'ok', ever_listed: 1,
                last_fetched: b.dropped_title + b.dropped_age + own.length, last_stored: count(own, (x) => x.cut?.check !== 'location'),
                last_new: count(own, (x) => x.pass === 'latest' && x.cut?.check !== 'location'), last_bodyless: 0, last_detail_failed: 0,
                last_dropped_title: b.dropped_title, last_dropped_age: b.dropped_age, last_cut: count(own, (x) => x.cut?.check === 'location'), last_inactive: 0 } })
        }

        const applicationIds = new Map()
        for (const a of DEMO.applications) {
            const [, lastDays] = a.history.at(-1)
            const row = await tx.applications.create({ data: { company_name: a.company, job_title: a.title, category: a.category,
                application_url: null, notes: '', date_applied: day(a.history[0][1]), status: a.history.at(-1)[0], last_updated: ago(lastDays * DAY).toISOString(),
                status_history: { create: a.history.map(([status, days]) => ({ status, timestamp: ago(days * DAY).toISOString() })) } } })
            applicationIds.set(`${a.company}|${a.title}`, row.id)
        }

        for (const [i, x] of DEMO.postings.entries()) {
            const board = DEMO.boards.find((b) => b.name === x.company)
            const at = passAt[x.pass].toISOString()
            const judged = new Date(+passAt[x.pass] + 60_000).toISOString()
            const stage = { state: 'complete', model: 'qwen3.5:4b', profile_version: 1, last_attempted_at: judged, completed_at: judged, created_at: judged }
            await tx.job_postings.create({ data: {
                source: board.source, external_id: `demo-${i + 1}`, company_slug: board.slug, company_name: x.company, job_title: x.title, location: x.location,
                job_url: `https://${board.slug}.example/jobs/${i + 1}`, description: describe(x, board.about),
                verdict: x.verdict, verdict_at: judged, created_at: at, posted_at: day(x.posted_days_ago),
                source_state: x.closed ? 'closed' : 'available', source_last_seen_at: x.closed ? at : passAt.latest.toISOString(),
                application_id: x.applied ? applicationIds.get(`${x.company}|${x.title}`) : null,
                requirements_verdict: { create: { ...stage, backend: 'ollama', evaluator_version: 'requirements-v1', result_json: JSON.stringify(requirementsResult(x)) } },
                ...(x.cut?.by === 'requirements' ? {} : { triage_verdict: { create: { ...stage, verdict: x.cut ? 'cut' : 'kept', reasons_json: list(x.cut?.reasons ?? []) } } }),
                ...(x.rescued ? { override: { create: { decision: 'kept', reason: x.rescued, actor: 'web', created_at: ago(HOUR).toISOString() } } } : {}),
            } })
        }
    }, { timeout: 30_000 })
    return true
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const prisma = new PrismaClient()
    try {
        console.log(await seedDemo(prisma)
            ? `demo data written: ${DEMO.postings.length} invented postings, ${DEMO.applications.length} invented applications`
            : 'the database already holds data: nothing written')
    } finally {
        await prisma.$disconnect()
    }
}
