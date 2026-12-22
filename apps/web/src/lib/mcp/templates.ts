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

export function getMcpTemplates(): McpTemplates {
    const dir = path.join(process.cwd(), 'templates', 'mcp')
    return Object.fromEntries(TEMPLATE_FILES.map((f) => [f, readFileSync(path.join(dir, f), 'utf8')])) as McpTemplates
}
