import { readFileSync } from 'node:fs'
import path from 'node:path'

// The texts Settings, "Connect an AI client", offers to copy: how to connect each client, and
// what to ask it (apps/web/templates/mcp, plain text, shared with docs/SETUP.md). The second
// kind says the rules of the server instructions (server.ts) in the user's words. Read at
// request time; the Docker image copies the directory.
const TEMPLATE_FILES = ['claude-code.txt', 'claude-desktop.json', 'codex.txt', 'gemini-cli.txt', 'chatgpt.txt', 'claude-ai.txt',
    'prompt-set-me-up.txt', 'prompt-fill-in-profile.txt', 'prompt-log-application.txt',
    'prompt-update-from-email.txt', 'prompt-catch-up-from-email.txt', 'prompt-suggest-companies.txt'] as const

export type McpTemplates = Record<(typeof TEMPLATE_FILES)[number], string>

// The address the files are written with, and the default install's.
const DEFAULT_MCP_URL = 'http://127.0.0.1:3001/mcp'

// The address a client on this machine reaches: compose publishes the container's port 3001 on
// MCP_PUBLISH_PORT (the root `.env`); without compose the listener's own MCP_PORT is the port.
export function mcpUrl(env: Record<string, string | undefined> = process.env): string {
    const port = [env.MCP_PUBLISH_PORT, env.MCP_PORT].find((p) => /^\d{1,5}$/.test(p ?? ''))
    return port ? `http://127.0.0.1:${port}/mcp` : DEFAULT_MCP_URL
}

export function getMcpTemplates(): McpTemplates {
    const dir = path.join(process.cwd(), 'templates', 'mcp')
    const url = mcpUrl()
    return Object.fromEntries(TEMPLATE_FILES.map((f) =>
        [f, readFileSync(path.join(dir, f), 'utf8').replaceAll(DEFAULT_MCP_URL, url)])) as McpTemplates
}
