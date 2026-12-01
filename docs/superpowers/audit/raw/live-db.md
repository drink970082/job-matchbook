# Live DB facts (read-only, 2026-11-30)

Source: `db/applications.db` in the main checkout, opened `mode=ro`. Counts and keys only.
Re-run before relying on any figure; the worker writes daily at 05:00 UTC.

## Tables present

`watched_companies feed_unresolved app_settings job_screenings applications status_history
audit_log job_triage_overrides worker_runs candidate_profile job_postings job_jev_assessments`

The legacy `candidate_preferences` and `jev_profile` tables are gone.

## job_postings (12,706 rows)

| Column | Values |
|---|---|
| `verdict` | not_evaluated 5,961; discarded 4,653; skip 1,331; keep 757; pending 4 |
| `source_state` | available 9,952; unknown 2,314; closed 440 |
| `pipeline_status` | new 12,704; removed 1; scored 1 |
| `application_id` | 0 rows non-null |
| `score_detail` | 1 row non-null |

Largest combinations (verdict / source_state / pipeline_status):
not_evaluated/available/new 4,590; discarded/available/new 3,289; skip/available/new 1,314;
discarded/unknown/new 1,184; not_evaluated/unknown/new 1,130; keep/available/new 754;
not_evaluated/closed/new 240; discarded/closed/new 179; skip/closed/new 17;
pending/available/new 4; keep/closed/new 3; discarded/available/removed 1;
not_evaluated/closed/scored 1.

The remaining set by the direction's definition (keep, source not closed, no application)
is 754 rows of 12,706.

## not_evaluated

- By `verdict_at` date: 2026-11-23 5,704; 11-24 245; 11-25 2; 11-26 1; 11-28 5; 11-29 1; 11-30 3.
- Created before 2026-11-19: 5,679. Created on or after: 282.
- Of the 282 created on or after 2026-11-19, 281 were stored at an age of 8-30 days
  (`created_at` minus `posted_at`), 1 at 0-7 days. Stored inside `max_age_days` (30),
  outside the 7-day evaluation window.
- Of all not_evaluated rows with `verdict_at >= 2026-11-19` (5,961): 5,701 have a screening
  row and no JEV row, 259 have neither, 1 has both.
- Verdicts of postings created on or after 2026-11-19: skip 777; keep 515; not_evaluated
  282; discarded 50; pending 4.

## Child tables

- `job_screenings`: 12,447, all `complete`.
- `job_jev_assessments`: complete/keep 757; complete/skip 1,331; provider_error 5.
- `job_triage_overrides`: 1 row (keep, actor mcp).
- `applications`: 42 (Applied 40, Rejected 2), all actor `web`. None is linked from a posting.
- `app_settings` keys: `categories`, `evaluate_once_migrated_at`.
- `candidate_profile`: max_age_days 30, version 1, actor `migration`, confirmed, custom
  packs set, custom triage context set.
- `worker_runs`: 10 rows; the last five are `ok`, not fetch-only, triage enabled.
  `config_json` keys: `browser_sources feeds max_age_days schedule_hours screen triage`.
- 4 `pending` postings, the oldest created 2026-11-24.

## Latest pass counters (`worker_runs.counts_json`, pass of 2026-11-30)

Key tree: `fetch{boards_attempted, boards_failed, bodyless, closed_by_absence,
detail_failed, discarded, discarded_by_reason, dropped_age, dropped_title, inserted, listed}`,
`feed.simplify{already_stored, discarded, dropped_age, dropped_age_board, dropped_title,
duplicate, inserted, listings, no_url, not_on_board, prefilter_dropped, resolved,
unresolved_by_reason}`, `expire{checked, closed, inconclusive}`, `screen{attempted, changed,
disqualified, disqualified_by_reason, errors, errors_by_category, passed, saved, uncalled,
unknown}`, `triage{attempted, deferred, errors, errors_by_category, keep, model, skip,
spent_usd, stopped}`, `verdict{aged_out}`.

Scale of scope drops in one pass: fetch listed 29,877, dropped_title 22,059, dropped_age
4,585, inserted 10. Feed listings 18,269, prefilter_dropped 16,014, dropped_age 1,339,
dropped_title 431, inserted 5. `expire`: checked 50, closed 0, inconclusive 49.
`verdict.aged_out`: 3.
