import { ConnectedClients } from './ConnectedClients'
import { ConnectionTemplates } from './ConnectionTemplates'
import { CopyBlock } from './CopyBlock'
import { SectionHead } from './ProfileEditors'
import type { McpTemplates } from '@/lib/mcp/templates'

// "Connect an AI client" in Settings: there whether or not setup is complete, so a second
// client, or a text needed again, is always found. The setup checklist links here.
export function AiClientSettings({ templates, url }: { templates: McpTemplates; url: string }) {
    return (
        <section className="space-y-6">
            <SectionHead id="ai-client-head" title="AI client" more="It is optional, and you can connect more than one. It is not the AI provider, which evaluates the postings.">
                Claude, ChatGPT, Codex or Gemini CLI can set this up with you, read the kept postings and record your applications.
            </SectionHead>
            <div className="space-y-3">
                <CopyBlock wrap label="Set me up" text={templates['prompt-set-me-up.txt']} />
                <details>
                    <summary className="cursor-pointer text-sm font-medium">More texts to give your client</summary>
                    <div className="mt-3 space-y-3 text-sm text-muted-foreground">
                        <p>Put your own words in place of each &lt;...&gt;.</p>
                        <CopyBlock wrap label="Fill in my profile, from my resumes if I attach them" text={templates['prompt-fill-in-profile.txt']} />
                        <CopyBlock wrap label="Suggest companies to watch" text={templates['prompt-suggest-companies.txt']} />
                        <p>
                            These two also work in a client that is not connected: the first prints each field for you to paste into
                            Settings, the second the careers URLs to paste in Companies. A resume goes only to that client; Job
                            Matchbook neither gets nor stores it.
                        </p>
                        <CopyBlock wrap label="Log an application" text={templates['prompt-log-application.txt']} />
                        <CopyBlock wrap label="Update statuses from my email" text={templates['prompt-update-from-email.txt']} />
                        <CopyBlock wrap label="Catch up from older email: every application still at Applied" text={templates['prompt-catch-up-from-email.txt']} />
                    </div>
                </details>
            </div>
            <div className="space-y-4 border-t pt-6">
                <h3 className="text-base font-semibold">Connect one</h3>
                <ConnectedClients templates={templates} />
            </div>
            <details>
                <summary className="cursor-pointer text-sm font-medium">Connection templates</summary>
                <div className="mt-2 space-y-3 text-sm text-muted-foreground">
                    <p>
                        This app serves MCP at <code>{url}</code>. A new key comes with these
                        texts filled in; here, put yours in place of <code>&lt;key&gt;</code>.
                    </p>
                    <ConnectionTemplates templates={templates} />
                </div>
            </details>
        </section>
    )
}
