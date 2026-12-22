// Does this application belong to this posting? (#241). Pure, the only implementation:
// the web form, Mark Applied and MCP suggest_application_links all use it.
//
//   url      same posting: the two URLs identify the same page
//   title    same company and the same title, normalized
//   company  same company, another title: a picker, never a suggestion
//
// A match is a suggestion for one human click. The one exception is a new application
// whose URL matches exactly one stored posting: it is linked when created (#321,
// postingsByUrl in application-rules.ts). Title similarity is not a match signal (in the
// sample, every company-matched pair at 0.55-0.83 was a different role): it only orders
// the company picker. There is no date gate: a posting is often first fetched after the
// apply date.

export type Match = 'url' | 'title' | 'company'
const ORDER: Record<Match, number> = { url: 0, title: 1, company: 2 }
export function byMatch(a: Match, b: Match): number {
    return ORDER[a] - ORDER[b]
}
export interface MatchApplication { company_name: string; job_title: string; application_url?: string | null }
export interface MatchPosting { company_name: string; job_title: string; job_url?: string | null }

// "D.E. Shaw", "D. E. Shaw" and "DE Shaw" are one name: dots and apostrophes vanish and
// runs of single letters join. Other punctuation separates words.
function words(raw: string): string[] {
    const flat = raw.normalize('NFKC').toLowerCase().replace(/&/g, ' and ').replace(/[.'’]/g, '')
    const out: string[] = []
    let joined = false
    for (const w of flat.split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean)) {
        const single = /^\p{L}$/u.test(w)
        if (single && joined) out[out.length - 1] += w
        else out.push(w)
        joined = single
    }
    return out
}

const LEGAL = new Set(['inc', 'incorporated', 'llc', 'ltd', 'limited', 'corp', 'corporation', 'co', 'company',
    'lp', 'plc', 'group', 'holdings', 'technologies', 'the', 'and']) // 'and' is left by "& Co."

// Legal words go from the end (and a leading "the"); a name made only of them keeps one.
export function normalizeCompany(raw: string): string {
    const w = words(raw)
    if (w.length > 1 && w[0] === 'the') w.shift()
    while (w.length > 1 && LEGAL.has(w[w.length - 1])) w.pop()
    return w.join(' ')
}

// Equal, or one name inside the other on word boundaries ("Point72" in "Point72 Asset
// Management").
export function sameCompany(a: string, b: string): boolean {
    return sameName(normalizeCompany(a), normalizeCompany(b))
}

function sameName(x: string, y: string): boolean {
    return !!x && !!y && (` ${x} `.includes(` ${y} `) || ` ${y} `.includes(` ${x} `))
}

// Parentheticals are kept as words, and so are + and #: "(C++)" and "(C#)" and
// "(Python)" can be different requisitions.
export function normalizeTitle(raw: string): string {
    return raw.normalize('NFKC').toLowerCase().replace(/['’]/g, '').split(/[^\p{L}\p{M}\p{N}+#]+/u).filter(Boolean).join(' ')
}

// Two applications with one key are the same application, unless each is linked to its own
// posting (#244). A name that normalizes to nothing is compared as written.
export function duplicateKey(a: { company_name: string; job_title: string }): string {
    return JSON.stringify([normalizeCompany(a.company_name) || a.company_name.trim(), normalizeTitle(a.job_title) || a.job_title.trim()])
}

export const TRACKING = /^(utm_.*|gh_src|src|source|ref|referrer|lever-source.*|lever-origin)$/i

// The page a URL names: scheme, trailing slash and tracking parameters dropped. Query
// values and a fragment holding a digit are kept: many boards carry the posting id there
// (`/careers?gh_jid=123`, `/#/jobs/123`), and without it every posting of the board is
// one URL.
export function urlIdentity(raw: string | null | undefined): string | null {
    let u: URL
    try {
        u = new URL(String(raw ?? '').trim())
    } catch {
        return null
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
    const ids = [...u.searchParams].filter(([k, v]) => /\d/.test(v) && !TRACKING.test(k))
        .map(([k, v]) => `${k}=${v}`).sort()
    return `${u.host}${u.pathname.replace(/\/+$/, '')}?${ids.join('&')}${/\d/.test(u.hash) ? u.hash : ''}`
}

// Each row is normalized once, however many rows it is compared with (the whole-list view
// is every unlinked application against every stored posting).
interface Keys { url: string | null; company: string; title: string }
const cache = new WeakMap<object, Keys>()
function keysOf(row: { company_name: string; job_title: string }, url: string | null | undefined): Keys {
    let k = cache.get(row)
    if (!k) {
        k = { url: urlIdentity(url), company: normalizeCompany(row.company_name), title: normalizeTitle(row.job_title) }
        cache.set(row, k)
    }
    return k
}

export function matchOf(app: MatchApplication, posting: MatchPosting): Match | null {
    const a = keysOf(app, app.application_url)
    const p = keysOf(posting, posting.job_url)
    if (a.url && a.url === p.url) return 'url'
    if (!sameName(a.company, p.company)) return null
    return a.title && a.title === p.title ? 'title' : 'company'
}

// Shared words over all words (Dice), for ordering only.
export function titleSimilarity(a: string, b: string): number {
    const x = new Set(normalizeTitle(a).split(' '))
    const y = new Set(normalizeTitle(b).split(' '))
    return (2 * [...x].filter((w) => y.has(w)).length) / (x.size + y.size)
}

// The postings an application may belong to, best first: match, then title similarity,
// then newest.
export function rankPostings<P extends MatchPosting & { id: number }>(app: MatchApplication, postings: P[]): Array<P & { match: Match }> {
    return postings.flatMap((p) => {
        const match = matchOf(app, p)
        return match ? [{ ...p, match, similarity: titleSimilarity(app.job_title, p.job_title) }] : []
    }).sort((a, b) => byMatch(a.match, b.match) || b.similarity - a.similarity || b.id - a.id)
        .map(({ similarity: _s, ...p }) => p as unknown as P & { match: Match })
}

// The application a posting is probably already recorded as: a url or title match only.
export function bestApplication<A extends MatchApplication & { id: number }>(posting: MatchPosting, apps: A[]): (A & { match: 'url' | 'title' }) | null {
    let best: (A & { match: 'url' | 'title' }) | null = null
    for (const a of apps) {
        const match = matchOf(a, posting)
        if ((match === 'url' || match === 'title') && (!best || byMatch(match, best.match) < 0
            || (match === best.match && a.id > best.id))) best = { ...a, match }
    }
    return best
}
