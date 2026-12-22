import Link from 'next/link'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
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
                    <Step done={steps.aiClient} title={<>Connect an AI client in <Link className="underline" href="/settings#ai-client">Settings</Link> (recommended)</>}>
                        <p>
                            The intended way to set up and run this tool is an AI client (ChatGPT, Claude, Codex or
                            Gemini CLI): it can interview you for your requirements, add boards, log applications and
                            update statuses from your email. Settings has the commands that connect it and texts to
                            give it. Everything below also works here without one.
                        </p>
                    </Step>
                    <Step done={steps.requirements} title={<>Fill in your candidate profile in <Link className="underline" href="/settings">Settings</Link></>}>
                        The requirements stage cuts a posting that fails one of your requirements, before triage reads it.
                    </Step>
                    <Step done={steps.sources} title={<>Add at least one company board in <Link className="underline" href="/sources">Sources</Link></>} />
                    <Step done={steps.triage} title={<>Set up triage in <Link className="underline" href="/settings">Settings</Link></>}>
                        Add target roles to your profile, and to Open to all other work you would accept: a posting
                        whose main work is in neither list can be cut. If you want an experience cut, set the most years
                        of experience a posting may require. Triage then reads each posting that passed your
                        requirements against them and keeps or cuts it. Without a target role, those postings wait,
                        in progress.
                    </Step>
                    <Step done={steps.first_fetch} title="Wait for the first fetch">
                        <p>The worker fetches your boards on its next pass; postings then show under Jobs.</p>
                        <div className="mt-2"><RunPassButton /></div>
                    </Step>
                    <Step done={steps.provider} title={<>Choose the AI provider in <Link className="underline" href="/settings">Settings</Link></>}>
                        The default provider serves both the requirements stage and triage. The worker fetches
                        without one, but you need it before you can confirm your profile.
                    </Step>
                    <Step done={steps.confirmed} title="Review what your profile lets through, then confirm it">
                        <p>
                            Until you confirm, the worker only fetches, which costs nothing: no model reads a
                            posting and no requirement cuts one. Your title filters and maximum posting age do
                            apply: a posting outside them is dropped, not stored. Check what was dropped and why
                            below, then adjust the profile in{' '}
                            <Link className="underline" href="/settings">Settings</Link>. After you confirm, the waiting
                            postings are evaluated once, under the profile you confirmed.
                        </p>
                        {intake?.latest_pass ? (
                            <div className="my-3 max-w-md text-foreground">
                                <p className="mb-2 font-medium">
                                    Your filters let {intake.in_progress.toLocaleString('en-US')} posting(s)
                                    through so far; they are evaluated after you confirm, a capped number per pass.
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
