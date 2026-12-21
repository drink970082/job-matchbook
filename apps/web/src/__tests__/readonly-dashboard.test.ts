/**
 * #158 acceptance, widened by #207/#208 and by #319: Jobs and Activity
 * are read-only except Mark Applied (or linking the application already recorded, #241),
 * Not interested and Rescue, the last two the override (cutJob and rescueJob, with
 * undoOverride for Undo); Sources adds, edits, removes and puts back boards, and Activity puts a removed one back (#558). Display components import no server action; the
 * views wire exactly these.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'

const src = (f: string) => readFileSync(path.join(__dirname, '..', f), 'utf8')
const valueImportsFromActions = (code: string) =>
    [...code.matchAll(/^import\s+(?!type\b)\{([^}]*)\}\s+from\s+'@\/lib\/[a-z-]*actions'/gm)].map((m) => m[1].trim())

test.each(['components/DiscoveredJobsTable.tsx', 'components/JobDetailModal.tsx',
    'components/ActivityTab.tsx'])(
    '%s imports no server action', (file) => {
        expect(valueImportsFromActions(src(file))).toEqual([])
    })

test('the Jobs view wires only reads, Mark Applied, Not interested and Rescue from the job actions', () => {
    const line = src('components/JobsView.tsx').match(/^import \{([^}]*)\} from '@\/lib\/job-actions'/m)
    expect(line?.[1].split(',').map((s) => s.trim()).sort()).toEqual(['cutJob', 'getJobPostings', 'markJobApplied', 'rescueJob', 'undoOverride'])
    expect(src('components/JobsView.tsx').match(/^import \{([^}]*)\} from '@\/lib\/link-actions'/m)?.[1].trim()).toBe('linkApplication')
})

test('the Sources and Activity pages read only; Sources writes only the watchlist, and Activity only puts a board back', () => {
    const pages = src('app/sources/page.tsx') + src('app/activity/page.tsx')
    expect([...pages.matchAll(/^import \{([^}]*)\} from '@\/lib\/watchlist-actions'/gm)].map((m) => m[1].trim())).toEqual(['getWatchlist', 'putBackBoard'])
    expect(pages.match(/^import \{([^}]*)\} from '@\/lib\/activity-actions'/m)?.[1].trim()).toBe('getActivityStatus')
    expect(pages.match(/^import \{([^}]*)\} from '@\/lib\/audit-actions'/m)?.[1].trim()).toBe('getActivityTimeline')
    expect(valueImportsFromActions(src('components/SourcesTab.tsx'))).toEqual(['addToWatchlist, editBoard, putBackBoard, removeFromWatchlist'])
    expect(pages + src('components/SourcesTab.tsx')).not.toMatch(/promotion-actions/)
})
