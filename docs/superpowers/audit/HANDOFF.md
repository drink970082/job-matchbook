# Handoff: applying the audit

Written 2026-11-30 at the end of audit session B. The audit is closed: every decision is
made and nothing is applied. The next session applies it, one issue at a time.

## Read, in this order

1. `DECISIONS.md`: DEC-1 to DEC-14. The operator's decisions; do not reopen them.
2. `ISSUES.md`: 28 issues (A01-A28) with phase, size, dependencies and the order to do
   them in, and what each adds to the existing tickets #253, #255, #257, #258.
3. `DRAFTS.md`: the text to apply for A01, A02 and A07-A10, and proposals P1-P9.

`FINDINGS.md` section 8 gives the evidence for a finding (F1-F70); `raw/` gives the
`path:line` detail. Open them when an issue needs it, not before.

These files are on the branch `docs/audit-session-b`, not on `main`. From any checkout:
`git show origin/docs/audit-session-b:docs/superpowers/audit/ISSUES.md`. They are also on
disk in the worktree `/home/halcyon/root/ats/.claude/worktrees/positioning-revision`.

## State

- `docs/audit-session-b` is pushed and has no pull request. It is a record, not a change:
  it is never merged. Each change is its own branch cut from `main`.
- `main` was at `fa6db1d` during the audit. Line numbers in the audit are for that commit;
  if `main` has moved, find a passage by its quoted text.
- No GitHub issue exists for A01-A28. Creating them is outward-facing: do it when the
  operator says so.
- `docs/PROGRESS.md` "In flight" holds one stale entry (epic #223, all slices merged).
  Nothing else was in flight on 2026-11-30. Re-read it before claiming a branch.

## Start here

1. **A02**, then **A01**. Documents only. A02 corrects ROADMAP (steps 3 and 5, human rescue,
   the size of phase 3, a phase 0, #258 after the state model) and one sentence of the
   direction (positioning spec:200-201). A01 applies `DRAFTS.md` sections 2 and 3: the
   glossary, AGENTS.md as the single source with CLAUDE.md importing it, `session-boot`.
2. **A03, A04, A05**: the deletions. Then **A06**, the vocabulary check.
3. **A07, A10, A11**, then **A08, A09**. SPEC is cut before phase 1 starts.

Each issue follows `docs/DEVELOPMENT.md` section 7: one branch, an In-flight entry in
PROGRESS, a pull request. A session may merge its own pull request after green CI and a
passing fresh-subagent review (DEC-13); DEVELOPMENT.md:222 still says otherwise until A07
rewrites it.

## Get these right

- Draft text marked "lands with" an issue is not true of the code until that issue lands.
  Every document states the current state, so do not apply it early.
- A06 after A03-A05, or the check fails on its first run.
- A15 (the rename) after #257. #258 after A17 (DEC-12).
- A04 drops the columns `score_detail` and `pipeline_error`. One row on the live instance
  holds `score_detail`. Pushing the schema to the live database is the operator's step.
- A17 carries a one-time data migration of the live instance. Back up first; the operator
  runs it.
- P2 is accepted on a condition: after applying it, confirm in a fresh Claude Code session
  that the AGENTS.md text is loaded through `@AGENTS.md`.
- In DEC-2 (c), "three failed attempts" is the audit session's reading, not the operator's
  words. Confirm it in the issue for A16.
- Two checks are still open: F59 and F70 (issue A27).
- Sizes are estimates. The audit's total to the tag is about 34 working days against
  ROADMAP's 12; A02 should say so.

## Working notes

- In a worktree-isolated session the harness rejects `git -C`, compound commands that
  contain git, and heredocs that write into the tree. Use single plain git commands and the
  Write and Edit tools.
- A hook rewrites some shell commands (`ls`, `grep`, `cat`); the call is then refused with
  the rewritten command quoted. Re-issue exactly that command, alone.
- The host has no `sqlite3` CLI. Query the live database read-only with a `python3 -I`
  script that opens it with `mode=ro`.
- The 5-hour usage limit stopped this audit twice. Three or four subagents at most, or two
  waves; have each write its output file as it goes.
- This work authorizes no paid or provider call.
- Reply to the operator in Traditional Chinese with ASCII punctuation and no emoji. Commit
  with the configured identity and no co-author trailer.
