import type { PublicUrl } from '@/lib/mcp/oauth/public-url'

// The Settings check of a public URL (#421, design section 7): from the web, ask the URL for what a
// hosted client asks first, so a broken tunnel shows before a vendor's dialog fails. Each of the
// three answers proves one route: the protected resource metadata, the authorization server
// metadata, and /mcp's challenge. No redirect is followed, each answer is read up to 64 KB within
// 5 s, and nothing is logged. What another server answered is quoted only as a short string.

export interface CheckLine { what: string; ok: boolean; detail: string }
export interface CheckResult { ok: boolean; lines: CheckLine[]; note: string }

// The check runs from this machine, where a tailnet name (*.ts.net) can resolve inside the tailnet.
export const CHECK_NOTE = 'This check runs from this machine, where the name can resolve inside a private network such as ' +
    'your tailnet: ok means the routes answer, not that the internet reaches them. To be sure, open the first address ' +
    'above from a device off that network, such as a phone on mobile data.'

const TIMEOUT_MS = 5_000
const MAX_BYTES = 64 * 1024
const QUOTE_CHARS = 120

type Fetch = (url: string, init: RequestInit) => Promise<Response>

const quote = (v: unknown) => (typeof v === 'string' ? JSON.stringify(v.slice(0, QUOTE_CHARS)) : 'nothing')

async function readCapped(res: Response): Promise<string | null> {
    if (!res.body) return ''
    const reader = res.body.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > MAX_BYTES) {
            await reader.cancel().catch(() => {})
            return null
        }
        chunks.push(value)
    }
    return new TextDecoder().decode(Buffer.concat(chunks))
}

async function ask(fetchFn: Fetch, url: string, init: RequestInit): Promise<{ res: Response; body: string | null } | string> {
    try {
        const res = await fetchFn(url, { ...init, redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) })
        return { res, body: await readCapped(res) }
    } catch (e) {
        return (e as Error)?.name === 'TimeoutError' ? `no answer within ${TIMEOUT_MS / 1000} s` : 'no answer: the name does not resolve, or nothing listens there'
    }
}

async function document(fetchFn: Fetch, url: string, what: string, matches: (doc: Record<string, unknown>) => string | null): Promise<CheckLine> {
    const got = await ask(fetchFn, url, { method: 'GET', headers: { accept: 'application/json' } })
    if (typeof got === 'string') return { what, ok: false, detail: got }
    if (got.res.status !== 200) return { what, ok: false, detail: `answered ${got.res.status}, not 200: the tunnel does not route this path here` }
    let doc: unknown
    try {
        doc = got.body === null ? null : JSON.parse(got.body)
    } catch {
        doc = null
    }
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return { what, ok: false, detail: 'answered 200, but not with a JSON document' }
    const wrong = matches(doc as Record<string, unknown>)
    return wrong ? { what, ok: false, detail: wrong } : { what, ok: true, detail: 'reachable, and it names this public URL' }
}

export async function checkPublicUrlAt(pub: PublicUrl, fetchFn: Fetch = fetch): Promise<CheckResult> {
    const other = 'another server answers this path'
    const lines = [
        await document(fetchFn, pub.resourceMetadataUrl, `Protected resource metadata (${pub.resourceMetadataUrl})`, (d) => {
            if (d.resource !== pub.resource) return `names ${quote(d.resource)} as its resource, not ${quote(pub.resource)}: ${other}`
            const servers = d.authorization_servers
            const first = Array.isArray(servers) ? servers[0] : undefined
            return first === pub.url ? null : `names ${quote(first)} as its authorization server: ${other}`
        }),
        await document(fetchFn, pub.origin + pub.asmPath, 'Authorization server metadata', (d) =>
            d.issuer === pub.url ? null : `names ${quote(d.issuer)} as its issuer, not ${quote(pub.url)}: ${other}`),
        await (async (): Promise<CheckLine> => {
            const what = 'MCP endpoint'
            const got = await ask(fetchFn, pub.resource, {
                method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: '{}' })
            if (typeof got === 'string') return { what, ok: false, detail: got }
            const challenge = got.res.headers.get('www-authenticate') ?? ''
            if (got.res.status === 401 && challenge.includes(`resource_metadata="${pub.resourceMetadataUrl}"`)) {
                return { what, ok: true, detail: 'reachable, and it asks for sign-in at this public URL' }
            }
            return { what, ok: false, detail: `answered ${got.res.status} without this server's sign-in challenge: the tunnel does not route ${pub.mcpPath} here` }
        })(),
    ]
    return { ok: lines.every((l) => l.ok), lines, note: CHECK_NOTE }
}
