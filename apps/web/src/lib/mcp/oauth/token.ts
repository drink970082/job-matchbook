import { createHash } from 'node:crypto'
import { prisma } from '@/lib/db'
import type { PublicUrl } from '@/lib/mcp/oauth/public-url'
import { count as countFailure, retryAfter, spent, type Limited } from '@/lib/mcp/oauth/limits'
import { methodNotAllowed, NO_STORE, oauthError, readForm, tooMany } from '@/lib/mcp/oauth/http'
import { findClient, secretMatches, type Client } from '@/lib/mcp/oauth/register'
import { ACCESS_TTL_MS, GRANT_IDLE_MS, grantIsLive, hashToken, newToken, revokeGrantFor } from '@/lib/mcp/oauth/tokens'

// The token endpoint and revocation (#421, design sections 5.2 and 5.3; RFC 6749, RFC 7009, OAuth 2.1).
// A code is redeemed once, with its PKCE verifier, by the client and redirect URI it was issued to; a
// second try revokes its grant. A refresh token is rotated on every use, and presenting a rotated one
// revokes the whole grant, except by the same client within 30 s of its rotation: that is a retry whose
// answer was lost, or two requests that raced, and it is rotated again. Access tokens live an hour and work only for the canonical resource. Every
// failure is a fixed RFC 6749 code, and nothing logs a token, a code or a body.

const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/ // RFC 7636 section 4.1
const KEEP_DEAD_MS = 24 * 3600_000 // a dead code or access token is kept a day, so a replay is still known
export const REFRESH_GRACE_MS = 30_000

// Only failures count against the endpoint's limit: a success needs a 256-bit token, code or secret,
// so a flood of junk never delays a valid request. Past the limit a failure answers 429.
async function failuresLimited(counter: Limited, answer: () => Promise<Response>): Promise<Response> {
    const res = await answer()
    if (res.ok) return res
    if (spent(counter)) return tooMany(retryAfter(counter))
    countFailure(counter)
    return res
}

type Authenticated = { client: Client } | { error: Response }

const badClient = (basic: boolean) => ({ error: oauthError(401, 'invalid_client', 'Client authentication failed',
    basic ? { 'WWW-Authenticate': 'Basic realm="Job Matchbook"' } : {}) })

// RFC 6749 section 2.3: a public client names itself with client_id; a client with a secret sends it
// once, by HTTP Basic or in the body. A public client that sends a secret is refused, like a wrong one.
async function authenticate(req: Request, form: URLSearchParams): Promise<Authenticated> {
    const header = req.headers.get('authorization')
    let id = form.get('client_id')
    let secret = form.get('client_secret')
    const basic = !!header && /^basic\s/i.test(header)
    if (header && !basic) return badClient(false)
    if (basic) {
        if (secret !== null) return { error: oauthError(400, 'invalid_request', 'Use one way of client authentication') }
        let pair: string
        try {
            pair = Buffer.from(header.slice(6).trim(), 'base64').toString('utf8')
        } catch {
            return badClient(true)
        }
        const colon = pair.indexOf(':')
        if (colon < 0) return badClient(true)
        let user: string
        try {
            user = decodeURIComponent(pair.slice(0, colon).replace(/\+/g, ' '))
            secret = decodeURIComponent(pair.slice(colon + 1).replace(/\+/g, ' '))
        } catch {
            return badClient(true)
        }
        if (id !== null && id !== user) return badClient(true)
        id = user
    }
    const client = await findClient(id)
    if (!client) return badClient(basic)
    if (client.secret_hash ? !(secret !== null && secretMatches(client, secret)) : secret !== null && secret !== '') return badClient(basic)
    return { client }
}

const invalidGrant = () => oauthError(400, 'invalid_grant', 'The code or refresh token is invalid, expired, used or revoked')
const invalidTarget = () => oauthError(400, 'invalid_target', 'resource is not this server')
const s256 = (verifier: string) => createHash('sha256').update(verifier).digest('base64url')

// A new access token and refresh token for a grant, and the grant's use recorded.
async function issue(grant: { id: number; scope: string }, now: number): Promise<Response> {
    const access = newToken()
    const refresh = newToken()
    const at = new Date(now).toISOString()
    await prisma.$transaction([
        prisma.oauth_tokens.create({ data: { token_hash: hashToken(access), grant_id: grant.id, kind: 'access', expires_at: new Date(now + ACCESS_TTL_MS).toISOString() } }),
        prisma.oauth_tokens.create({ data: { token_hash: hashToken(refresh), grant_id: grant.id, kind: 'refresh', expires_at: new Date(now + GRANT_IDLE_MS).toISOString() } }),
        prisma.oauth_grants.update({ where: { id: grant.id }, data: { last_used_at: at } }),
    ])
    return Response.json({ access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL_MS / 1000, refresh_token: refresh, scope: grant.scope },
        { headers: NO_STORE })
}

export async function handleToken(req: Request, pub: PublicUrl): Promise<Response> {
    if (req.method !== 'POST') return methodNotAllowed('POST')
    return failuresLimited('token_failed', () => token(req, pub))
}

async function token(req: Request, pub: PublicUrl): Promise<Response> {
    const form = await readForm(req)
    if (!form) return oauthError(400, 'invalid_request', 'The body is form-urlencoded, at most 8 KB, each parameter once')
    const auth = await authenticate(req, form)
    if ('error' in auth) return auth.error
    const now = Date.now()
    await prisma.oauth_tokens.deleteMany({ where: { expires_at: { lt: new Date(now - KEEP_DEAD_MS).toISOString() } } })
    const resource = form.get('resource')
    const grantType = form.get('grant_type')
    if (grantType === 'authorization_code') return redeemCode(form, auth.client, pub, resource, now)
    if (grantType === 'refresh_token') return rotateRefresh(form, auth.client, pub, resource, now)
    return oauthError(400, 'unsupported_grant_type', 'grant_type is authorization_code or refresh_token')
}

async function redeemCode(form: URLSearchParams, client: Client, pub: PublicUrl, resource: string | null, now: number): Promise<Response> {
    const code = form.get('code')
    const verifier = form.get('code_verifier')
    const redirect = form.get('redirect_uri')
    if (!code || !verifier || !redirect) return oauthError(400, 'invalid_request', 'code, code_verifier and redirect_uri are required')
    const hash = hashToken(code)
    const row = await prisma.oauth_tokens.findUnique({ where: { token_hash: hash } })
    if (!row || row.kind !== 'code') return invalidGrant()
    // One use: the first try spends the code whatever it brings, and a second revokes what it minted.
    const { count } = await prisma.oauth_tokens.updateMany({ where: { token_hash: hash, used_at: null }, data: { used_at: new Date(now).toISOString() } })
    if (!count) {
        await revokeGrantFor(row.grant_id, 'code_replayed')
        return invalidGrant()
    }
    const grant = await prisma.oauth_grants.findUnique({ where: { id: row.grant_id } })
    if (!grant || !(Date.parse(row.expires_at) > now) || grant.client_id !== client.client_id || !grantIsLive(grant, pub.resource, now)) {
        return invalidGrant()
    }
    if (grant.redirect_uri !== redirect) return invalidGrant()
    if (!VERIFIER.test(verifier) || !row.code_challenge || s256(verifier) !== row.code_challenge) return invalidGrant()
    if (resource !== null && resource !== grant.resource) return invalidTarget()
    return issue(grant, now)
}

// The scope parameter of a refresh is not read: the grant's scope is what the operator approved, and
// the answer's `scope` says what it is (RFC 6749 section 5.1).
async function rotateRefresh(form: URLSearchParams, client: Client, pub: PublicUrl, resource: string | null, now: number): Promise<Response> {
    const token = form.get('refresh_token')
    if (!token) return oauthError(400, 'invalid_request', 'refresh_token is required')
    const hash = hashToken(token)
    const row = await prisma.oauth_tokens.findUnique({ where: { token_hash: hash } })
    if (!row || row.kind !== 'refresh') return invalidGrant()
    const grant = await prisma.oauth_grants.findUnique({ where: { id: row.grant_id } })
    if (!grant || grant.client_id !== client.client_id) return invalidGrant()
    const { count } = row.used_at === null
        ? await prisma.oauth_tokens.updateMany({ where: { token_hash: hash, used_at: null }, data: { used_at: new Date(now).toISOString() } })
        : { count: 0 }
    if (!count) {
        // Rotated already (by now, if two requests raced). Within the grace window the same client gets a
        // new pair, since the pair of the first rotation may never have reached it, and no plaintext is
        // kept to send that pair again. Later, someone holds a copy: the whole grant dies.
        const rotatedAt = Date.parse((await prisma.oauth_tokens.findUnique({ where: { token_hash: hash } }))?.used_at ?? '')
        if (!(now - rotatedAt < REFRESH_GRACE_MS)) {
            await revokeGrantFor(grant.id, 'refresh_replayed')
            return invalidGrant()
        }
    }
    if (!(Date.parse(row.expires_at) > now) || !grantIsLive(grant, pub.resource, now)) return invalidGrant()
    if (resource !== null && resource !== grant.resource) return invalidTarget()
    return issue(grant, now)
}

// RFC 7009: the client revokes a token of its own; the grant goes with it, every token included (a
// vendor's "disconnect"). An unknown token, or another client's, is a 200 that changes nothing.
export async function handleRevoke(req: Request): Promise<Response> {
    if (req.method !== 'POST') return methodNotAllowed('POST')
    return failuresLimited('revoke_failed', () => revoke(req))
}

async function revoke(req: Request): Promise<Response> {
    const form = await readForm(req)
    if (!form) return oauthError(400, 'invalid_request', 'The body is form-urlencoded, at most 8 KB, each parameter once')
    const auth = await authenticate(req, form)
    if ('error' in auth) return auth.error
    const token = form.get('token')
    if (!token) return oauthError(400, 'invalid_request', 'token is required')
    const row = await prisma.oauth_tokens.findUnique({ where: { token_hash: hashToken(token) } })
    const grant = row && await prisma.oauth_grants.findUnique({ where: { id: row.grant_id }, select: { id: true, client_id: true } })
    if (grant && grant.client_id === auth.client.client_id) await revokeGrantFor(grant.id, 'client_revoked')
    return new Response(null, { status: 200, headers: NO_STORE })
}
