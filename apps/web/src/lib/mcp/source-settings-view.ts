import { prisma } from '@/lib/db'
import { NEWEST_FIRST } from '@/lib/latest-pass'
import { parseObject } from '@/lib/pass-record'
import { DEFAULT_FEED_CATEGORIES, DEFAULT_PASS_INTERVAL, sourceFields } from '@/lib/source-settings'
import { getSourceSettings } from '@/lib/source-settings-actions'

const INSTALL = 'under Docker, set WORKER_TARGET=worker-browser in .env, then run ' +
    '`docker compose up -d --build worker`; for a worker run outside Docker, run `pip install -r ' +
    'requirements-browser.txt && playwright install chromium` in apps/worker'

// The newest pass that looked for Playwright: one with browser sources off records null, and
// one that failed before it looked records nothing, so neither says whether the worker has it.
async function lastPlaywrightCheck() {
    const passes = await prisma.pass_records.findMany({ orderBy: NEWEST_FIRST, take: 20, select: { started_at: true, config_json: true },
        where: { OR: ['"playwright":true', '"playwright":false', '"playwright": true', '"playwright": false']
            .map((s) => ({ config_json: { contains: s } })) } })
    for (const pass of passes) {
        const found = parseObject(pass.config_json).playwright
        if (typeof found === 'boolean') return { started_at: pass.started_at, playwright: found }
    }
    return null
}

// The answer of get_source_settings and set_source_settings: the settings the next pass runs
// on (a default where none is stored), and what no tool can do for the operator.
export async function sourceSettingsView() {
    const [{ settings }, checked] = await Promise.all([getSourceSettings(), lastPlaywrightCheck()])
    const fields = sourceFields(settings)
    const operatorSteps: string[] = []
    if (fields.browser_sources && !checked?.playwright) {
        operatorSteps.push((checked?.playwright === false
            ? `Browser sources are on, but the worker had no Playwright at the last pass that looked (${checked.started_at}), so ` +
                `every board whose source is browser fails. If it was not installed since: ${INSTALL}.`
            : 'Browser sources need the browser worker image, and no pass has checked for it yet. If the worker ' +
                `does not have it: ${INSTALL}.`))
    }
    return {
        source_settings: {
            ...fields,
            feed_categories: fields.feed_categories ?? DEFAULT_FEED_CATEGORIES,
            pass_interval_hours: fields.pass_interval_hours ?? DEFAULT_PASS_INTERVAL,
        },
        operator_steps: operatorSteps,
    }
}
