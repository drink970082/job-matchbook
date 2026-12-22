import { createHash } from 'node:crypto'
import { prisma } from '@/lib/db'
import { KEY_SCOPES, type KeyScope } from '@/lib/client-keys'

// OAuth access tokens on /mcp (#421, design section 5.3). A token is 256 random bits, so its SHA-256
// is all that is stored, and a lookup by that hash is the comparison: no stored value is compared
// with the sent one. Nothing here logs a token, its hash or a header.

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex')

export const GRANT_IDLE_MS = 90 * 24 * 3600_000
const LAST_USED_MS = 60_000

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
    if (!grant || grant.revoked_at !== null || grant.resource !== resource) return null
    if (!(now - Date.parse(grant.last_used_at ?? grant.created_at) < GRANT_IDLE_MS)) return null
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
