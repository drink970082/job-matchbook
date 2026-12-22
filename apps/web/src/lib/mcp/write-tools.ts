import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { STATUSES } from '@/lib/constants'
import { MAX_SALARY, MIN_SALARY, SECURITY_CLEARANCES, WORK_AUTHORIZATIONS } from '@/lib/candidate-profile'
import { todayISO } from '@/lib/utils'
import { addApplication, appendApplicationNotes, updateApplicationStatus } from '@/lib/application-actions'
import { clearOverride, getJobPosting, markJobApplied, setOverride } from '@/lib/job-actions'
import { addPosting } from '@/lib/mcp/add-posting'
import { prisma } from '@/lib/db'
import { postingView } from '@/lib/mcp/posting-view'
import { linkApplication } from '@/lib/link-actions'
import { setCandidateProfile } from '@/lib/profile-actions'
import { saveSourceSettings } from '@/lib/source-settings-actions'
import { MAX_FEED_CATEGORIES, MAX_FEED_CATEGORY_CHARS, PASS_INTERVALS } from '@/lib/source-settings'
import { addToWatchlist, removeFromWatchlist } from '@/lib/watchlist-actions'
import { checkBoard, lastBoardCheck } from '@/lib/board-check'
import { guessRefused } from '@/lib/board-url'
import { ToolInputError, data, run } from '@/lib/mcp/result'
import { sourceSettingsView } from '@/lib/mcp/source-settings-view'

// The write tools of a read_write key's session (#257). Each tool calls the action the web writes with,
// stamped actor 'mcp', so every write rule has one implementation. Registered only for
// scope read_write (server.ts createMcpServer).

const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const
const REMOVE = { ...WRITE, destructiveHint: true } as const

const id = z.number().int().min(1)
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe('YYYY-MM-DD.')
const text = z.string().max(2000)
const status = z.enum(STATUSES)
const words = (maxItems: number, maxChars: number) => z.array(z.string().max(maxChars)).max(maxItems)

const write = (work: () => Promise<Record<string, unknown>>) => run(work, 'write')

// A watchlist row as list_sources shows it: a recipe only as has_recipe.
function sourceView<T extends { recipe: string | null }>(row: T) {
    const { recipe, ...rest } = row
    return { ...rest, has_recipe: recipe !== null }
}

export function addWriteTools(server: McpServer) {
    server.registerTool('record_application', {
        description: 'Log an application the operator made outside the discovered-jobs queue. For a ' +
            'job already in the ATS, use mark_job_applied instead (or give its job_id here, to record ' +
            'fields mark_job_applied does not take). date_applied defaults to today. Without a job_id, it is ' +
            'linked to the one stored posting whose URL is application_url, when exactly one has it and it ' +
            'has no application; `linked_job_id` says which (null: none). Fails if the same ' +
            'company and title is already recorded, unless both that application and this one have a posting.',
        inputSchema: {
            company_name: z.string().min(1).max(300),
            job_title: z.string().min(1).max(300),
            date_applied: date.optional(),
            status: status.default('Applied'),
            category: text.optional(),
            application_url: text.optional(),
            notes: z.string().max(20_000).optional(),
            job_id: id.optional().describe('The ATS posting it was made for.'),
        },
        annotations: WRITE,
    }, (a) => write(async () => ({
        application: data(await addApplication({ ...a, date_applied: a.date_applied ?? todayISO() }, 'mcp')),
    })))

    server.registerTool('mark_job_applied', {
        description: 'Record that the operator applied to a discovered job: creates the application ' +
            '(status Applied, dated `date`, default today) and links the posting to it. When an unlinked ' +
            'application already looks like this job, nothing is written and the error names it: ask the ' +
            'operator, then link_application(its id, job_id), or call again with create_new=true.',
        inputSchema: {
            job_id: id,
            category: text.optional(),
            date: date.optional(),
            create_new: z.boolean().default(false)
                .describe('True only after the operator said the matching application is a different one.'),
        },
        annotations: WRITE,
    }, ({ job_id, category, date: day, create_new }) => write(async () => ({
        application: data(await markJobApplied(job_id, category, 'mcp', { date: day, createNew: create_new })),
    })))

    server.registerTool('link_application', {
        description: 'Link an application to the posting it was made for, after the operator confirmed ' +
            'that pair: the posting becomes applied. Neither may already be linked elsewhere; no tool unlinks them ' +
            '(the operator can, in the web Applications table).',
        inputSchema: { application_id: id, job_id: id },
        annotations: WRITE,
    }, ({ application_id, job_id }) => write(async () => ({
        linked: data(await linkApplication(application_id, job_id, 'mcp')),
    })))

    server.registerTool('update_application_status', {
        description: 'Record a status change as a status_history row. date is when it happened, for an email its date ' +
            "(defaults to now; the web server's today, or any future date, is stamped now). The current " +
            'status is the latest row by date, so a backdated change is recorded but stays behind a later ' +
            'one: `status` is the current status after the write, `recorded` the one requested. Fails if ' +
            'the application is already in that status, or if its history already has that status on that ' +
            'day: nothing is added, and the error names the row and the current status. If that status is not the ' +
            'expected one, tell the operator, who can correct the history in the web. Record several changes oldest first.',
        inputSchema: { application_id: id, status, date: date.optional() },
        annotations: WRITE,
    }, ({ application_id, status: next, date: day }) => write(async () => {
        const res = data(await updateApplicationStatus(application_id, next, day, 'mcp'))
        return { application_id, status: res.status, recorded: res.recorded }
    }))

    server.registerTool('update_application_notes', {
        description: "Append text to an application's notes (separated by a blank line). Existing notes " +
            'are kept; nothing is replaced.',
        inputSchema: { application_id: id, text: z.string().min(1).max(20_000) },
        annotations: WRITE,
    }, ({ application_id, text: note }) => write(async () => {
        const { notes } = data(await appendApplicationNotes(application_id, note, 'mcp'))
        return { application_id, notes_chars: Array.from(notes).length }
    }))

    server.registerTool('override_job', {
        description: "Override one posting's verdict ('restore that one' -> kept, a rescue; 'not " +
            "interested' -> cut), or clear the override to return to the stored verdict. kept also " +
            "rescues a posting a requirement cut. It holds until cleared, whatever the worker or the " +
            "posting's content does; get_job then shows the reason {by: 'human', text}. `state` in the " +
            'answer is where the posting is now: a closed or applied posting keeps its place (closed, or ' +
            'null with an application) whatever the override says. Audited in web.',
        inputSchema: {
            job_id: id,
            decision: z.enum(['kept', 'cut', 'clear']),
            reason: z.string().max(500).optional(),
        },
        annotations: WRITE,
    }, ({ job_id, decision, reason }) => write(async () => {
        const result = decision === 'clear' ? await clearOverride(job_id, 'mcp')
            : await setOverride(job_id, decision, reason, 'mcp')
        const row = data(result)
        return { job_id, [decision === 'clear' ? 'cleared' : 'override']: row, state: result.success ? result.state : null }
    }))

    server.registerTool('add_posting', {
        description: 'Store one posting you found outside the operator\'s sources (a web search, a link they gave), only ' +
            'when the operator asks. Give its own job page `url`, the company, the title and the full `description` text the ' +
            'page states: nothing is fetched, and the text is judged as given. The title lists and the maximum age do not ' +
            'apply. The requirements and triage stages do, as for every posting: it is in_progress until triage judges it, ' +
            'then kept or cut with its reason. A posting already stored under its board\'s id, or with that URL and the same ' +
            'title, is not stored again: the answer is that one (`added` false), unchanged whatever its state, closed or cut ' +
            'included, with its application if any, and cut_reason is ignored (override_job changes its decision). A URL on ' +
            'no board the product reads gives source `client` and source_lifecycle.source_read false: nothing closes it, so ' +
            'check its job_url before recommending it. A URL that names a page of several postings is refused. Audited in web.',
        inputSchema: {
            url: z.string().min(1).max(2000).describe('The posting\'s own page, http(s).'),
            company_name: z.string().min(1).max(300),
            job_title: z.string().min(1).max(300),
            description: z.string().min(1).max(100_000).describe('The full posting text, as the page states it.'),
            location: z.string().max(300).optional(),
            posted_at: date.optional().describe('The date the page gives for the posting, if it gives one.'),
            cut_reason: z.string().max(500).optional().describe('Only when the operator said they do not want it: ' +
                "stores their cut with this reason, as override_job(N, 'cut'). Ignored for a posting already stored."),
        },
        annotations: WRITE,
    }, (a) => write(async () => {
        const { added, id: jobId, matched_by } = data(await addPosting(a))
        const posting = await getJobPosting(jobId)
        if (!posting) throw new ToolInputError(`job ${jobId} was not found`)
        const application = posting.application_id == null ? null : await prisma.applications.findUnique({
            where: { id: posting.application_id },
            select: { id: true, company_name: true, job_title: true, status: true, date_applied: true },
        })
        return { added, matched_by, job: postingView(posting), application }
    }))

    server.registerTool('set_candidate_profile', {
        description: 'Update the candidate profile, only as the operator states it. Omitted fields ' +
            'keep their stored value; a list replaces the whole list. A change bumps the version and ' +
            'applies from the next worker pass on. Every posting already kept or cut keeps its verdict; a ' +
            'changed requirement (max_required_years aside) has each posting still waiting for triage checked ' +
            'again, up to one requirements call each. A restatement is a no-op.',
        // Strict: a field that is gone or misspelled is refused by name, not dropped beside the others.
        inputSchema: z.strictObject({
            title_include: words(100, 100).optional().describe('Keep a posting only if its title contains ' +
                'one of these (case-insensitive); [] keeps every title. Applies to postings fetched from now on.'),
            title_exclude: words(100, 100).optional().describe('Drop a posting whose title has one of these words.'),
            max_age_days: z.number().int().min(0).max(3650).optional().describe('Drop postings older than this at fetch; 0 = off.'),
            locations: words(50, 100).optional().describe("Where the operator can work, e.g. ['USA', 'Massachusetts', " +
                "'remote']. Each entry is a country (its name, ISO code or a common alias such as 'UK'), a region of " +
                "countries ('North America', 'Americas') or a US state (its name or two-letter code; a two-letter code is " +
                "always a US state, so 'CA' is California). A country keeps postings anywhere in it, a state only postings " +
                "in that state; a US posting that names no state is kept. 'remote' also keeps a remote posting that names " +
                "no place outside the list. A city or an area ('Boston', 'Bay Area') is refused, by name: ask the " +
                'operator for the state or country. Replaces the whole list; [] stops checking location.'),
            work_authorization: z.enum(['', ...WORK_AUTHORIZATIONS]).optional(),
            security_clearance: z.enum(['', ...SECURITY_CLEARANCES]).optional()
                .describe("The highest clearance the operator holds. 'none' cuts postings that require one; " +
                    "any other counts as enough for every posting; '' stops checking clearance."),
            exclude_internships: z.boolean().optional(),
            exclude_contract: z.boolean().optional()
                .describe('Skip contract, part-time and temporary roles (decided from the job title).'),
            min_base_salary: z.number().int().min(MIN_SALARY).max(MAX_SALARY).nullable().optional().describe('The lowest ' +
                'annual base salary the operator accepts, in USD. Cuts a posting only when it states an annual base pay ' +
                'range whose top is lower; no stated salary, a single figure, hourly pay, total compensation or another ' +
                'currency is kept. null = no salary check.'),
            education: z.array(z.record(z.string(), z.string())).optional().describe('Rows of {degree, field}; ' +
                "degree is one of none, high school, associate, bachelor's, master's, phd. The highest one is " +
                "what the requirements stage compares against a posting's required degree; [] stops checking degree."),
            experience: z.array(z.record(z.string(), z.unknown())).optional().describe('Rows of {title, company, ' +
                'years}; years is a number the operator states. No rule cuts on them; triage reads them as context.'),
            max_required_years: z.number().int().min(0).max(60).nullable().optional().describe('The most years of ' +
                'experience a posting may require; triage cuts one that requires more. Ask the operator for the ' +
                'number, never derive it from experience. null = no experience cut; 0 cuts every posting that ' +
                'requires any years.'),
            target_roles: words(30, 200).optional().describe('The roles the operator wants most. Triage needs at ' +
                'least one: with none it does not run, and postings wait in progress.'),
            open_to: words(30, 200).optional().describe('Other work the operator would accept. Triage can cut a ' +
                'posting whose main work is in neither target_roles nor open_to, so ask for every kind they would take.'),
            not_interested: words(30, 200).optional().describe('Work the operator does not want. One main duty ' +
                'in this list can be enough for triage to cut a posting, even if the rest matches.'),
        }),
        annotations: WRITE,
    }, (a) => write(async () => {
        const body = Object.fromEntries(Object.entries(a).filter(([, v]) => v !== undefined))
        if (!Object.keys(body).length) throw new ToolInputError('Give at least one profile field')
        return { candidate_profile: data(await setCandidateProfile(body, 'mcp')) }
    }))

    server.registerTool('set_source_settings', {
        description: 'Change the source settings, only as the operator asks. Omitted settings keep their value; ' +
            'feed_categories replaces the whole list. A change applies from the next pass, with no restart; the ' +
            'worker checks the interval every hour. The answer has the settings now stored, `unchanged`, and ' +
            '`operator_steps`: what the operator still has to do on the worker\'s machine, so tell them each one. The AI ' +
            'provider, its keys and its caps cannot be set here: the operator sets them in the web, Settings.',
        // Strict: a provider key or a misspelled setting is refused by name, not dropped.
        inputSchema: z.strictObject({
            feeds_enabled: z.boolean().optional().describe('The Simplify feed: a public listing stream; each listing is ' +
                'fetched from its own board.'),
            feed_categories: z.array(z.string()).optional().describe('Keep a feed listing only in one of these Simplify ' +
                "categories, each the exact name (the default is ['Software', 'AI/ML/Data', 'Quant']). At least one while the feed is on; at most " +
                `${MAX_FEED_CATEGORIES}, each at most ${MAX_FEED_CATEGORY_CHARS} characters.`),
            browser_sources: z.boolean().optional().describe('Fetch the boards whose source is browser, and read a Workday ' +
                'board behind a bot wall, in a headless Chromium. The worker needs Playwright for it. Off, the browser boards are skipped.'),
            pass_interval_hours: z.number().int().refine((n) => (PASS_INTERVALS as readonly number[]).includes(n),
                `must be one of ${PASS_INTERVALS.join(', ')}`).optional().describe(`Hours between passes: one of ${PASS_INTERVALS.join(', ')}.`),
        }),
        annotations: WRITE,
    }, (a) => write(async () => {
        if (!Object.values(a).some((v) => v !== undefined)) throw new ToolInputError('Give at least one source setting')
        const { unchanged } = data(await saveSourceSettings(a, 'mcp'))
        return { ...await sourceSettingsView(), unchanged }
    }))

    server.registerTool('add_source', {
        description: 'Add a company board to the watchlist; the worker fetches it from its next pass. ' +
            'Give the careers/job `url` (preferred: the web resolves it with the same resolver as the ' +
            'Sources tab) or `source` + `slug`, not both. Known-ATS boards only; a site that needs a custom ' +
            'recipe fails with that message (the onboard-board skill sets one up: it needs a coding agent and a ' +
            "checkout of the repository on the operator's machine, so a hosted client cannot). A careers page that may be a Phenom " +
            "board is tried as one. Fails with the web UI's message on " +
            "an unknown source, an invalid slug, or a duplicate. The worker reads the board's list once before " +
            'it is added (this call waits up to 40 seconds for it): a 404, a board that lists no postings, a ' +
            'fetch error or no answer from the worker is refused with the reason, and nothing is added. ' +
            'Tell the operator the reason; adding the board all the same (`add_anyway`) is theirs to decide. ' +
            'If your client timed out first, the board may have been added anyway: list_sources before ' +
            "retrying (a retry then fails as 'already on the watchlist').",
        inputSchema: {
            name: z.string().min(1).max(300),
            url: z.string().max(2000).optional().describe("The company's careers or job URL; the web resolves it to a board."),
            source: z.string().max(40).optional().describe('Known ATS board, e.g. greenhouse, lever, ashby, workday.'),
            slug: z.string().max(300).optional().describe('Board identifier from the careers URL; for phenom "{host}/{domain}", for oracle "{host}/{site}".'),
            add_anyway: z.boolean().optional().describe('Add a board whose check was refused or got no answer in the last hour. ' +
                'Only when the operator says so, after you told them the reason; never on your own. With no such check, ' +
                'the board is checked as usual. No effect on a board guessed from a careers page: that one must pass.'),
        },
        annotations: WRITE,
    }, ({ name, url, source, slug, add_anyway }) => write(async () => {
        if (url && (source || slug)) throw new ToolInputError('give url, or source and slug, not both')
        if (!url && !(source && slug)) throw new ToolInputError('give url, or both source and slug')
        // The web resolves and validates first (slug guard, duplicate), so the worker only
        // ever fetches a board the web would accept.
        const ask = { url, source, slug, name }
        const board = data(await addToWatchlist({ ...ask, dryRun: true }, 'mcp'))
        const refusedBefore = add_anyway && !board.guessed ? (await lastBoardCheck(board))?.reason : null
        if (!refusedBefore) {
            const reason = await checkBoard({ source: board.source, slug: board.slug, name: board.name })
            if (reason) throw new ToolInputError(`${board.source}/${board.slug} not added: ${board.guessed ? guessRefused(reason) : reason}`)
        }
        const added = data(await addToWatchlist(ask, 'mcp'))
        return { source: sourceView(added), ...(refusedBefore && { warning: `Added without a passing board check: ${refusedBefore}` }) }
    }))

    server.registerTool('remove_source', {
        description: 'Stop fetching a watchlist board. Already-fetched postings stay. The removed row is ' +
            "returned (its recipe only as has_recipe) and kept whole in web's Activity, where the operator can put it back.",
        inputSchema: { source_id: id.describe('id from list_sources.') },
        annotations: REMOVE,
    }, ({ source_id }) => write(async () => ({
        removed: sourceView(data(await removeFromWatchlist(source_id, 'mcp'))),
    })))
}
