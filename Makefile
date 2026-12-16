# Entry points for the Job Matchbook repo (web app + pipeline worker).
# Thin wrappers over the per-package commands — no new tooling required.

.DEFAULT_GOAL := help
WEB    := apps/web
WORKER := apps/worker
PY     := python3   # the host ships python3, not a bare `python`

.PHONY: help install setup doctor dev build check check-scripts prisma-client lint typecheck test test-web test-worker \
        test-integration test-e2e test-coverage check-schema check-privacy check-vocabulary check-traceability up down health db-push \
        eval-requirements

help: ## Show this help
	@grep -E '^[a-zA-Z0-9_-]+:.*?## .*$$' $(MAKEFILE_LIST) \
		| awk 'BEGIN{FS=":.*?## "}{printf "  \033[36m%-18s\033[0m %s\n", $$1, $$2}'

install: ## Install web dependencies and turn on the git pre-commit hook
	@# Relative on purpose (see .githooks/pre-commit). No .git: a source archive.
	@if [ -e .git ]; then git config core.hooksPath .githooks; fi
	cd $(WEB) && npm install

setup: install ## Full local setup: web + worker deps, DB, and non-clobbering template copies
	$(PY) -m pip install -r $(WORKER)/requirements.txt -r $(WORKER)/requirements-dev.txt
	$(MAKE) db-push
	@# Only the inert .env template. Settings are set in the web; private inputs
	@# (resume/) are never templated into place — see resume/README.md.
	@for f in .env; do \
		src=$(WORKER)/$$f.example; dst=$(WORKER)/$$f; \
		if [ -e "$$dst" ]; then echo "kept existing $$dst"; \
		elif [ -f "$$src" ]; then cp "$$src" "$$dst"; echo "created $$dst (fill it in)"; fi; \
	done
	@echo "setup done — run 'make doctor', then open the web and finish Settings"

doctor: ## Preflight: report worker prerequisites (exits non-zero only if a core one is missing)
	cd $(WORKER) && $(PY) -m ats_worker.doctor

dev: ## Run the Next.js dev server (http://localhost:3000)
	cd $(WEB) && npm run dev

build: ## Production build of the web app
	cd $(WEB) && npm run build

check: check-scripts lint typecheck test-coverage ## Run what CI runs on a pull request, except E2E: check scripts, lint, Prisma client, type check, both suites with coverage

check-scripts: check-schema check-privacy check-vocabulary check-traceability ## Run the four check scripts (CI's Web job runs this target)

lint: ## Lint the web app
	cd $(WEB) && npm run lint

prisma-client: ## Generate the Prisma client from schema.prisma
	cd $(WEB) && npx prisma generate

# Both read the generated client: a stale one passes a schema change that CI rejects.
typecheck: prisma-client ## Type-check the web app (Jest does not)
	cd $(WEB) && npx tsc --noEmit

test: test-web test-worker ## Run both test suites

test-web: ## Run the web (Jest) suite
	cd $(WEB) && npm test

test-worker: ## Run the worker (pytest) suite
	cd $(WORKER) && $(PY) -m pytest

test-integration: ## Run the integration tiers (worker run_once + web server actions)
	cd $(WORKER) && $(PY) -m pytest -m integration
	cd $(WEB) && npm run test:integration

test-e2e: ## Run the Playwright e2e suite (builds web, seeds a throwaway DB)
	cd $(WEB) && npm run test:e2e

test-coverage: prisma-client ## Run both suites with coverage (gated by thresholds)
	cd $(WORKER) && $(PY) -m pytest --cov --cov-report=term-missing
	cd $(WEB) && npm run test:coverage

eval-requirements: ## Optional live requirements eval; backend-dependent allowance/cost. Gate: zero false disqualification; see docs/EVALUATION.md
	cd $(WORKER) && PYTHONPATH=. $(PY) tools/requirements_eval.py

check-schema: ## Fail if worker schema.sql drifts from prisma/schema.prisma
	node --no-warnings tools/check_schema_drift.mjs --self-test

check-privacy: ## Fail if a private file (.env, resume, db, config.yaml) is tracked by git
	node tools/check_privacy.mjs --self-test
	node tools/check_privacy.mjs

check-vocabulary: ## Fail if a retired word (docs/GLOSSARY.md) appears in a tracked file
	node tools/check_vocabulary.mjs

check-traceability: ## Fail if SPEC's invariant -> test table names a test that does not exist
	node tools/check_traceability.mjs --self-test

db-push: ## Sync the Prisma schema into the SQLite db
	cd $(WEB) && npx prisma db push

up: ## Build + start the compose stack: web + autoheal, plus schema + worker when the root .env sets COMPOSE_PROFILES=worker (docs/SETUP.md)
	mkdir -p db
	HOST_UID=$$(id -u) HOST_GID=$$(id -g) docker compose up --build -d
	$(MAKE) health

health: ## Wait for ats-web + ats-autoheal to report healthy (polls; treats a missing healthcheck as failure)
	@# A fixed `sleep N && docker inspect` reads `starting` and calls it success — the same
	@# defect as asserting `status=running` at t=0. ats-web has a 40s start_period, so poll:
	@# 60 tries x 2s = ~120s per container, comfortably past it.
	@# `NO-HEALTHCHECK` must FAIL, not pass: a container with no healthcheck reports an
	@# empty .State.Health, and treating that as "fine" would silently un-gate this target
	@# the moment someone drops a healthcheck block.
	@# RestartCount is checked too, and it is not belt-and-braces: a crash-looping container
	@# reads `healthy` with `.State.Status` == `running` for most of each cycle, so polling
	@# health alone passes it — the residual of the very defect this target exists to close.
	@# The check is a DELTA against the count at entry, because the cumulative number says
	@# nothing about now (a container that restarted last week is fine).
	@# RESIDUAL, stated rather than papered over: this catches a container that flaps
	@# BEFORE it ever reads healthy. One that comes up healthy and only then starts
	@# crash-looping is passed, because the poll exits on the first `healthy` — dwelling
	@# long enough to see it would slow every `make up` for a case the container's own
	@# restart policy already surfaces in `docker ps`.
	@# `docker compose up --wait` covers most of this and was considered; it does not treat
	@# a MISSING healthcheck as failure, which is the case that silently un-gates us.
	@# The MISSING arm needs `[ -n "$$s" ]`, NOT `|| echo MISSING`: a failing
	@# `docker inspect` still writes an empty line to STDOUT, so the substitution yields
	@# the empty string and `|| echo` never fires — which left an absent container spinning
	@# the whole timeout before failing with a blank status.
	@for c in ats-web ats-autoheal; do \
		printf 'waiting for %s ' "$$c"; ok=0; \
		rc0=$$(docker inspect -f '{{.RestartCount}}' "$$c" 2>/dev/null || echo 0); \
		for i in $$(seq 1 60); do \
			s=$$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}NO-HEALTHCHECK{{end}}' "$$c" 2>/dev/null); \
			[ -n "$$s" ] || s=MISSING; \
			rc=$$(docker inspect -f '{{.RestartCount}}' "$$c" 2>/dev/null || echo 0); \
			if [ "$$rc" != "$$rc0" ]; then s="crash-looping (RestartCount $$rc0 -> $$rc)"; break; fi; \
			case "$$s" in \
				healthy) ok=1; break ;; \
				unhealthy|NO-HEALTHCHECK|MISSING) break ;; \
			esac; \
			printf '.'; sleep 2; \
		done; \
		if [ "$$ok" = 1 ]; then echo " healthy"; else \
			echo " FAILED ($$s)"; \
			echo "--- docker logs --tail 20 $$c ---"; \
			docker logs --tail 20 "$$c" 2>&1 || true; \
			exit 1; fi; \
	done
	@echo "stack healthy"

down: ## Stop the Docker Compose stack
	docker compose down
