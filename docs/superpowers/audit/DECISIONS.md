# Codebase audit (Session B): decisions

A temporary working file, like `FINDINGS.md`. Each entry is a decision the operator made
during the audit. Stage 4 merges them into the regular documents. Evidence and finding
numbers (D1-D15, leads, Q1-Q5) refer to `FINDINGS.md`.

The settled direction (the positioning spec and its Not doing list) is not repeated here.

## Process

- **2026-11-30. Stage 1 accepted as the working basis.** The operator directed the audit on
  to stage 2 and gave no correction to the concept map.
- **2026-11-30. The audit files are committed** to the branch `docs/audit-session-b`, cut
  from `origin/main`, pushed, with no pull request.

## Round 1 (2026-11-30): all five answered "as recommended"

### DEC-1. The web lists every stored posting state and can rescue a cut (Q1)

For the next release the web lists stored postings per posting in all four states (in
progress, kept, cut, closed), shows the reason on a cut posting, and has a control that
rescues a cut.

- Resolves D6, D7; makes the fetch-time cut of D15 rescuable in the web.
- The server side exists: `getJobPostings` accepts a stage (`lib/job-actions.ts:24-33`) and
  `setTriageOverride(id, 'keep')` exists (`lib/job-actions.ts:402-433`). The work is a state
  filter on the table, the reason on a cut row, and a restore control.
- ROADMAP phase 3 grows from about 1-2 days to about 3-4.
- Until it is built, ROADMAP.md:26 ("Steps 3 and 5 work today") and ROADMAP.md:35 ("human
  rescue" shipped) are wrong for the web. S:2181-2182 changes with the code.

### DEC-2. A posting with no triage verdict is in progress, never hidden (Q2)

- **(a) Triage not set up on the instance.** Setup is not complete without a triage
  provider. A posting that passed the requirements stage waits in progress; it is neither
  kept nor hidden. The value `off` is removed from the runtime-settings design
  (runtime-settings-design.md:80-81, 117).
- **(b) Triage set up, unable to run on this pass** (no key, endpoint down, invalid packs,
  a limit or spend cap). The posting stays in progress and is retried on later passes.
  Nothing is finalized by the calendar.
- **(c) Triage fails for good on a posting.** "For good" means a deterministic failure (for
  example a request over the size limit), at once, or the same posting failing on three
  passes. The posting is then kept, with a stored reason that triage did not run.

- Resolves D1, D4, D5, D11. With N13 (one age setting) it also removes D2 and D3: there is
  no evaluation window, no `age_out`, and `not_evaluated` is no longer an outcome for a
  newly stored posting.
- Code that goes: keep without triage (`run.py:350-353`; `db.py:521-522`); the window and
  age-out (`pipeline.py:733`; `db.py:449-459`; `run.py:283`); "Optional: set up triage"
  (`components/Onboarding.tsx:68`) and the test titled "AI client and triage are optional"
  (`__tests__/setup.int.test.ts:10`).
- Traceability rows that change with it: S:2568, 2574, 2624, 2648.
- Reading by the audit session, not stated by the operator: in (c) the three failures are
  three attempts on that posting; a pass on which triage could not run at all is case (b)
  and counts as no attempt.
- Left to the implementing issue: what happens to the `not_evaluated` rows already stored
  (5,961 on the live instance; the direction puts the backlog stored before triage was first
  enabled outside the four states).

### DEC-3. An application links itself to a posting on an exact URL match (Q3)

When an application is recorded without a link and a stored posting has the same job URL,
the product links them. Weaker matches stay suggestions. The remaining set is not filtered
by match at read time. Unlinking undoes it.

- Resolves D12 for the exact-URL case. Applies wherever an application is created without a
  posting id: the web form, the CSV import, MCP `record_application`.
- S:2348 ("Nothing links by itself") changes with the code.
- Left to the implementing issue: URL normalization (`lib/application-match.ts` already has
  a URL tier).

### DEC-4. The feed does not drop on the feed's sponsorship label (Q4)

The sponsorship clause leaves the feed prefilter (`feed/prefilter.py:18-21, 34-35`). The
`active` and category conditions stay; they are scope. A listing the feed labels "no
sponsorship" is resolved and stored like any other, and the requirements stage cuts it from
the posting text with a stored reason.

- Resolves D14. S:749-750, S:2225-2226 and traceability row S:2590 change with the code.

### DEC-5. `preselection/` is deleted and `ranking/` is renamed (Q5)

Delete `apps/worker/ats_worker/preselection/`, its tests, the three tools
`apps/worker/tools/preselection_{evaluation,replay,profile}.py`, and the web's unmounted
panel (`components/preselection/AssessmentPanel.tsx`, `lib/assessment-view.ts` and their two
tests). Move `ranking/native.py` under a name that says what it does (it validates triage
question packs and responses). Git keeps the deleted code.

- Resolves leads 1, 4, 5, 6. Supersedes the 2026-11-16 instruction that `preselection/` is
  protected.
- Follows from it: the worker coverage floor is recomputed (`apps/worker/pyproject.toml:27-28`);
  web CI stops depending on the worker package; `tests/test_preselection_import_boundary.py`
  goes; N3's sentence about `preselection/` in the direction document, EVALUATION.md:17, 40,
  S:775-778, S:1015-1018 and S:1839-1842 have nothing left to describe.
- Left to the implementing issue: the new name.
