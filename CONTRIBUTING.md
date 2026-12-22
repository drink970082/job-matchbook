# Contributing

Thanks for taking a look. This repo holds two cooperating services that share
one SQLite database:

| Service        | What it is                          | Stack                          |
| -------------- | ----------------------------------- | ------------------------------ |
| [`apps/web/`](./apps/web)       | The web app (tracker + dashboard)   | Next.js 14, Prisma, SQLite     |
| [`apps/worker/`](./apps/worker) | The semi-automated pipeline worker  | Python 3.11, pytest            |

See [`docs/SPEC.md`](./docs/SPEC.md) for the authoritative system spec
(architecture, data model, conventions, setup) and [`README.md`](./README.md) for
the product overview.

## Getting started

[SETUP](./docs/SETUP.md) Path A runs the web app from a checkout; Path B adds the native
worker. `make help` lists every target; each wraps a per-service command, so you can
drop into `apps/web/` or `apps/worker/` and run npm or pytest directly. `make test` runs
both suites; the worker suite mocks every external service, so it needs no network and
no keys. CI (`.github/workflows/ci.yml`) runs on every pull request, on pushes to `main`
and nightly, not on pushes to a feature branch: open the PR to get a run.

## Conventions

- **TypeScript / React**: 4-space indent; follow the existing component and
  Server-Action patterns in `apps/web/src/`. Run `make lint` before pushing.
- **Python**: 4-space indent; keep modules pure and inject externals (the test
  suite depends on this). Wiring to real services lives in
  `ats_worker/run.py`.
- **Commits**: short imperative subject, optional `type(scope):` prefix
  (e.g. `feat(worker): ...`, `fix(web): ...`). Keep each commit self-consistent
  and green.
- **Worker dependencies**: any new module-load or test-exercised runtime import
  MUST be mirrored into `apps/worker/requirements-dev.txt` in the same commit
  that adds it to `requirements.txt` — the two files duplicate their pins (no
  include mechanism exists without adding tooling).

## Branching and releases

`main` is the only long-lived branch, and it is always releasable.

```bash
git switch -c feat/dead-link-sweep main   # feat/ · fix/ · docs/ · chore/
# ... commits ...
gh pr create --fill --base main           # CI runs; squash-merge when green
```

- **Everything goes through a pull request**, a one-line doc fix included: a repository
  rule rejects direct pushes to `main`. PRs are squash-merged (one commit per PR on
  `main`) and the branch is deleted automatically.
- **`main` is protected**: force-pushes and branch deletion are blocked, and history
  stays linear. All four CI jobs (`Web`, `Worker`, `E2E`, `Install`) run on every pull request;
  do not merge while one is red, even if GitHub allows it. Long-lived `dev`/`release/*`
  branches are deliberately not used.
- **Agent sessions** follow the same rules plus a few extra guards (claiming work
  through `PROGRESS.md`, verifying a PR's base, the squash-divergence conflict recipe,
  and what a session may merge on its own): [`docs/DEVELOPMENT.md`](./docs/DEVELOPMENT.md)
  §7.
- **Releases** are [SemVer](https://semver.org/) tags on `main`. To cut one: move
  `CHANGELOG.md`'s `[Unreleased]` entries into a new dated version section, bump the
  version in `apps/web/package.json`, `apps/worker/pyproject.toml` and the `ATS_VERSION`
  default in `docker-compose.yml` (every occurrence), then tag. The tag runs
  `.github/workflows/release-images.yml`, which refuses a tag that differs from those
  versions and pushes the web, worker and worker-browser images to GHCR (linux/amd64 and
  linux/arm64) under the version and `latest`. Once it is green, `cp .env.example
  env.example && gh release create vX.Y.Z docker-compose.yml env.example` with that section
  as the notes: SETUP's install downloads those two files from the latest release. Running
  the workflow by hand is a dry run that builds and pushes nothing.
- **Building the images from a checkout**: `make up` adds `docker-compose.build.yml`, which
  builds them under local tags (`ats-*:local`) and starts the stack.
