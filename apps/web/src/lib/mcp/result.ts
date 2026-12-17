import { Prisma } from '@prisma/client'

// A tool's answer (lib/mcp/server.ts, lib/mcp/write-tools.ts): structured data, or an error.

// A failure the caller can act on. Anything else is reported without its text, so a driver
// message or a database path never reaches the client.
export class ToolInputError extends Error {}

// BigInt (a raw COUNT) does not serialize; JSON round-trip leaves plain data.
const plain = (data: unknown) =>
    JSON.parse(JSON.stringify(data, (_k, v) => (typeof v === 'bigint' ? Number(v) : v))) as Record<string, unknown>

// What the server log gets of an unexpected failure: the error itself, with its stack. Prisma's
// argument errors quote every argument of the call, notes and descriptions too, so of those
// only the first line (the call), the last (what is wrong with it) and the stack are kept. What
// is left can name the database path and a column; a JSON error quotes a few characters of the
// text it could not read. No key is in an error: a request's headers never reach a tool.
export function loggable(e: unknown): unknown {
    if (!(e instanceof Prisma.PrismaClientValidationError)) return e
    const lines = e.message.trim().split('\n')
    const stack = (e.stack ?? '').split('\n').filter((line) => /^\s+at /.test(line))
    return [`${e.name}: ${lines[0]} ${lines.length > 1 ? lines.at(-1) : ''}`.trim(), ...stack].join('\n')
}

export async function run(work: () => Promise<Record<string, unknown>>, kind: 'read' | 'write' = 'read') {
    try {
        const data = plain(await work())
        return { content: [{ type: 'text' as const, text: JSON.stringify(data) }], structuredContent: data }
    } catch (e) {
        const known = e instanceof ToolInputError
        if (!known) console.error(`MCP ${kind} failed:`, loggable(e))
        const text = known ? e.message : `ATS ${kind} failed; check the server process and database configuration`
        return { content: [{ type: 'text' as const, text }], isError: true }
    }
}

// An action's {success:false} is an answer for the caller.
export function data<T>(res: { success: true; data: T } | { success: false; error: string } | { success: boolean; data?: T; error?: string }): T {
    if (!res.success) throw new ToolInputError(res.error ?? 'request failed')
    return res.data as T
}
