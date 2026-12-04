// Runs once when the Next.js server starts. With MCP_PORT set, it also starts the MCP
// listener (lib/mcp/listen.ts) in this process, so the tools call the same actions and
// Prisma client as the web. MCP_HOST defaults to loopback; the container sets 0.0.0.0 and
// compose publishes the port on the host's loopback only.
export async function register() {
    if (process.env.NEXT_RUNTIME === 'nodejs' && process.env.MCP_PORT) {
        const g = globalThis as unknown as { mcpListener?: boolean }
        if (g.mcpListener) return // dev reloads re-run register
        g.mcpListener = true
        const { startMcpListener } = await import('@/lib/mcp/listen')
        // A listener that cannot bind (the port taken) exits the process, so the container
        // restarts instead of serving the web with MCP dead. In dev, edits to lib/mcp/ need a
        // restart: the listener holds the handler it was started with.
        startMcpListener(Number(process.env.MCP_PORT), process.env.MCP_HOST || '127.0.0.1')
            .on('error', () => process.exit(1))
    }
}
