import { createHash, timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'

// The key-scoped loopback write API (SPEC §7.2): one route, POST /api/v1/watchlist, for
// onboard-board's add script. Keys come from the env: ATS_API_KEY_READ (scope read) and
// ATS_API_KEY_READ_WRITE (scope read_write). No key configured -> 503: the API is
// disabled, never open.
export type Scope = 'read' | 'read_write'

const digest = (s: string) => createHash('sha256').update(s).digest()
const same = (a: string, b: string) => timingSafeEqual(digest(a), digest(b))

// The scope a request's bearer key grants: null for a missing or wrong key, 'disabled'
// when no key is configured. The MCP listener (lib/mcp/server.ts) authorizes with it too.
export function keyScope(req: Request): Scope | 'disabled' | null {
    const rw = process.env.ATS_API_KEY_READ_WRITE || ''
    const read = process.env.ATS_API_KEY_READ || ''
    if (!rw && !read) return 'disabled'
    const m = /^Bearer (.+)$/.exec(req.headers.get('authorization') || '')
    const key = m?.[1] ?? ''
    return rw && same(key, rw) ? 'read_write' : read && same(key, read) ? 'read' : null
}

// A route here writes, so it needs the read_write scope.
function authorize(req: Request): NextResponse | null {
    const scope = keyScope(req)
    if (scope === 'disabled') return NextResponse.json({ error: 'API disabled: no key configured' }, { status: 503 })
    if (!scope) return NextResponse.json({ error: 'Invalid or missing API key' }, { status: 401 })
    if (scope !== 'read_write') {
        return NextResponse.json({ error: 'Key lacks read_write scope' }, { status: 403 })
    }
    return null
}

type Result = { success: boolean; error?: string; data?: unknown }

// A request the route refuses on purpose (a malformed field): a 400 with its text.
export class ApiInputError extends Error {}

// Auth -> parse -> run one action. An action's {success:false} and an ApiInputError are
// 400s with their own text, so the API reports exactly what the UI would. Anything else
// thrown is unexpected (a database failure): its text can name the database path, so it is
// logged here and the caller gets a 500 with a fixed message.
export async function write(
    req: Request,
    run: (body: Record<string, unknown>) => Promise<Result>,
): Promise<NextResponse> {
    const denied = authorize(req)
    if (denied) return denied
    let body: Record<string, unknown>
    try {
        const parsed = await req.json()
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error()
        body = parsed
    } catch {
        return NextResponse.json({ error: 'Body must be a JSON object' }, { status: 400 })
    }
    try {
        const res = await run(body)
        return res.success
            ? NextResponse.json({ data: res.data ?? null })
            : NextResponse.json({ error: res.error }, { status: 400 })
    } catch (e) {
        if (e instanceof ApiInputError) return NextResponse.json({ error: e.message }, { status: 400 })
        console.error('/api/v1 request failed:', e)
        return NextResponse.json({ error: 'ATS web failed; see the web server log' }, { status: 500 })
    }
}

// Optional string fields only: anything else is rejected rather than coerced.
export function str(body: Record<string, unknown>, key: string): string | undefined {
    const v = body[key]
    if (v === undefined || v === null) return undefined
    if (typeof v !== 'string') throw new ApiInputError(`${key} must be a string`)
    return v
}
