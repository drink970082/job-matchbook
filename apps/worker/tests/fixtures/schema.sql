-- Faithful copy of the Prisma-generated schema for the tables the worker
-- touches. Prisma OWNS the real schema (`prisma db push`); this file exists
-- ONLY so tests can spin up an equivalent in-memory/temp database. Keep in
-- sync with apps/web/prisma/schema.prisma.

CREATE TABLE "applications" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "company_name" TEXT NOT NULL,
    "job_title" TEXT NOT NULL,
    "application_url" TEXT,
    "date_applied" TEXT NOT NULL,
    "category" TEXT,
    "status" TEXT NOT NULL,
    "notes" TEXT,
    "last_updated" TEXT,
    "actor" TEXT NOT NULL DEFAULT 'web'
);

CREATE TABLE "job_postings" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "source" TEXT NOT NULL,
    "external_id" TEXT NOT NULL,
    "company_slug" TEXT,
    "company_name" TEXT NOT NULL,
    "job_title" TEXT NOT NULL,
    "location" TEXT,
    "job_url" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "verdict" TEXT NOT NULL DEFAULT 'in_progress',
    "verdict_at" TEXT,
    "application_id" INTEGER,
    "created_at" TEXT NOT NULL,
    "added_by" TEXT,
    "posted_at" TEXT,
    "source_state" TEXT NOT NULL DEFAULT 'unknown',
    "source_last_seen_at" TEXT,
    "source_absent_count" INTEGER NOT NULL DEFAULT 0,
    "source_last_check_attempted_at" TEXT,
    "source_last_checked_at" TEXT,
    "source_last_check_outcome" TEXT NOT NULL DEFAULT 'not_checked',
    "source_last_check_error_category" TEXT,
    CONSTRAINT "job_postings_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "applications" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE TABLE "requirements_verdicts" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "job_posting_id" INTEGER NOT NULL,
    "state" TEXT NOT NULL,
    "result_json" TEXT,
    "error_category" TEXT,
    "error_message" TEXT,
    "failed_attempts" INTEGER NOT NULL DEFAULT 0,
    "failure_pending" BOOLEAN NOT NULL DEFAULT false,
    "failure_candidate_hash" TEXT,
    "backend" TEXT NOT NULL,
    "model" TEXT,
    "effort" TEXT,
    "evaluator_version" TEXT NOT NULL,
    "last_attempted_at" TEXT NOT NULL,
    "completed_at" TEXT,
    "profile_version" INTEGER,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT,
    CONSTRAINT "requirements_verdicts_job_posting_id_fkey" FOREIGN KEY ("job_posting_id") REFERENCES "job_postings" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "triage_verdicts" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "job_posting_id" INTEGER NOT NULL,
    "state" TEXT NOT NULL,
    "verdict" TEXT,
    "reasons_json" TEXT,
    "result_json" TEXT,
    "error_category" TEXT,
    "failed_attempts" INTEGER NOT NULL DEFAULT 0,
    "model" TEXT,
    "profile_version" INTEGER,
    "cost_usd" TEXT,
    "last_attempted_at" TEXT NOT NULL,
    "completed_at" TEXT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT,
    CONSTRAINT "triage_verdicts_job_posting_id_fkey" FOREIGN KEY ("job_posting_id") REFERENCES "job_postings" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "overrides" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "job_posting_id" INTEGER NOT NULL,
    "decision" TEXT NOT NULL,
    "reason" TEXT,
    "actor" TEXT NOT NULL,
    "created_at" TEXT NOT NULL,
    CONSTRAINT "overrides_job_posting_id_fkey" FOREIGN KEY ("job_posting_id") REFERENCES "job_postings" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "status_history" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "application_id" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "timestamp" TEXT NOT NULL,
    "actor" TEXT NOT NULL DEFAULT 'web',
    CONSTRAINT "status_history_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "applications" ("id") ON DELETE CASCADE ON UPDATE NO ACTION
);

CREATE TABLE "watchlist" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "source" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "recipe" TEXT,
    "created_at" TEXT NOT NULL,
    "last_fetched_at" TEXT,
    "last_fetch_status" TEXT,
    "last_fetched" INTEGER,
    "last_stored" INTEGER,
    "last_new" INTEGER,
    "last_bodyless" INTEGER,
    "last_detail_failed" INTEGER,
    "last_desc_median" INTEGER,
    "last_dropped_title" INTEGER,
    "last_dropped_age" INTEGER,
    "last_cut" INTEGER,
    "last_inactive" INTEGER,
    "last_ok_at" TEXT,
    "ever_listed" INTEGER
);

CREATE TABLE "audit_log" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "at" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "entity_id" INTEGER NOT NULL,
    "payload" TEXT NOT NULL
);

CREATE TABLE "app_settings" (
    "key" TEXT NOT NULL PRIMARY KEY,
    "value" TEXT NOT NULL,
    "updated_at" TEXT
);

CREATE TABLE "candidate_profile" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "title_include" TEXT NOT NULL DEFAULT '[]',
    "title_exclude" TEXT NOT NULL DEFAULT '[]',
    "max_age_days" INTEGER NOT NULL DEFAULT 0,
    "locations" TEXT NOT NULL DEFAULT '[]',
    "work_authorization" TEXT NOT NULL DEFAULT '',
    "security_clearance" TEXT NOT NULL DEFAULT '',
    "exclude_internships" BOOLEAN NOT NULL DEFAULT false,
    "exclude_contract" BOOLEAN NOT NULL DEFAULT false,
    "min_base_salary" INTEGER,
    "education" TEXT NOT NULL DEFAULT '[]',
    "experience" TEXT NOT NULL DEFAULT '[]',
    "max_required_years" INTEGER,
    "target_roles" TEXT NOT NULL DEFAULT '[]',
    "open_to" TEXT NOT NULL DEFAULT '[]',
    "not_interested" TEXT NOT NULL DEFAULT '[]',
    "version" INTEGER NOT NULL DEFAULT 1,
    "actor" TEXT NOT NULL,
    "changed_at" TEXT,
    "confirmed_at" TEXT,
    "updated_at" TEXT NOT NULL
);

CREATE TABLE "pass_records" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "started_at" TEXT NOT NULL,
    "finished_at" TEXT,
    "status" TEXT NOT NULL,
    "error_category" TEXT,
    "config_json" TEXT NOT NULL,
    "counts_json" TEXT NOT NULL,
    "trigger" TEXT
);

CREATE TABLE "pass_requests" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "requested_at" TEXT NOT NULL,
    "claimed_at" TEXT,
    "outcome" TEXT
);

CREATE TABLE "runtime_settings" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "provider_backend" TEXT,
    "provider_base_url" TEXT,
    "provider_model" TEXT,
    "provider_effort" TEXT,
    "requirements_backend" TEXT,
    "requirements_base_url" TEXT,
    "requirements_model" TEXT,
    "requirements_effort" TEXT,
    "triage_backend" TEXT,
    "triage_base_url" TEXT,
    "triage_model" TEXT,
    "triage_effort" TEXT,
    "requirements_call_cap" INTEGER,
    "requirements_workers" INTEGER,
    "triage_limit" INTEGER,
    "triage_spend_cap_usd" REAL,
    "feeds_enabled" BOOLEAN,
    "feed_categories" TEXT,
    "browser_sources" BOOLEAN,
    "pass_interval_hours" INTEGER,
    "updated_at" TEXT
);

CREATE TABLE "runtime_secrets" (
    "name" TEXT NOT NULL PRIMARY KEY,
    "value" TEXT NOT NULL,
    "base_url" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL
);

CREATE TABLE "api_keys" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "name" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "key_hash" TEXT NOT NULL,
    "created_at" TEXT NOT NULL,
    "last_used_at" TEXT,
    "revoked_at" TEXT
);

CREATE TABLE "oauth_clients" (
    "client_id" TEXT NOT NULL PRIMARY KEY,
    "registration" TEXT NOT NULL,
    "client_name" TEXT NOT NULL,
    "redirect_uris" TEXT NOT NULL,
    "secret_hash" TEXT,
    "created_at" TEXT NOT NULL,
    "fetched_at" TEXT,
    "expires_at" TEXT
);

CREATE TABLE "oauth_grants" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "client_id" TEXT NOT NULL,
    "redirect_uri" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "resource" TEXT NOT NULL,
    "created_at" TEXT NOT NULL,
    "last_used_at" TEXT,
    "revoked_at" TEXT
);

CREATE TABLE "oauth_tokens" (
    "token_hash" TEXT NOT NULL PRIMARY KEY,
    "grant_id" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "expires_at" TEXT NOT NULL,
    "used_at" TEXT,
    "code_challenge" TEXT
);

CREATE TABLE "connect_codes" (
    "code_hash" TEXT NOT NULL PRIMARY KEY,
    "expires_at" TEXT NOT NULL,
    "used_at" TEXT,
    "failed_attempts" INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE "connection_tests" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "requested_at" TEXT NOT NULL,
    "finished_at" TEXT,
    "result_json" TEXT
);

CREATE TABLE "board_checks" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "source" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "requested_at" TEXT NOT NULL,
    "claimed_at" TEXT,
    "finished_at" TEXT,
    "reason" TEXT
);

CREATE UNIQUE INDEX "job_postings_application_id_key" ON "job_postings"("application_id");

CREATE INDEX "job_postings_verdict_idx" ON "job_postings"("verdict");

CREATE INDEX "job_postings_source_source_last_check_attempted_at_idx" ON "job_postings"("source", "source_last_check_attempted_at");

CREATE UNIQUE INDEX "job_postings_source_external_id_key" ON "job_postings"("source", "external_id");

CREATE UNIQUE INDEX "requirements_verdicts_job_posting_id_key" ON "requirements_verdicts"("job_posting_id");

CREATE INDEX "requirements_verdicts_state_last_attempted_at_idx" ON "requirements_verdicts"("state", "last_attempted_at");

CREATE UNIQUE INDEX "triage_verdicts_job_posting_id_key" ON "triage_verdicts"("job_posting_id");

CREATE INDEX "triage_verdicts_state_last_attempted_at_idx" ON "triage_verdicts"("state", "last_attempted_at");

CREATE UNIQUE INDEX "overrides_job_posting_id_key" ON "overrides"("job_posting_id");

CREATE INDEX "status_history_application_id_idx" ON "status_history"("application_id");

CREATE UNIQUE INDEX "watchlist_source_slug_key" ON "watchlist"("source", "slug");

CREATE INDEX "audit_log_entity_id_idx" ON "audit_log"("entity", "id");

CREATE INDEX "pass_records_started_at_idx" ON "pass_records"("started_at");

CREATE UNIQUE INDEX "api_keys_key_hash_key" ON "api_keys"("key_hash");

CREATE INDEX "oauth_tokens_grant_id_idx" ON "oauth_tokens"("grant_id");
