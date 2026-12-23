import { createServer, type Server } from 'node:http'
import { getRequestListener } from '@hono/node-server'
import { handleMcpRequest } from '@/lib/mcp/server'

// The MCP listener: its own port, separate from the web origin, so a tunnel pointed at it
// reaches /mcp and nothing else of the web app (#209 note, decision 4). Started by
// src/instrumentation.ts when MCP_PORT is set.
export function startMcpListener(port: number, host: string): Server {
    // One argument only: the listener passes its bindings second, which are not the CIMD fetch.
    const server = createServer(getRequestListener((req) => handleMcpRequest(req)))
    server.on('listening', () => console.log(`MCP listening on ${host}:${port}`))
    server.on('error', (e) => console.error(`MCP listener on ${host}:${port} failed: ${e.message}`))
    return server.listen(port, host)
}
