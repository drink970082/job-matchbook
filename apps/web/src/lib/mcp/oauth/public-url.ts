import { prisma } from '@/lib/db'

// The public URL (#421, design section 5.1): the https URL at which a tunnel the operator runs
// exposes the MCP listener. Normally an origin of its own (https://box.example.ts.net); else a
// path prefix on a hostname whose root another app owns (https://box.example.ts.net/ats). It is the
// OAuth issuer, and itself plus /mcp is the resource. Both come from this setting alone, never from
// a request's Host or X-Forwarded-* headers. Unset, OAuth is off and the listener answers /mcp only.

export const PUBLIC_URL_KEY = 'public_url'
const MAX_CHARS = 200
// One or more path segments of unreserved characters; none starts with a dot, so neither `.`,
// `..` nor `.well-known` can be one, and nothing a URL parser would rewrite can appear.
const PREFIX = /^(\/[A-Za-z0-9_~-][A-Za-z0-9._~-]*)+$/

export interface PublicUrl {
    url: string // the issuer: https://host or https://host/prefix, no trailing slash
    origin: string // https://host
    prefix: string // '' or /prefix
    resource: string // <url>/mcp, the canonical resource
    mcpPath: string // <prefix>/mcp
    prmPath: string // RFC 9728: /.well-known/oauth-protected-resource<prefix>/mcp
    prmRootPath: string | null // /.well-known/oauth-protected-resource, own origin only
    asmPath: string // RFC 8414: /.well-known/oauth-authorization-server<prefix>
    resourceMetadataUrl: string // <origin><prmPath>, named in the 401 challenge
}

// The public URL a user typed, in its one canonical form, or why it is refused.
export function parsePublicUrl(input: unknown): { url: PublicUrl } | { error: string } {
    const raw = typeof input === 'string' ? input.trim() : ''
    const refuse = (error: string) => ({ error })
    if (!raw || raw.length > MAX_CHARS) return refuse(`Give an https URL of at most ${MAX_CHARS} characters`)
    if (!/^https:\/\//i.test(raw)) return refuse('The public URL must start with https://')
    if (/[?#\s\\]/.test(raw)) return refuse('The public URL has no query, fragment, space or backslash')
    let u: URL
    try {
        u = new URL(raw)
    } catch {
        return refuse('This is not a URL')
    }
    if (u.username || u.password) return refuse('The public URL has no user name or password')
    if (u.port) return refuse('Hosted AI clients reach port 443 only: leave the port out')
    // A DNS name, as the URL parser leaves it (lower case, punycode): an IPv4 address in any notation
    // comes out dotted-decimal and IPv6 bracketed, so neither passes, nor does a name with no dot.
    const labels = u.hostname.split('.')
    if (/^\d+(\.\d+){3}$/.test(u.hostname) || labels.length < 2
        || !labels.every((l) => l.length <= 63 && /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(l))) {
        return refuse('The public URL needs a DNS host name, such as box.example.ts.net: not an IP address')
    }
    // The path as typed, after the host: a parser would resolve `..` or decode, so check the raw text.
    const slash = raw.indexOf('/', 'https://'.length)
    const typedPath = slash === -1 ? '' : raw.slice(slash)
    const prefix = typedPath === '/' ? '' : typedPath.replace(/\/$/, '')
    if (prefix && (!PREFIX.test(prefix) || u.pathname.replace(/\/$/, '') !== prefix)) {
        return refuse('A path prefix is letters, digits and - . _ ~ between slashes, such as /ats')
    }
    return { url: publicUrlOf(`https://${u.host}`, prefix) }
}

function publicUrlOf(origin: string, prefix: string): PublicUrl {
    const prmPath = `/.well-known/oauth-protected-resource${prefix}/mcp`
    return {
        url: origin + prefix, origin, prefix,
        resource: `${origin}${prefix}/mcp`,
        mcpPath: `${prefix}/mcp`,
        prmPath,
        prmRootPath: prefix ? null : '/.well-known/oauth-protected-resource',
        asmPath: `/.well-known/oauth-authorization-server${prefix}`,
        resourceMetadataUrl: origin + prmPath,
    }
}

// The stored public URL, null when none is set. A stored value that no longer parses is none: OAuth
// stays off rather than serving documents for a URL nobody could save today. A failed read throws.
export async function readPublicUrl(): Promise<PublicUrl | null> {
    const row = await prisma.app_settings.findUnique({ where: { key: PUBLIC_URL_KEY }, select: { value: true } })
    if (!row) return null
    const parsed = parsePublicUrl(row.value)
    return 'url' in parsed && parsed.url.url === row.value ? parsed.url : null
}
