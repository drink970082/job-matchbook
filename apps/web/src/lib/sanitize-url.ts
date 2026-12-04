// Secret query values out of a URL the MCP server returns.
const SECRET_QUERY_KEYS = new Set([
    'token', 'accesstoken', 'authtoken', 'auth', 'authorization', 'apikey', 'key',
    'secret', 'clientsecret', 'signature', 'sig', 'password', 'passwd',
    'credential', 'credentials', 'accesskey', 'jwt',
])

function isSecretKey(key: string): boolean {
    const normalized = key.replace(/[^a-z0-9]/gi, '').toLowerCase()
    return SECRET_QUERY_KEYS.has(normalized) ||
        ['token', 'secret', 'apikey', 'signature', 'credential'].some((suffix) => normalized.endsWith(suffix))
}

// Replaces the value of every conventional secret query key; the rest of the URL stays.
export function sanitizeUrl(raw: string): string {
    try {
        const url = new URL(raw)
        const query = new URLSearchParams()
        for (const [key, value] of url.searchParams) query.append(key, isSecretKey(key) ? '[REDACTED]' : value)
        url.search = query.toString()
        return url.toString()
    } catch {
        // A URL that does not parse: match the query by hand, a percent-encoded key decoded
        // leniently (a stray `%` stays, as URLSearchParams and Python's unquote leave it).
        return raw.replace(/([?&])([^=&#]+)=([^&#]*)/g, (part, separator: string, key: string) => {
            const decoded = key.replace(/%([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
            return isSecretKey(decoded) ? `${separator}${key}=[REDACTED]` : part
        })
    }
}
