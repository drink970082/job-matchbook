/**
 * JSON-RPC calls to the web MCP server (lib/mcp/server.ts), in process, for the
 * integration suite. A key of null sends no Authorization header.
 */
import { handleMcpRequest } from '@/lib/mcp/server'

export const READ = 'read-key-0123456789'
export const RW = 'rw-key-0123456789'

export function post(body: unknown, key: string | null = READ, path = '/mcp', method = 'POST') {
    const headers: Record<string, string> = {
        'content-type': 'application/json', accept: 'application/json, text/event-stream',
    }
    if (key) headers.authorization = `Bearer ${key}`
    return new Request(`http://127.0.0.1:3001${path}`, {
        method, headers, body: method === 'POST' ? JSON.stringify(body) : undefined,
    })
}

export const rpc = (method: string, params: unknown = {}) => ({ jsonrpc: '2.0', id: 1, method, params })

async function result(method: string, params: unknown, key: string) {
    const res = await handleMcpRequest(post(rpc(method, params), key))
    expect(res.status).toBe(200)
    return res.json()
}

export async function listTools(key = READ) {
    return (await result('tools/list', {}, key)).result.tools as Array<{ name: string; annotations: Record<string, unknown> }>
}

export async function listPrompts(key = READ) {
    return ((await result('prompts/list', {}, key)).result.prompts as Array<{ name: string }>).map((p) => p.name).sort()
}

// A prompt's first message text, or the JSON-RPC error message.
export async function getPrompt(name: string, args: Record<string, string> = {}, key = READ) {
    const body = await result('prompts/get', { name, arguments: args }, key)
    return body.error ? String(body.error.message) : String(body.result.messages[0].content.text)
}

export async function instructions(key = READ) {
    const body = await result('initialize', {
        protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'jest', version: '0' },
    }, key)
    return body.result.instructions as string
}

// A tool result: structuredContent on success, the error text otherwise.
export async function call(name: string, args: Record<string, unknown> = {}, key = READ) {
    const body = await result('tools/call', { name, arguments: args }, key)
    if (body.error) return { isError: true, text: String(body.error.message), data: undefined as any }
    const r = body.result
    return { isError: r.isError === true, text: String(r.content?.[0]?.text ?? ''), data: r.structuredContent as any }
}
