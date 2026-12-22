import { CopyBlock } from './CopyBlock'
import type { McpTemplates } from '@/lib/mcp/templates'

const CLIENTS = [
    ['claude-code.txt', 'Claude Code'],
    ['claude-desktop.json', 'Claude Desktop (claude_desktop_config.json, bridged by npx mcp-remote)'],
    ['codex.txt', 'Codex CLI'],
    ['gemini-cli.txt', 'Gemini CLI'],
    ['chatgpt.txt', 'ChatGPT (Secure MCP Tunnel)'],
    ['claude-ai.txt', 'claude.ai (custom connector, through the public URL below)'],
] as const

// The text that connects each client, with `clientKey` in place of <key> when there is one to show,
// and the public URL in place of <public URL> once one is set.
export function ConnectionTemplates({ templates, clientKey, publicUrl }: { templates: McpTemplates; clientKey?: string; publicUrl?: string | null }) {
    const fill = (text: string) => {
        const keyed = clientKey ? text.replaceAll('<key>', clientKey) : text
        return publicUrl ? keyed.replaceAll('<public URL>/mcp', `${publicUrl}/mcp`) : keyed
    }
    return (
        <>
            {CLIENTS.map(([file, label]) => <CopyBlock key={file} label={label} text={fill(templates[file])} />)}
        </>
    )
}
