import { DEFAULT_FEED_CATEGORIES, DEFAULT_PASS_INTERVAL, sourceFields } from '@/lib/source-settings'
import { getSourceSettings } from '@/lib/source-settings-actions'

const INSTALL = 'under Docker, set WORKER_TARGET=worker-browser in .env, then run ' +
    '`docker compose up -d --build worker`; for a worker run outside Docker, run `pip install -r ' +
    'requirements-browser.txt && playwright install chromium` in apps/worker'

// The answer of get_source_settings and set_source_settings: the settings the next pass runs
// on (a default where none is stored), and what no tool can do for the operator.
export async function sourceSettingsView() {
    const { settings, lastPass } = await getSourceSettings()
    const fields = sourceFields(settings)
    const operatorSteps: string[] = []
    if (fields.browser_sources && !lastPass?.playwright) {
        operatorSteps.push((lastPass?.playwright === false
            ? `Browser sources are on, but the worker had no Playwright at its last pass (${lastPass.started_at}), so ` +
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
