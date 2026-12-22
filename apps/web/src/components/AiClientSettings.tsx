import { CopyBlock } from './CopyBlock'
import type { McpTemplates } from '@/lib/mcp/templates'

// "Connect an AI client" in Settings: there whether or not setup is complete, so a second
// client, or a text needed again, is always found. The setup checklist links here.
export function AiClientSettings({ templates }: { templates: McpTemplates }) {
    return (
        <section id="ai-client" className="scroll-mt-6 space-y-4">
            <div>
                <h2 className="text-xl font-semibold">Connect an AI client</h2>
                <p className="text-sm text-muted-foreground">
                    An AI client (Claude, ChatGPT, Codex, Gemini CLI) can set this tool up with you, read the postings that were
                    kept, and record your applications. It is optional, you can connect more than one, and it is not the AI
                    provider below, which evaluates the postings.
                </p>
            </div>
            <details>
                <summary className="cursor-pointer text-sm font-medium">Connection templates</summary>
                <div className="mt-2 space-y-3 text-sm text-muted-foreground">
                    <p>
                        This app serves MCP at <code>http://127.0.0.1:3001/mcp</code>. A client sends the value
                        of <code>ATS_API_KEY_READ_WRITE</code> from your <code>.env</code> as a Bearer key,
                        or <code>ATS_API_KEY_READ</code> for the read tools only.
                    </p>
                    <CopyBlock label="Claude Code" text={templates['claude-code.txt']} />
                    <CopyBlock label="Claude Desktop (claude_desktop_config.json, bridged by npx mcp-remote)" text={templates['claude-desktop.json']} />
                    <CopyBlock label="Codex CLI" text={templates['codex.txt']} />
                    <CopyBlock label="Gemini CLI" text={templates['gemini-cli.txt']} />
                    <CopyBlock label="ChatGPT (Secure MCP Tunnel)" text={templates['chatgpt.txt']} />
                </div>
            </details>
            <details>
                <summary className="cursor-pointer text-sm font-medium">Texts to give your client</summary>
                <div className="mt-2 space-y-3 text-sm text-muted-foreground">
                    <p>Paste one into a chat with your client, with your own words in place of each &lt;...&gt;.</p>
                    <CopyBlock wrap label="Set me up" text={templates['prompt-set-me-up.txt']} />
                    <CopyBlock wrap label="Fill in my profile, from my resumes if I attach them" text={templates['prompt-fill-in-profile.txt']} />
                    <p>
                        The profile text also works in a client that is not connected: it then prints each field for you to paste
                        below. A resume goes only to that client; Job Matchbook neither gets nor stores it.
                    </p>
                    <CopyBlock wrap label="Log an application" text={templates['prompt-log-application.txt']} />
                    <CopyBlock wrap label="Update statuses from my email" text={templates['prompt-update-from-email.txt']} />
                    <CopyBlock wrap label="Catch up from older email: every application still at Applied" text={templates['prompt-catch-up-from-email.txt']} />
                </div>
            </details>
        </section>
    )
}
