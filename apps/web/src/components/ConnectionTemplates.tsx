import { CopyBlock } from './CopyBlock'
import type { McpTemplates } from '@/lib/mcp/templates'

const CLIENTS = [
    ['claude-code.txt', 'Claude Code'],
    ['claude-desktop.json', 'Claude Desktop (claude_desktop_config.json, bridged by npx mcp-remote)'],
    ['codex.txt', 'Codex CLI'],
    ['gemini-cli.txt', 'Gemini CLI'],
    ['chatgpt.txt', 'ChatGPT (Secure MCP Tunnel)'],
] as const

// The text that connects each client, with `clientKey` in place of <key> when there is one to show.
export function ConnectionTemplates({ templates, clientKey }: { templates: McpTemplates; clientKey?: string }) {
    return (
        <>
            {CLIENTS.map(([file, label]) => (
                <CopyBlock key={file} label={label} text={clientKey ? templates[file].replaceAll('<key>', clientKey) : templates[file]} />
            ))}
        </>
    )
}
