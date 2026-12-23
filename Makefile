# Entry points for the Job Matchbook repo (web app + pipeline worker).
# Thin wrappers over the per-package commands — no new tooling required.

.DEFAULT_GOAL := help
WEB    := apps/web
WORKER := apps/worker
PY     := python3   # the host ships python3, not a bare `python`

.PHONY: help install setup doctor dev build check check-scripts prisma-client lint typecheck test test-web test-worker \
        test-integration test-e2e test-coverage check-schema check-privacy check-vocabulary check-traceability up demo demo-down down health db-push \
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
	@# Only the inert .env template. Settings are set in the web.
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

check: check-scripts lint typecheck test-coverage ## Run what CI runs on a pull request, except E2E and Install: check scripts, lint, Prisma client, type check, both suites with coverage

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

up: ## Install and start from this checkout: a new checkout gets a .env (web + worker); then builds and starts schema + web + autoheal, plus the worker when .env sets COMPOSE_PROFILES=worker (docs/SETUP.md)
	@# Only on a new checkout: a database with no .env is a native-worker install, and the
	@# template's worker profile would start a second worker on it. The uid goes in the file
	@# so that a plain `docker compose up` later runs as the same user.
	@if [ ! -e .env ] && [ ! -e db/applications.db ]; then \
		sed -e "s/^# HOST_UID=.*/HOST_UID=$$(id -u)/" -e "s/^# HOST_GID=.*/HOST_GID=$$(id -g)/" .env.example > .env; \
		echo "created .env from .env.example"; fi
	mkdir -p db
	HOST_UID=$$(id -u) HOST_GID=$$(id -g) docker compose up --build -d
	$(MAKE) health
	@port=$$(sed -n 's/^WEB_PUBLISH_PORT=//p' .env 2>/dev/null | tail -1); \
		echo "open http://127.0.0.1:$${port:-3000} and follow the setup checklist"

health: ## Wait for ats-web + ats-autoheal to report healthy (polls; treats a missing healthcheck as failure)
	@# Polls, because one `docker inspect` after a fixed sleep reads `starting`. ats-web has
	@# a 40s start_period; 60 tries x 2s = ~120s per container.
	@# `NO-HEALTHCHECK` fails: a container with no healthcheck reports an empty
	@# .State.Health, and passing it would un-gate this target when a healthcheck block goes.
	@# `docker compose up --wait` does not fail on a missing healthcheck, so it is not used.
	@# RestartCount is checked as a delta against the count at entry: a crash-looping
	@# container reads `healthy` and `running` for most of each cycle. Residual: a container
	@# that reads healthy first and crash-loops later passes, because the poll exits on the
	@# first `healthy`; its restart policy shows it in `docker ps`.
	@# The MISSING arm needs `[ -n "$$s" ]`, not `|| echo MISSING`: a failing
	@# `docker inspect` still writes an empty line to stdout, so `|| echo` never fires.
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

DEMO := docker compose -f docker-compose.demo.yml

demo: ## Try it with invented data: no key, no job board, no model (web on 3200, MCP on 3201)
	$(DEMO) up --build -d --wait web
	@echo "demo ready: http://127.0.0.1:$${DEMO_WEB_PORT:-3200}  (stop it and delete its data: make demo-down)"
	@echo "connect Claude Code: claude mcp add --transport http matchbook-demo http://127.0.0.1:$${DEMO_MCP_PORT:-3201}/mcp --header \"Authorization: Bearer matchbook-demo\""

demo-down: ## Stop the demo and delete its data
	$(DEMO) down --volumes

down: ## Stop the Docker Compose stack
	docker compose down
