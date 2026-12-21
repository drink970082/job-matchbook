// A careers or job URL -> the watchlist (source, slug) (#208). The TS port of the
// worker's feed/resolve.py shapes, widened to board URLs (no job id), for the sources a
// watchlist row can hold. One fixture (worker/tests/fixtures/board-url-cases.json) runs
// in both suites so the two resolvers cannot drift on the shapes they share. Pure: no
// I/O, so the Sources form resolves as the user types and /api/v1/watchlist reuses it.

export interface ResolvedBoard { source: string; slug: string }

const GREENHOUSE_HOSTS = new Set(['boards.greenhouse.io', 'job-boards.greenhouse.io', 'job-boards.eu.greenhouse.io'])
const SLUG_FIRST_HOSTS: Record<string, string> = {
    'jobs.lever.co': 'lever',
    'jobs.ashbyhq.com': 'ashby',
    'jobs.smartrecruiters.com': 'smartrecruiters',
    'careers.smartrecruiters.com': 'smartrecruiters',
    'apply.workable.com': 'workable',
}
// Boards addressed by a subdomain: {slug}.pinpointhq.com, {slug}.icims.com.
const SUBDOMAIN_HOSTS: Record<string, string> = { 'pinpointhq.com': 'pinpoint', 'icims.com': 'icims' }
const LOCALE = /^[a-z]{2}(-[A-Za-z]{2})?$/
// The watchlist's slug rule (addToWatchlist). Ashby and SmartRecruiters name boards
// by company name ("Rose Rocket"), which the worker puts in an API path, so single inner
// spaces are allowed there only; no source allows a space at a host position.
const SPACED_SOURCES = new Set(['ashby', 'smartrecruiters'])
// A source addressed by a subdomain takes one host label: a '/' would end the host and a
// '.' is never part of a board name there (the resolver below refuses nested names too).
const SUBDOMAIN_SOURCES = new Set(Object.values(SUBDOMAIN_HOSTS))
export const SLUG_OK = (slug: string, source = '') =>
    (SPACED_SOURCES.has(source) ? /^[A-Za-z0-9._/-]+( [A-Za-z0-9._/-]+)*$/ : /^[A-Za-z0-9._/-]+$/).test(slug)
    && !slug.includes('..') && !slug.startsWith('/') && !slug.endsWith('/') && !slug.includes('//')
    && !(SUBDOMAIN_SOURCES.has(source) && /[./]/.test(slug))
// A first path segment that is a route on that source's hosts, not a company slug.
const ROUTE_SEGMENT: Record<string, string> = { greenhouse: 'embed', workable: 'j', smartrecruiters: 'oneclick-ui' }
const HOST_LABEL = /^[a-z0-9_-]+$/

function decode(s: string): string | null {
    try { return decodeURIComponent(s) } catch { return null }
}

export function resolveBoardUrl(raw: string | null | undefined): ResolvedBoard | null {
    let u: URL
    try {
        u = new URL(String(raw ?? '').trim())
    } catch {
        return null
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
    const host = u.hostname.toLowerCase()
    // URL() repairs a host (percent-encoded, non-ASCII, after "\\" or one slash); the worker does not.
    const typed = /^https?:\/\/(?:[^/?#]*@)?([^/?#:]*)/i.exec(String(raw).trim())?.[1]
    if (typed?.toLowerCase() !== host) return null
    const parts = u.pathname.split('/').filter(Boolean)
    // Single-segment slugs never contain '/' (a decoded %2F); workday's is built below.
    const board = (source: string, slug: string | null | undefined, multi = false) =>
        (slug && SLUG_OK(slug, source) && (multi || !slug.includes('/'))
            && slug.toLowerCase() !== ROUTE_SEGMENT[source] ? { source, slug } : null)

    if (GREENHOUSE_HOSTS.has(host)) {
        // boards.greenhouse.io/embed/job_board?for=acme names the board in a query param.
        if (parts[0] === 'embed') return board('greenhouse', u.searchParams.get('for'))
        return board('greenhouse', parts[0] && decode(parts[0]))
    }
    if (SLUG_FIRST_HOSTS[host]) return board(SLUG_FIRST_HOSTS[host], parts[0] && decode(parts[0]))

    for (const [suffix, source] of Object.entries(SUBDOMAIN_HOSTS)) {
        if (host.endsWith(`.${suffix}`)) {
            const sub = host.slice(0, -suffix.length - 1)
            return board(source, sub && !sub.includes('.') && sub !== 'www' ? sub : null)
        }
    }

    // {tenant}.{dc}.myworkdayjobs.com/[locale/]{site}[/job/...] -> "tenant/dc/site": the
    // site is the segment before `job` (as resolve.py), else the first non-locale segment.
    if (host.endsWith('.myworkdayjobs.com')) {
        const labels = host.split('.')
        if (labels.length < 4 || !labels.slice(0, 2).every((l) => HOST_LABEL.test(l))) return null
        const job = parts.indexOf('job')
        const site = job > 0 ? parts[job - 1] : parts.find((p) => !LOCALE.test(p))
        return site && !LOCALE.test(site) && site.toLowerCase() !== 'wday' && !site.includes('/')
            ? board('workday', `${labels[0]}/${labels[1]}/${site}`, true) : null
    }
    return null
}

// What to tell the user of a site that is no board we can name (the web and MCP).
export const NEEDS_RECIPE = 'This site needs a custom recipe - set it up from your AI client with the onboard-board skill.'
// A guess the check did not confirm, and how to add a Phenom board whose domain was guessed wrong.
export const NOT_PHENOM = 'The address does not say what the site runs on, so it was tried as a Phenom board. If it is one, give ' +
    'https://{host}/api/pcsx/search?domain={domain}, the request its job list makes. If not, it needs a custom recipe: use the ' +
    'onboard-board skill from your AI client.'

// A site the rule above cannot name that may be a Phenom board (#558). Phenom runs on the
// company's own host, so no address proves it: only the worker's board check does. Two things
// point at one: its list request (`/api/pcsx/...?domain=acme.com`), and a careers page. The slug
// is "{host}/{domain}" (fetch/phenom.py). `guessed`: the address names no domain, so the last two
// labels of the host stand in, and the board may be added only once the check passed.
export function maybePhenom(raw: string | null | undefined): (ResolvedBoard & { guessed: boolean }) | null {
    if (resolveBoardUrl(raw)) return null
    let u: URL
    try {
        u = new URL(String(raw ?? '').trim())
    } catch {
        return null
    }
    const labels = u.hostname.toLowerCase().split('.')
    if (!/^https?:$/.test(u.protocol) || u.port || labels.length < 2 || !/^[a-z][a-z0-9-]*$/.test(labels[labels.length - 1])) return null
    const parts = u.pathname.split('/').filter(Boolean)
    const api = parts[0] === 'api' && parts[1] === 'pcsx'
    if (!api && !parts.includes('careers') && !labels.includes('careers')) return null
    // A known platform's own host is not a company's: its URL was refused for another reason.
    if ([...GREENHOUSE_HOSTS, ...Object.keys(SLUG_FIRST_HOSTS), ...Object.keys(SUBDOMAIN_HOSTS), 'myworkdayjobs.com']
        .some((h) => labels.join('.') === h || labels.join('.').endsWith(`.${h}`))) return null
    const named = u.searchParams.get('domain')?.trim().toLowerCase()
    const slug = `${labels.join('.')}/${named || labels.slice(-2).join('.')}`
    return SLUG_OK(slug, 'phenom') && slug.split('/').length === 2 ? { source: 'phenom', slug, guessed: !named } : null
}

// A display name from a slug: "acme-robotics" -> "Acme Robotics"; workday uses the tenant,
// phenom ("{host}/{domain}") the domain.
export function nameFromSlug(slug: string, source = ''): string {
    const base = source === 'phenom' ? slug.split('/')[1].split('.')[0] : slug.split('/')[0]
    return base.replace(/[-_.]+/g, ' ').trim().replace(/\b\w/g, (c) => c.toUpperCase())
}
