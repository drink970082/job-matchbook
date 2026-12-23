import { createHash, timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { storedKeyScope } from '@/lib/client-keys'

// The key-scoped loopback write API (SPEC §7.2): one route, POST /api/v1/watchlist, for
// onboard-board's add script. A client key is a line of the env, ATS_API_KEY_READ (scope read)
// or ATS_API_KEY_READ_WRITE (scope read_write), or one made in Settings (lib/client-keys.ts).
// No key of either kind -> 503: the API is disabled, never open.
export type Scope = 'read' | 'read_write'

const digest = (s: string) => createHash('sha256').update(s).digest()
const same = (a: string, b: string) => timingSafeEqual(digest(a), digest(b))

// The credential of `Authorization: Bearer <value>`; the scheme in any case (RFC 6750). '' when none.
export const bearerOf = (req: Request) => /^Bearer (.+)$/i.exec(req.headers.get('authorization') || '')?.[1] ?? ''

// The scope a request's bearer key grants: null for a missing, wrong or revoked key, 'disabled'
// when there is no key at all. The MCP listener (lib/mcp/server.ts) authorizes with it too. An
// env key is answered without a database read. A failed read throws: no caller may take it as a scope.
export async function keyScope(req: Request): Promise<Scope | 'disabled' | null> {
    const rw = process.env.ATS_API_KEY_READ_WRITE || ''
    const read = process.env.ATS_API_KEY_READ || ''
    const key = bearerOf(req)
    if (rw && same(key, rw)) return 'read_write'
    if (read && same(key, read)) return 'read'
    const stored = await storedKeyScope(key)
    return stored === 'none' ? (rw || read ? null : 'disabled') : stored
}

// A route here writes, so it needs the read_write scope.
async function authorize(req: Request): Promise<NextResponse | null> {
    const scope = await keyScope(req)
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

function failed(e: unknown): NextResponse {
    console.error('/api/v1 request failed:', e)
    return NextResponse.json({ error: 'ATS web failed; see the web server log' }, { status: 500 })
}

// Auth -> parse -> run one action. An action's {success:false} and an ApiInputError are
// 400s with their own text, so the API reports exactly what the UI would. Anything else
// thrown is unexpected (a database failure): its text can name the database path, so it is
// logged here and the caller gets a 500 with a fixed message.
export async function write(
    req: Request,
    run: (body: Record<string, unknown>) => Promise<Result>,
): Promise<NextResponse> {
    try {
        const denied = await authorize(req)
        if (denied) return denied
    } catch (e) {
        return failed(e)
    }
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
        return failed(e)
    }
}

// Optional string fields only: anything else is rejected rather than coerced.
export function str(body: Record<string, unknown>, key: string): string | undefined {
    const v = body[key]
    if (v === undefined || v === null) return undefined
    if (typeof v !== 'string') throw new ApiInputError(`${key} must be a string`)
    return v
}
