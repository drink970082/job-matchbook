# "Run a pass now" in the web (#551)

**Status:** proposed. No code before the operator approves it.

The daemon looks for work on the hour, so a new user waits up to an hour for the first fetch,
and again after confirming the profile. The other way is a terminal command.

## What the user sees

A button on Activity, and in the setup checklist at the first fetch and after the confirmation.
Beside it: "Uses the caps in Settings", and what the last pass spent when it was metered.

| State | Text |
|---|---|
| Asked | "Asked the worker to start" |
| Running | "Running since 14:02"; the button is off, whoever started the pass |
| Refused | "The last pass started 6 minutes ago. Try again at 14:17" |
| No answer in 40 s | "The worker did not answer", with the command that starts it in this deploy |

MCP gets no such tool: an AI client cannot start a pass.

## How it works

```prisma
model pass_requests {
  id           Int     @id @default(autoincrement())
  requested_at String
  claimed_at   String?
  outcome      String? // started | already_running | too_soon
}
```

- The web inserts a row; the daemon polls it every 5 s on a thread of its own, as the
  connection tests and board checks do (`polls.py`).
- The poll claims the row and calls the same `once()` as the hourly tick, under the same pass
  lock. A held lock answers `already_running`; nothing queues.
- A request older than 40 s is never run. A worker that comes back an hour later must not
  start a pass, and spend, that nobody is waiting for.
- `pass_records` gets one nullable column, `trigger` (`requested`, null otherwise). Both
  changes are additive: `prisma db push`, then the new worker and web.

## A repeat within minutes

Refused for 15 minutes after the last pass started, by the worker, so no client can go around
it. The reasons are the load on the boards (one pass asks every one of them) and spend. Two
cases are never refused: the last pass failed before doing any work (`NO_WORK_FAILURES`), and a
pass is due anyway, such as right after the confirmation or for a board waiting for its first
fetch.

## The schedule

The interval counts from the start of the last pass. If a requested pass counted, a daily pass
at midnight would move to 15:00 for good after one click at 15:00.

**Proposed:** a requested pass does not move the interval; the daily pass keeps its hour. It
does count for the two one-time rules, "the profile was confirmed after the last pass" and "no
pass has run yet", so nothing runs twice. When every pass so far was requested, the interval
counts from the first one.

The cost is at most one more pass on such a day. Stored verdicts are not made again, so it
pays only for postings that are new or still waiting, within the stored caps.

## Tests

`pass_due` with a requested pass before, after and between scheduled ones; a stale request
never runs; a held lock; the 15 minutes and both exceptions; a pass killed half way; the four
states in the web; no MCP tool.

## To decide

1. **Does a requested pass leave the daily hour alone?** Recommended: yes.
2. **Is 15 minutes the right wait?** Recommended: yes. The boards are asked for new lists, and
   few change faster.
