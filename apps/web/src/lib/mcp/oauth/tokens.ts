import { createHash, randomBytes } from 'node:crypto'
import { prisma } from '@/lib/db'
import { KEY_SCOPES, type KeyScope } from '@/lib/client-keys'

// OAuth tokens (#421, design section 5.3). A token is 256 random bits, so its SHA-256 is all that is
// stored, and a lookup by that hash is the comparison: no stored value is compared with the sent one.
// Nothing here logs a token, its hash or a header.

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex')
export const newToken = () => randomBytes(32).toString('base64url')

export const CODE_TTL_MS = 60_000
export const ACCESS_TTL_MS = 3600_000
export const GRANT_IDLE_MS = 90 * 24 * 3600_000
const LAST_USED_MS = 60_000

// Why a grant was revoked by the authorization server itself, in its audit row.
export type RevokeReason = 'code_replayed' | 'refresh_replayed' | 'client_revoked'

// Revokes a grant and deletes its tokens, with one audit row the first time. The actor is 'mcp': the
// request came through the MCP listener, from a client, not from the operator in the web.
export async function revokeGrantFor(grantId: number, reason: RevokeReason): Promise<void> {
    const grant = await prisma.oauth_grants.findUnique({ where: { id: grantId } })
    if (!grant) return
    const client = await prisma.oauth_clients.findUnique({ where: { client_id: grant.client_id }, select: { client_name: true } })
    const at = new Date().toISOString()
    let host: string | null = null
    try {
        host = new URL(grant.redirect_uri).host || null
    } catch { /* a stored URI that does not parse names no host */ }
    await prisma.$transaction(async (tx) => {
        const { count } = await tx.oauth_grants.updateMany({ where: { id: grantId, revoked_at: null }, data: { revoked_at: at } })
        await tx.oauth_tokens.deleteMany({ where: { grant_id: grantId } })
        if (count) {
            await tx.audit_log.create({ data: { at, actor: 'mcp', action: 'revoke', entity: 'oauth_grants', entity_id: grantId,
                payload: JSON.stringify({ client_name: client?.client_name ?? grant.client_id, redirect_host: host, scope: grant.scope, reason }) } })
        }
    })
}

// Whether a grant may still mint or use tokens for `resource`: not revoked, approved for it, used
// within 90 days. A malformed date parses to NaN, which no comparison passes.
export function grantIsLive(grant: { revoked_at: string | null; resource: string; created_at: string; last_used_at: string | null },
    resource: string, now = Date.now()): boolean {
    return grant.revoked_at === null && grant.resource === resource && now - Date.parse(grant.last_used_at ?? grant.created_at) < GRANT_IDLE_MS
}

// The scope an access token grants on `resource` (the canonical resource of the current public URL),
// or null: not an access token, expired, its grant revoked, unused for 90 days, or approved for
// another resource. A failed read throws: no caller may take it as a scope.
export async function accessTokenScope(token: string, resource: string): Promise<KeyScope | null> {
    if (!token) return null
    const row = await prisma.oauth_tokens.findUnique({ where: { token_hash: hashToken(token) } })
    const now = Date.now()
    // A malformed date parses to NaN, which no comparison passes: such a row is dead.
    if (!row || row.kind !== 'access' || row.used_at !== null || !(Date.parse(row.expires_at) > now)) return null
    const grant = await prisma.oauth_grants.findUnique({ where: { id: row.grant_id } })
    if (!grant || !grantIsLive(grant, resource, now)) return null
    const scope = KEY_SCOPES.find((s) => s === grant.scope)
    if (!scope) return null
    if (!grant.last_used_at || !(now - Date.parse(grant.last_used_at) < LAST_USED_MS)) {
        try {
            await prisma.oauth_grants.updateMany({ where: { id: grant.id }, data: { last_used_at: new Date(now).toISOString() } })
        } catch (e) {
            // Bookkeeping beside an authorized request: a failed write must not refuse it.
            console.error('the use of an OAuth grant was not recorded:', e)
        }
    }
    return scope
}
