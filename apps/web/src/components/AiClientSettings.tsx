'use client'

import { ConnectClient } from './ConnectClient'
import { ConnectedClients, useClients } from './ConnectedClients'
import { CopyBlock } from './CopyBlock'
import { SectionHead } from './ProfileEditors'
import type { McpTemplates } from '@/lib/mcp/templates'

// "AI client" in Settings: there whether or not setup is complete, so a second
// client, or a text needed again, is always found.
export function AiClientSettings({ templates, url }: { templates: McpTemplates; url: string }) {
    const clients = useClients()
    return (
        <section className="space-y-6">
            <SectionHead id="ai-client-head" title="AI client" more="It is optional, and you can connect more than one. It is not the AI provider, which evaluates the postings.">
                Your own AI can set this up with you, read the kept postings and record your applications.
            </SectionHead>
            <div className="space-y-4">
                <h3 className="text-base font-semibold">Which one do you use?</h3>
                <ConnectClient templates={templates} url={url} clients={clients} />
            </div>
            <div className="space-y-3 border-t pt-6">
                <h3 className="text-base font-semibold">Connected</h3>
                <ConnectedClients clients={clients} />
            </div>
            <div className="space-y-3 border-t pt-6">
                <h3 className="text-base font-semibold">What to tell it</h3>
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
        </section>
    )
}
