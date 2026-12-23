import Link from 'next/link'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { SettingsLink } from '@/lib/use-settings-section'
import { ConfirmProfileButton } from './ConfirmProfileButton'
import { RunPassButton } from './RunPassButton'
import { Funnel, latestPassTitle } from './IntakeFunnel'
import type { getSetupStatus } from '@/lib/setup-actions'

type Setup = Awaited<ReturnType<typeof getSetupStatus>>
type Steps = Setup['steps']

function Step({ done, title, children }: { done: boolean; title: React.ReactNode; children?: React.ReactNode }) {
    return (
        <li className="space-y-1">
            <div className="flex items-baseline gap-2 text-sm">
                <span aria-label={done ? 'done' : 'to do'} className={done ? 'text-emerald-600' : 'text-muted-foreground'}>
                    [{done ? 'x' : ' '}]
                </span>
                <span className={done ? 'text-muted-foreground line-through' : 'font-medium'}>{title}</span>
            </div>
            {!done && children && <div className="ml-7 text-sm text-muted-foreground">{children}</div>}
        </li>
    )
}

// Setup checklist (#211), shown until the required steps are done. Every step but the
// first can be done on the web alone; the first is recommended, not required.
export function Onboarding({ steps, intake, wouldCut = null, profileVersion }:
    { steps: Steps; intake: Setup['intake']; wouldCut?: number | null; profileVersion: Setup['profileVersion'] }) {
    return (
        <Card>
            <CardHeader className="pb-2"><CardTitle className="text-lg">Get set up</CardTitle></CardHeader>
            <CardContent>
                <ol className="space-y-3">
                    <Step done={steps.aiClient} title={<>Connect an AI client in <SettingsLink section="ai-client">Settings</SettingsLink> (recommended)</>}>
                        <p>
                            The intended way to set up and run this tool is an AI client (ChatGPT, Claude, Codex or
                            Gemini CLI): it can interview you for your requirements, add boards, log applications and
                            update statuses from your email. Settings has the commands that connect it and texts to
                            give it. Everything below also works here without one.
                        </p>
                    </Step>
                    <Step done={steps.requirements && steps.triage} title={<>Say what you need and what you want in <SettingsLink section="requirements">Settings</SettingsLink></>}>
                        <p>
                            <SettingsLink section="requirements">What you need</SettingsLink>: at least one requirement, such as your places, work authorization or
                            highest degree. A posting that states it fails one is cut.
                        </p>
                        <p>
                            <SettingsLink section="work">Work you want</SettingsLink>: at least one target role, and in Open to all other work you would accept. A
                            posting whose main work is in neither list can be cut. If you want an experience cut, set
                            the most years of experience a posting may require.
                        </p>
                    </Step>
                    <Step done={steps.sources} title={<>Add at least one company board in <Link className="underline" href="/companies">Companies</Link></>} />
                    <Step done={steps.provider} title={<>Choose one AI provider in <SettingsLink section="provider">Settings</SettingsLink></>}>
                        One provider and, if it needs one, its key: it reads each new posting against your profile.
                        The worker fetches without one, but you need it before you can confirm your profile.
                    </Step>
                    <Step done={steps.first_fetch} title="Wait for the first fetch">
                        <p>The worker fetches your boards on its next run; postings then show under Jobs.</p>
                        <div className="mt-2"><RunPassButton /></div>
                    </Step>
                    <Step done={steps.confirmed} title="Review what your profile lets through, then confirm it">
                        <p>
                            Until you confirm, the worker only fetches, which costs nothing: no model reads a
                            posting and no requirement cuts one. Your title filters and maximum posting age do
                            apply: a posting outside them is dropped, not stored. Check what was dropped and why
                            below, then adjust the profile in{' '}
                            <SettingsLink section="work">Settings</SettingsLink>. After you confirm, the waiting
                            postings are evaluated once, under the profile you confirmed.
                        </p>
                        {intake?.latest_pass ? (
                            <div className="my-3 max-w-md text-foreground">
                                <p className="mb-2 font-medium">
                                    Your filters let {intake.in_progress.toLocaleString('en-US')} posting(s)
                                    through so far; they are evaluated after you confirm, a capped number per run.
                                    {wouldCut ? ` Your current requirements would cut ${wouldCut.toLocaleString('en-US')} of them for free first.` : ''}
                                </p>
                                <Funnel title={latestPassTitle(intake.latest_pass)} funnel={intake.latest_pass} />
                            </div>
                        ) : null}
                        {steps.first_fetch && !steps.requirements && <p>Set at least one requirement before you confirm.</p>}
                        {steps.first_fetch && !steps.provider && <p>Choose the AI provider before you confirm.</p>}
                        {steps.first_fetch && steps.requirements && steps.provider && profileVersion !== null && <ConfirmProfileButton version={profileVersion} />}
                    </Step>
                </ol>
                {steps.confirmed && <div className="mt-4"><RunPassButton /></div>}
            </CardContent>
        </Card>
    )
}
