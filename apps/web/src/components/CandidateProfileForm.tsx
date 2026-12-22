'use client'

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { getCandidateProfile, setCandidateProfile } from '@/lib/profile-actions'
import {
    BLANK_PROFILE, DEGREES, FIELD_LABELS, MAX_PREFERENCES, PROFILE_FIELDS, SECURITY_CLEARANCES, WORK_AUTHORIZATIONS, type Education, type Experience,
    type ProfileField, type ProfileFields, type ProfileView, highestDegree, locationsToReplace, refusedLocations, sameValue,
    validateProfilePatch,
} from '@/lib/candidate-profile'
import { Help, ListEditor } from './ProfileEditors'
import { answer, failedOnServer } from '@/lib/answer'
import { useShownProfile } from './ShownProfile'
import { X } from 'lucide-react'
import { toast } from 'sonner'

const isRemote = (l: string) => l.trim().toLowerCase() === 'remote'
const lines = (t: string) => t.split('\n').map((l) => l.trim()).filter(Boolean)

const label = (f: ProfileField) => `"${FIELD_LABELS[f]}"`
const named = (message: string) => message.replace(/^\w+/, (k) => (k in FIELD_LABELS ? label(k as ProfileField) : k))

// A blank is "not set", never 0; text that is no whole number goes on as text, which the validation refuses.
const wholeNumber = (t: string) => (t.trim() === '' ? null : /^\d+$/.test(t.trim()) ? Number(t) : t)

const DEGREE_LABELS: Record<(typeof DEGREES)[number], string> = {
    none: 'No degree', 'high school': 'High school', associate: 'Associate',
    "bachelor's": "Bachelor's", "master's": "Master's", phd: 'PhD',
}
const CLEARANCE_LABELS: Record<(typeof SECURITY_CLEARANCES)[number], string> = {
    none: 'I have none (skip postings that require one)', confidential: 'Confidential', secret: 'Secret',
    'top secret': 'Top Secret', 'ts/sci': 'TS/SCI',
}

// A select with "(do not check)" first. A stored value outside the options is shown, marked:
// the worker's passes fail on it, and Save refuses it until another is chosen.
function Choice({ id, value, onChange, options }: {
    id: string; value: string; onChange: (v: string) => void; options: readonly (readonly [string, string])[]
}) {
    const stored = value.trim().toLowerCase()
    const known = !stored || options.some(([v]) => v === stored)
    const selected = known ? stored : value
    return (
        <select id={id} value={selected} onChange={(e) => onChange(e.target.value)}
            className="flex h-9 w-full rounded-md border bg-transparent px-3 text-sm">
            <option value="">(do not check)</option>
            {options.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
            {!known && <option value={value}>{value} (not accepted: choose another)</option>}
        </select>
    )
}

// The fields as the form holds them. `locations` is the places; `remote` is the same field's checkbox.
interface Draft {
    title_include: string; title_exclude: string; max_age_days: string
    work_authorization: string; security_clearance: string; locations: string; remote: boolean
    exclude_internships: boolean; exclude_contract: boolean; min_base_salary: string
    education: Education[]; experience: Experience[]; max_required_years: string
    target_roles: string[]; open_to: string[]; not_interested: string[]
}

const draftFrom = (p: ProfileFields): Draft => ({
    ...p, title_include: p.title_include.join('\n'), title_exclude: p.title_exclude.join('\n'),
    max_age_days: String(p.max_age_days), max_required_years: String(p.max_required_years ?? ''),
    min_base_salary: String(p.min_base_salary ?? ''),
    locations: p.locations.filter((l) => !isRemote(l)).join('\n'), remote: p.locations.some(isRemote),
})
const sameDraft = (f: ProfileField, a: Draft, b: Draft) =>
    sameValue(a[f], b[f]) && (f !== 'locations' || a.remote === b.remote)

// The draft as field values. Locations that read as stored keep the stored order and case.
function valuesFrom(d: Draft, stored: ProfileFields): Record<ProfileField, unknown> {
    const places = lines(d.locations)
    const unchanged = sameValue(places, stored.locations.filter((l) => !isRemote(l)).map((l) => l.trim()))
        && d.remote === stored.locations.some(isRemote)
    return {
        title_include: lines(d.title_include), title_exclude: lines(d.title_exclude), max_age_days: Number(d.max_age_days),
        locations: unchanged ? stored.locations : [...places, ...(d.remote ? ['remote'] : [])],
        work_authorization: d.work_authorization, security_clearance: d.security_clearance,
        exclude_internships: d.exclude_internships, exclude_contract: d.exclude_contract,
        min_base_salary: wholeNumber(d.min_base_salary.replace(/(\d),(?=\d{3}(,|\s*$))/g, '$1')),
        education: d.education, experience: d.experience, max_required_years: wholeNumber(d.max_required_years),
        target_roles: d.target_roles, open_to: d.open_to, not_interested: d.not_interested,
    }
}

// The fields the user edited: an edit that was put back is none.
function editedFields(d: Draft, stored: ProfileFields): ProfileField[] {
    const [was, values] = [draftFrom(stored), valuesFrom(d, stored)]
    return PROFILE_FIELDS.filter((f) => !sameDraft(f, d, was) && !sameValue(values[f], stored[f]))
}

const pick = (from: Partial<ProfileFields>, fields: readonly ProfileField[]) =>
    Object.fromEntries(fields.map((f) => [f, from[f]])) as Partial<ProfileFields>

// A stored value in a message.
function inWords(value: unknown): string {
    if (Array.isArray(value)) return value.map(inWords).join(', ') || 'nothing'
    if (value && typeof value === 'object') return Object.values(value).filter((x) => x !== '').join(' / ')
    if (typeof value === 'boolean') return value ? 'on' : 'off'
    return value === null || value === '' ? 'not set' : String(value)
}

// The one candidate profile form (#224): every field every worker stage reads, saved in
// one write through the same action and validation as MCP set_candidate_profile. A save sends
// the edited fields only (#436), each with the stored value it was edited from.
export function CandidateProfileForm() {
    const router = useRouter()
    // What the form last showed as stored (`profile` null: nobody has set one).
    const [loaded, setLoaded] = useState<{ profile: ProfileView | null } | null>(null)
    const lastShown = useRef<{ profile: ProfileView | null } | null>(null)
    const [d, setD] = useState<Draft>(() => draftFrom(BLANK_PROFILE))
    const [failed, setFailed] = useState(false)  // the last load failed: there is nothing to show
    // A save threw or got no answer, so it may or may not be stored: until a reload, the form
    // keeps the edits and claims no version, so nothing can be confirmed.
    const [unsure, setUnsure] = useState(false)
    // What the saves without an answer sent. These values are the form's own only until it shows
    // the stored profile again: after that, finding one stored is a change like any other.
    const lost = useRef<Partial<ProfileFields>[]>([])
    const [lostNote, setLostNote] = useState(false)
    const [news, setNews] = useState<string | null>(null)
    const [clash, setClash] = useState<string | null>(null)  // why the last save was refused
    const mounted = useRef(true)
    useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
    const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }))

    const stored = loaded?.profile ?? null
    const dirty = !!loaded && editedFields(d, stored ?? BLANK_PROFILE).length > 0

    // Show what is stored now. `keep` names the fields whose edits stay in the form, `saved` the
    // ones this form just wrote; any other field that changed is named, so that nobody confirms
    // a value that came in unseen. (A refused save names its own fields.)
    const show = useCallback((profile: ProfileView | null, { keep = [], saved = [] }: {
        keep?: readonly ProfileField[]; saved?: readonly ProfileField[]
    } = {}) => {
        const [was, now] = [lastShown.current?.profile ?? BLANK_PROFILE, profile ?? BLANK_PROFILE]
        const changed = lastShown.current ? PROFILE_FIELDS.filter((f) => !sameValue(was[f], now[f])
            && !saved.includes(f) && !keep.includes(f)) : []
        setNews(changed.length ? `Changed since the form last showed the profile: ${changed.map(label).join(', ')}.` : null)
        // Nothing was written since the form last showed the profile, so the lost save was not.
        setLostNote(lost.current.length > 0 && lastShown.current?.profile?.version === profile?.version)
        lost.current = []
        lastShown.current = { profile }
        setLoaded({ profile })
        setD((x) => ({ ...draftFrom(now), ...Object.fromEntries(keep.map((f) => [f, x[f]])),
            ...(keep.includes('locations') ? { remote: x.remote } : {}) }))
        setFailed(false); setUnsure(false); setClash(null)
    }, [])

    // Shared with the checklist's Confirm button, which confirms only what this form shows
    // (#469). While a load, a save or a confirmation runs (`busy`) the form is read-only, so a
    // reload never meets an edit typed meanwhile.
    const { setForm, busy, run } = useShownProfile()
    const reload = useCallback(async () => {
        try {
            show((await answer(getCandidateProfile())).profile)
        } catch (e: any) {
            // The user may be on another page by now, where this says nothing useful.
            if (mounted.current) toast.error(`Could not load the profile: ${e.message}`)
            setLoaded(null); setFailed(true); setUnsure(false); setClash(null)
        }
    }, [show])
    useEffect(() => { run(reload) }, [run, reload])
    const version = unsure ? null : stored?.version ?? null
    // A layout effect: a click on Confirm takes the focus, which can turn typed text into an
    // edit, and the button has to be off before that same click lands.
    useLayoutEffect(() => {
        setForm({ version, dirty, news, reload })
        return () => setForm(null)
    }, [setForm, version, dirty, news, reload])

    const placeList = lines(d.locations)
    // Entries that are no country or US state (#569). A new one: Save refuses it. One stored
    // before: the passes read it as before, and the other fields can be saved meanwhile.
    const toReplace = locationsToReplace(placeList)
    const storedToReplace = toReplace.filter((l) => stored?.locations.some((s) => s.trim() === l))
    const newToReplace = toReplace.filter((l) => !storedToReplace.includes(l))

    const save = () => {
        const was: ProfileFields = stored ?? BLANK_PROFILE
        let clean: Partial<ProfileFields>
        // The whole form is checked: a stored value the worker refuses needs the user, edited or not.
        try { clean = validateProfilePatch(valuesFrom(d, was), was.locations) } catch (e: any) { toast.error(named(e.message)); return }
        const edited = editedFields(d, was).filter((f) => !sameValue(clean[f], was[f]))
        return run(async () => {
            let sent: Partial<ProfileFields> | null = null
            try {
                // An earlier save without an answer may be stored. Its values are this form's own:
                // they are no one else's change, and a field put back since then is sent again.
                const read = edited.length === 0 || lost.current.length > 0
                const profile = read ? (await answer(getCandidateProfile())).profile : stored
                const now: ProfileFields = profile ?? BLANK_PROFILE
                const own = (f: ProfileField) => lost.current.some((patch) => f in patch && sameValue(patch[f], now[f]))
                const fields = PROFILE_FIELDS.filter((f) => edited.includes(f) || (own(f) && !sameValue(clean[f], now[f])))
                if (!fields.length) {
                    show(profile)
                    toast.success('Candidate profile: nothing changed')
                    return
                }
                sent = pick(clean, fields)
                const base = Object.fromEntries(fields.map((f) => [f, own(f) ? now[f] : was[f]]))
                const result = await answer(setCandidateProfile(sent, 'web', base))
                if (result.success) {
                    const { unchanged, ...after } = result.data
                    toast.success(unchanged && !fields.some(own) ? 'Candidate profile: nothing changed' : 'Candidate profile saved')
                    show(after, { saved: fields })
                    router.refresh() // the onboarding checklist re-reads setup status
                } else if (result.changed) {
                    const after: ProfileFields = result.profile ?? BLANK_PROFILE
                    show(result.profile, { keep: fields })
                    setClash(result.changed.map((f) => `${label(f)} is now: ${inWords(after[f])}.`).join(' '))
                } else {
                    toast.error(result.error)
                }
            } catch (e: any) {
                // The server failed it, so it was rolled back; the edits stay and can be saved again.
                if (failedOnServer(e)) { toast.error('The profile could not be saved'); return }
                toast.error(`Could not save the profile: ${e.message}`)
                if (!sent) return
                lost.current.push(sent)
                setUnsure(true)
            }
        })
    }

    if (!loaded) {
        return failed && !busy ? (
            <div className="flex items-center gap-3 text-sm">
                <p>The candidate profile could not be loaded.</p>
                <Button variant="outline" size="sm" onClick={() => run(reload)}>Try again</Button>
            </div>
        ) : <p className="text-sm text-muted-foreground">Loading...</p>
    }
    const degree = highestDegree(d.education)
    const row = 'grid grid-cols-[1fr_1fr_auto] gap-2'
    return (
        <fieldset disabled={busy} className="min-w-0 space-y-8">
            <div className="space-y-1">
                <h2 className="text-xl font-semibold">Candidate profile</h2>
                <p className="text-sm text-muted-foreground">
                    The one profile every stage reads: fetch, the requirements stage and triage.
                    {stored ? ` Version ${stored.version}, last set by ${stored.actor}.` : ' Nothing is set yet.'}
                    {' '}A change applies to postings evaluated from the next worker pass on; postings already evaluated keep their verdict.
                </p>
            </div>

            <section className="space-y-3">
                <h3 className="text-lg font-semibold">Scope</h3>
                <p className="text-sm text-muted-foreground">What the system looks at: postings outside it are dropped at fetch, before storage.</p>
                <div className="grid grid-cols-3 gap-3">
                    <div className="space-y-1">
                        <Label htmlFor="s-title-include">Title must contain one of (one per line)</Label>
                        <Textarea id="s-title-include" rows={3} value={d.title_include} onChange={(e) => set('title_include', e.target.value)}
                            placeholder={'engineer\ndeveloper'} />
                        <Help>Blank keeps every title.</Help>
                    </div>
                    <div className="space-y-1">
                        <Label htmlFor="s-title-exclude">Title must not contain (one per line)</Label>
                        <Textarea id="s-title-exclude" rows={3} value={d.title_exclude} onChange={(e) => set('title_exclude', e.target.value)}
                            placeholder={'sales\nstaff'} />
                        <Help>Whole words: &quot;intern&quot; does not drop &quot;international&quot;.</Help>
                    </div>
                    <div className="space-y-1">
                        <Label htmlFor="s-max-age">{FIELD_LABELS.max_age_days}</Label>
                        <Input id="s-max-age" type="number" min={0} value={d.max_age_days} onChange={(e) => set('max_age_days', e.target.value)} />
                        <Help>0 = off. Postings without a date are kept.</Help>
                    </div>
                </div>
            </section>

            <section className="space-y-3 border-t pt-8">
                <h3 className="text-lg font-semibold">Requirements</h3>
                <p className="text-sm text-muted-foreground">
                    The requirements stage cuts a posting that fails any of these, before triage reads it.
                    Blank means &quot;do not check it&quot; - nothing is assumed about you.
                </p>
                <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                        <Label htmlFor="s-auth">Work authorization</Label>
                        <Choice id="s-auth" value={d.work_authorization} onChange={(v) => set('work_authorization', v)}
                            options={WORK_AUTHORIZATIONS.map((w) => [w, w] as const)} />
                        <Help>With &quot;needs visa sponsorship&quot;, postings that say they will not sponsor are cut.</Help>
                    </div>
                    <div className="space-y-1">
                        <Label htmlFor="s-clearance">{FIELD_LABELS.security_clearance}</Label>
                        <Choice id="s-clearance" value={d.security_clearance} onChange={(v) => set('security_clearance', v)}
                            options={SECURITY_CLEARANCES.map((c) => [c, CLEARANCE_LABELS[c]] as const)} />
                        <Help>Any clearance you hold counts as enough; levels are not compared yet.</Help>
                    </div>
                    <div className="space-y-1">
                        <Label htmlFor="s-locations">Locations (one per line)</Label>
                        <Textarea id="s-locations" rows={3} value={d.locations} onChange={(e) => set('locations', e.target.value)}
                            placeholder={'USA\nMassachusetts'} />
                        <Help>
                            {placeList.length === 0 && !d.remote
                                ? 'Open to anywhere (no location check).'
                                : 'Each line is a country (United States, Canada) or a US state (Massachusetts or MA); a two-letter '
                                    + 'code is a US state. A country keeps postings anywhere in it, a state only postings in that state, '
                                    + 'and a US posting that names no state is kept. Postings anywhere else are cut.'}
                        </Help>
                        {storedToReplace.length > 0 && (
                            <p role="alert" className="text-sm text-destructive">
                                {refusedLocations(storedToReplace)}. Passes read {storedToReplace.length > 1 ? 'each' : 'it'} as
                                before: as the country it names, or as only the postings that name it. Replace
                                {storedToReplace.length > 1 ? ' them' : ' it'} with a country or a US state.
                            </p>
                        )}
                        {newToReplace.length > 0 && (
                            <p role="alert" className="text-sm text-destructive">
                                {refusedLocations(newToReplace)}: enter a country or a US state to save.
                            </p>
                        )}
                        <label className="flex items-center gap-2 text-sm">
                            <input type="checkbox" checked={d.remote} disabled={placeList.length === 0 && !d.remote}
                                onChange={(e) => set('remote', e.target.checked)} />
                            Include remote-eligible postings
                        </label>
                        <Help>Remote postings tied to a country you did not list (e.g. Remote - India) are still cut.</Help>
                    </div>
                    <div className="space-y-2 pt-6">
                        <label className="flex items-center gap-2 text-sm">
                            <input type="checkbox" checked={d.exclude_internships} onChange={(e) => set('exclude_internships', e.target.checked)} />
                            Exclude internships and co-ops
                        </label>
                        <label className="flex items-center gap-2 text-sm">
                            <input type="checkbox" checked={d.exclude_contract} onChange={(e) => set('exclude_contract', e.target.checked)} />
                            Exclude contract / part-time / temporary
                        </label>
                    </div>
                    <div className="space-y-1">
                        <Label htmlFor="s-salary">{FIELD_LABELS.min_base_salary}</Label>
                        <Input id="s-salary" inputMode="numeric" className="w-36" value={d.min_base_salary} aria-describedby="s-salary-help"
                            placeholder="(do not check)" onChange={(e) => set('min_base_salary', e.target.value)} />
                        <div id="s-salary-help">
                            <Help>
                                A posting is cut only when it states an annual base pay range in USD whose top is below this.
                                One that states no salary, a single figure, hourly pay, total compensation or another
                                currency is kept.
                            </Help>
                        </div>
                    </div>
                </div>
            </section>

            <section className="space-y-3 border-t pt-8">
                <h3 className="text-lg font-semibold">Background</h3>
                <p className="text-sm text-muted-foreground">Entered once; the requirements stage and triage both read it.</p>
                <fieldset className="space-y-2">
                    <legend className="text-sm font-medium">Education</legend>
                    {d.education.map((e, i) => (
                        <div key={i} className={row}>
                            <select aria-label={`Degree ${i + 1}`} value={e.degree}
                                className="flex h-9 w-full rounded-md border bg-transparent px-3 text-sm"
                                onChange={(ev) => set('education', d.education.map((x, j) => j === i ? { ...x, degree: ev.target.value as Education['degree'] } : x))}>
                                {DEGREES.map((g) => <option key={g} value={g}>{DEGREE_LABELS[g]}</option>)}
                            </select>
                            <Input aria-label={`Field ${i + 1}`} value={e.field} placeholder="e.g. Computer Science"
                                onChange={(ev) => set('education', d.education.map((x, j) => j === i ? { ...x, field: ev.target.value } : x))} />
                            <Button type="button" variant="ghost" size="icon" aria-label={`Remove education ${i + 1}`}
                                onClick={() => set('education', d.education.filter((_, j) => j !== i))}><X className="h-4 w-4" /></Button>
                        </div>
                    ))}
                    <Button type="button" variant="outline" size="sm"
                        onClick={() => set('education', [...d.education, { degree: "bachelor's", field: '' }])}>Add education</Button>
                    <Help>
                        Highest degree: {degree ? DEGREE_LABELS[degree as Education['degree']] : '(none listed: degree is not checked)'}.
                        {degree && ' Postings requiring a higher degree are cut.'}
                    </Help>
                </fieldset>
                <fieldset className="space-y-2">
                    <legend className="text-sm font-medium">Experience</legend>
                    {d.experience.map((e, i) => (
                        <div key={i} className="grid grid-cols-[1fr_1fr_6rem_auto] gap-2">
                            <Input aria-label={`Title ${i + 1}`} value={e.title} placeholder="e.g. Software Engineer"
                                onChange={(ev) => set('experience', d.experience.map((x, j) => j === i ? { ...x, title: ev.target.value } : x))} />
                            <Input aria-label={`Company ${i + 1}`} value={e.company} placeholder="e.g. Acme"
                                onChange={(ev) => set('experience', d.experience.map((x, j) => j === i ? { ...x, company: ev.target.value } : x))} />
                            <Input aria-label={`Years ${i + 1}`} type="number" min={0} max={60} step={0.5} value={e.years}
                                onChange={(ev) => set('experience', d.experience.map((x, j) => j === i ? { ...x, years: Number(ev.target.value) || 0 } : x))} />
                            <Button type="button" variant="ghost" size="icon" aria-label={`Remove experience ${i + 1}`}
                                onClick={() => set('experience', d.experience.filter((_, j) => j !== i))}><X className="h-4 w-4" /></Button>
                        </div>
                    ))}
                    <Button type="button" variant="outline" size="sm"
                        onClick={() => set('experience', [...d.experience, { title: '', company: '', years: 0 }])}>Add experience</Button>
                    <Help>Background only. The years a posting may require are set under Preferences below.</Help>
                </fieldset>
            </section>

            <section className="space-y-3 border-t pt-8">
                <h3 className="text-lg font-semibold">Preferences and maximum required years</h3>
                <p className="text-sm text-muted-foreground">
                    Triage is the keep-or-cut stage: its provider reads each new posting that passed the
                    requirements. One main duty that is in Not interested can be enough for a cut, even if the rest
                    matches. A posting can also be cut when its main work is in neither Target roles nor Open to, so
                    list every kind of work you would accept. One that requires more years of experience than the
                    maximum you set is cut too. Triage runs once you name a target role; until then those postings
                    wait, in progress. In the three lists you can paste several entries at once, one per line.
                </p>
                <div className="grid gap-4 sm:grid-cols-3">
                    <ListEditor id="j-target" max={MAX_PREFERENCES} label="Target roles" items={d.target_roles} onChange={(v) => set('target_roles', v)}
                        placeholder="e.g. Backend engineer" help="The roles you want most." />
                    <ListEditor id="j-open" max={MAX_PREFERENCES} label="Open to" items={d.open_to} onChange={(v) => set('open_to', v)}
                        placeholder="e.g. Data platform" help="Other work you would accept. Work in neither list can be cut." />
                    <ListEditor id="j-not" max={MAX_PREFERENCES} label="Not interested" items={d.not_interested} onChange={(v) => set('not_interested', v)}
                        placeholder="e.g. Sales engineering" help="One main duty in this list can be enough for a cut, even if the rest matches." />
                </div>
                <Help>The questions about these lists and about the years below were checked on a private sample
                    before release.</Help>
                <div className="max-w-xl space-y-1">
                    <Label htmlFor="j-max-years">{FIELD_LABELS.max_required_years}</Label>
                    <Input id="j-max-years" inputMode="numeric" className="w-24" value={d.max_required_years} aria-describedby="j-max-years-help"
                        onChange={(e) => set('max_required_years', e.target.value)} />
                    <div id="j-max-years-help" className="space-y-1">
                        <Help>
                            A posting that requires more is cut. Blank = no experience cut; 0 = cut every posting that
                            requires any years. When a posting asks for different years per degree, your highest
                            degree decides.
                        </Help>
                        <Help>A change applies to postings evaluated from the next worker pass on.</Help>
                    </div>
                </div>
            </section>

            <div className="flex items-center gap-3 border-t pt-6">
                <Button onClick={save}>Save profile</Button>
                {(dirty || unsure) && <Button variant="outline" onClick={() => run(reload)}>Discard changes</Button>}
                <span className="text-sm text-muted-foreground">Postings already kept or cut stay as they are. If you changed a requirement other than the maximum required years, the worker checks each posting still waiting for triage again: up to one model call each.</span>
            </div>
            {clash && (
                <p role="alert" className="text-sm text-red-600">
                    Not saved: the stored profile changed since this form showed it. {clash} Your edit is still in the
                    form: save again to replace the stored value, or discard your changes.
                </p>
            )}
            {news && <p role="status" className="text-sm">{news} The form shows what is stored there now.</p>}
            {lostNote && !unsure && (
                <p role="status" className="text-sm">
                    The save that got no answer is not stored so far. It can still arrive: if you need to be sure,
                    reload the page in a minute.
                </p>
            )}
            {unsure && (
                <p role="alert" className="text-sm text-red-600">
                    The last save got no answer and may not have happened. Your edits are still in the form: save
                    them again, or discard them to see what is stored.
                </p>
            )}
        </fieldset>
    )
}
