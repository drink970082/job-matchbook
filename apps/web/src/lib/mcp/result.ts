// A tool's answer (lib/mcp/server.ts, lib/mcp/write-tools.ts): structured data, or an error.

// A failure the caller can act on. Anything else is reported without its text, so a driver
// message or a database path never reaches the client.
export class ToolInputError extends Error {}

// BigInt (a raw COUNT) does not serialize; JSON round-trip leaves plain data.
const plain = (data: unknown) =>
    JSON.parse(JSON.stringify(data, (_k, v) => (typeof v === 'bigint' ? Number(v) : v))) as Record<string, unknown>

export async function run(work: () => Promise<Record<string, unknown>>, kind: 'read' | 'write' = 'read') {
    try {
        const data = plain(await work())
        return { content: [{ type: 'text' as const, text: JSON.stringify(data) }], structuredContent: data }
    } catch (e) {
        const known = e instanceof ToolInputError
        if (!known) console.error(`MCP ${kind} failed (${e instanceof Error ? e.constructor.name : typeof e})`)
        const text = known ? e.message : `ATS ${kind} failed; check the server process and database configuration`
        return { content: [{ type: 'text' as const, text }], isError: true }
    }
}

// An action's {success:false} is an answer for the caller, as /api/v1 returns it.
export function data<T>(res: { success: true; data: T } | { success: false; error: string } | { success: boolean; data?: T; error?: string }): T {
    if (!res.success) throw new ToolInputError(res.error ?? 'request failed')
    return res.data as T
}
