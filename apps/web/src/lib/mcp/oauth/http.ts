// What the authorization server's handlers share: capped body reads and fixed-text answers. No answer
// or log line here carries a request body, a token or a header (#421, design section 5.3).

export const NO_STORE = { 'Cache-Control': 'no-store', Pragma: 'no-cache' }

// An OAuth error (RFC 6749 section 5.2, RFC 7591 section 3.2.2), with fixed text.
export function oauthError(status: number, error: string, description: string, headers: Record<string, string> = {}): Response {
    return Response.json({ error, error_description: description }, { status, headers: { ...NO_STORE, ...headers } })
}

export const tooMany = (retry: string) => oauthError(429, 'temporarily_unavailable', 'Too many requests; try again in a minute', { 'Retry-After': retry })

// The body as text, or null when it is larger than `max` bytes: a flood cannot make the process
// buffer an unbounded body.
export async function readCapped(req: Request, max: number): Promise<string | null> {
    const declared = Number(req.headers.get('content-length'))
    if (declared > max) return null
    if (!req.body) return ''
    const reader = req.body.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > max) {
            await reader.cancel().catch(() => {})
            return null
        }
        chunks.push(value)
    }
    return new TextDecoder().decode(Buffer.concat(chunks))
}

const mediaType = (req: Request) => (req.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()

// A form body (application/x-www-form-urlencoded), or null: another media type, too large, or a
// parameter sent twice (RFC 6749 section 3.1: a parameter must not be included more than once).
export async function readForm(req: Request, max = 8 * 1024): Promise<URLSearchParams | null> {
    if (mediaType(req) !== 'application/x-www-form-urlencoded') return null
    const text = await readCapped(req, max)
    if (text === null) return null
    const form = new URLSearchParams(text)
    const names = [...form.keys()]
    return new Set(names).size === names.length ? form : null
}

// A JSON object body, or null.
export async function readJson(req: Request, max = 16 * 1024): Promise<Record<string, unknown> | null> {
    if (mediaType(req) !== 'application/json') return null
    const text = await readCapped(req, max)
    if (text === null) return null
    try {
        const v: unknown = JSON.parse(text)
        return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
    } catch {
        return null
    }
}

export const methodNotAllowed = (allow: string) =>
    Response.json({ error: 'Method not allowed' }, { status: 405, headers: { Allow: allow, ...NO_STORE } })
