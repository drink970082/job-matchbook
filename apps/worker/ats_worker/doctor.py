"""Preflight for a worker checkout: `make doctor` (or `python -m ats_worker.doctor`).

Prints one ASCII status line per check and exits non-zero ONLY when a universal
prerequisite is missing (worker python deps + a set-up database). Every other row
— provider backend, settings, browser extra, ollama, codex CLI, claude CLI, node, docker, daemon dep,
worker daemon — prints ok/no but never fails the exit code:
which provider is "right" depends on the path the user picks.

Imports only the standard library at load time so it runs even on a checkout whose
deps are missing — the exact state it exists to diagnose (importing `run`/`fetch`
would pull in `bs4`, which may be the missing dep).
"""
from __future__ import annotations

import importlib.util
import os
import shutil
import sqlite3
import sys
from collections import namedtuple

from .providers import (  # stdlib-only
    DEFAULT_API_BASE_URL, DEFAULT_OLLAMA_HOST, PROVIDERS)
from .stealth import stealth_class  # stdlib-only

Check = namedtuple("Check", "label ok detail core")

# Imports needed to run one fetch -> requirements pass; a miss means `make setup` was
# skipped. `apscheduler` (cron daemon only) is deliberately excluded — it imports
# lazily, so requiring it here would
# false-fail a `--once` user.
_WORKER_DEPS = ("requests", "bs4", "pycountry", "geonamescache")


def _env_file(path: str) -> dict:
    # A deliberate 8-line copy of run.load_env — importing run here would
    # pull .fetch -> bs4, the very dep doctor must be able to run without.
    out: dict[str, str] = {}
    try:
        with open(path, encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    key, _, value = line.partition("=")
                    out[key.strip()] = value.strip().strip('"').strip("'")
    except OSError:
        pass
    return out


def _has(find_spec, name: str) -> bool:
    try:
        return find_spec(name) is not None
    except Exception:  # noqa: BLE001 — a broken parent module must read as "missing"
        return False


def _dep_row(find_spec) -> Check:
    missing = [m for m in _WORKER_DEPS if not _has(find_spec, m)]
    return Check("worker python deps", not missing,
                 "all present" if not missing
                 else f"missing {', '.join(missing)} — run: make setup", core=True)


def _db_row(db_path: str | None, connect) -> Check:
    if not db_path:
        return Check("database", False, "DB_PATH is not set, and the worker has no default: put "
                     "the path of the database the web uses in apps/worker/.env", core=True)
    if not os.path.exists(db_path):
        return Check("database", False, f"{db_path} not found — run: make setup", core=True)
    try:
        conn = connect(db_path)
        conn.execute("SELECT 1 FROM job_postings LIMIT 1")
        conn.close()
        return Check("database", True, db_path, core=True)
    except Exception as exc:  # noqa: BLE001
        return Check("database", False, f"{db_path}: {exc} — run: make db-push", core=True)


def _which_row(label: str, cmd: str, which) -> Check:
    path = which(cmd)
    return Check(label, bool(path), path or f"{cmd} not on PATH", core=False)


def _ollama_row(host: str, http_get) -> Check:
    url = host.rstrip("/") + "/api/tags"
    try:
        status = getattr(http_get(url), "status_code", 0)
        return Check("ollama", status == 200,
                     host if status == 200 else f"{host}: HTTP {status}", core=False)
    except Exception as exc:  # noqa: BLE001
        return Check("ollama", False, f"{host}: {exc}", core=False)


def _daemon_dep_row(find_spec) -> Check:
    """`apscheduler` — needed ONLY by the daemon, which is why it is not in _WORKER_DEPS.

    Reported because the failure is otherwise invisible until it is expensive: `--once`
    never imports it, so an install without it passes every other row, installs cleanly as
    a systemd unit, and then crash-loops into `failed` a couple of minutes later — after
    `systemd-analyze verify` has said nothing is wrong.
    """
    ok = _has(find_spec, "apscheduler")
    return Check("daemon dep", ok,
                 "apscheduler present" if ok
                 else "apscheduler MISSING — `--once` works, the daemon will crash-loop "
                      "(pip install -r requirements.txt)", core=False)


def _browser_row(find_spec, stealth) -> Check:
    """The optional browser extra, reported only while browser sources are on. `stealth` is
    the check the browser executor makes; it needs playwright, so that is named first."""
    if not _has(find_spec, "playwright"):
        problem = ("playwright MISSING — every browser-source board fails, and a Workday board "
                   "behind a bot wall stays there")
    elif stealth() is None:
        problem = ("playwright-stealth MISSING or too old — browser-source boards are rendered "
                   "without it, and a site behind a bot wall may not answer")
    else:
        return Check("browser extra", True, "playwright and playwright-stealth present", core=False)
    return Check("browser extra", False, f"browser sources are on, and {problem} "
                 "(pip install -r requirements-browser.txt)", core=False)


def _daemon_row(run_cmd) -> Check:
    """Is the worker supervised, i.e. running as the systemd user unit?

    Informational like the other provider rows: a hand-run `--once` workflow is a
    perfectly good way to use this, so an unsupervised checkout is not a failure. It is
    reported because a daemon that ISN'T running looks identical to one that is simply
    between passes — the pipeline is silent either way.
    """
    code, out = run_cmd(["systemctl", "--user", "is-active", "ats-worker"])
    state = (out or "").strip() or "unknown"
    return Check("worker daemon (systemd unit)", code == 0,
                 "active (systemd --user)" if code == 0
                 else f"{state} — optional; a hand-run `python -m ats_worker.run` does "
                      "NOT show here. See deploy/ats-worker.service.example",
                 core=False)


def _backend_row() -> Check:
    """Lists the backend registry so the operator sees every choice and which one is
    metered."""
    choices = ", ".join(f"{n} (metered)" if p.paid else n for n, p in PROVIDERS.items()
                        if n != "none")
    return Check("provider backend", True,
                 f"chosen in the web (Settings, AI provider); no default, and once the "
                 f"profile is confirmed a pass with none fails settings_invalid. Choices: {choices}", core=False)


def _settings_row(db_path: str | None, connect) -> tuple[Check, tuple, bool]:
    """The providers a pass would use, by the pass's own `settings.resolve` over the stored
    row, and whether each has the key it needs; those providers (none on a failure); and
    whether browser sources are stored on.
    Reads which keys are stored and for which base URL, never a key's value."""
    browser_sources = False

    def no(detail):
        return Check("settings", False, detail, core=False), (), browser_sources
    try:
        from . import settings  # lazy: it imports providers, which may be missing a dep
    except ImportError as exc:
        return no(f"cannot resolve: {exc} — run: make setup")
    if not db_path or not os.path.exists(db_path):
        return no("no database")
    try:
        conn = connect(db_path)
        try:
            conn.row_factory = sqlite3.Row

            def rows(table, columns):
                if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' "
                                    "AND name=?", (table,)).fetchone():
                    return []
                return [dict(r) for r in conn.execute(f"SELECT {columns} FROM {table}")]
            found = [r for r in rows("runtime_settings", "*") if r["id"] == 1]
            keys = {r["name"]: r for r in rows("runtime_secrets", "name, base_url")}
        finally:
            conn.close()
        browser_sources = bool(found and found[0].get("browser_sources"))
        st = settings.resolve(found[0] if found else None, requirements=True, triage=True)
    except settings.SettingsInvalid as exc:
        return no(f"{exc} — set it in the web")
    except Exception as exc:  # noqa: BLE001
        return no(f"cannot read: {exc}")

    stages = (("requirements", st.requirements), ("triage", st.triage))
    named = ", ".join(f"{stage} {p.backend} {p.model or '(default model)'}" for stage, p in stages)
    detail, missing = f"stored in the web: {named}", False
    for stage, p in stages:
        if settings.secret_name(p.backend, p.base_url) and not settings.stored_key(p, keys):
            # An `api` server of the user's own may need no key; these two always do.
            needed = p.base_url in (settings.OPENROUTER_BASE_URL, DEFAULT_API_BASE_URL)
            missing = missing or needed
            detail += (f"; NO KEY is stored for the {stage} provider ({p.backend})"
                       + (": set it in the web (Settings, AI provider, Keys)" if needed
                          else ", which only a keyless server accepts"))
    return Check("settings", not missing, f"{detail}. Test the connection from the web or with "
                 "`python -m ats_worker.run --test-connection`", core=False), \
        (st.requirements, st.triage), browser_sources


def run_checks(*, env, find_spec, which, http_get, connect, db_path, run_cmd,
               stealth=stealth_class) -> list[Check]:
    """Pure check core — all I/O is injected, so tests pass fakes and the real
    main() wires importlib / shutil / requests / sqlite3 / subprocess."""
    settings_row, stages, browser_sources = _settings_row(db_path, connect)
    # The Ollama a pass would call: the stored base URL, else the default one.
    ollama_hosts = sorted({s.base_url for s in stages if s.backend == "ollama"}) \
        or [DEFAULT_OLLAMA_HOST]
    return [
        _dep_row(find_spec),
        _db_row(db_path, connect),
        _backend_row(),
        settings_row,
        *([_browser_row(find_spec, stealth)] if browser_sources else []),
        *(_ollama_row(host, http_get) for host in ollama_hosts),
        _which_row("codex CLI", "codex", which),
        _which_row("claude CLI", "claude", which),
        _which_row("node", "node", which),
        _which_row("docker", "docker", which),
        _daemon_dep_row(find_spec),
        _daemon_row(run_cmd),
    ]


def format_report(checks) -> str:
    width = max(len(c.label) for c in checks)
    return "\n".join(f"  [{'ok' if c.ok else 'no'}] {c.label.ljust(width)}  {c.detail}"
                     for c in checks)


def main(argv=None) -> int:
    # The process environment wins, as in run.main: both must open the same database.
    env_file = _env_file(".env")
    env = {**env_file, **os.environ}
    db_path = os.environ.get("DB_PATH") or env_file.get("DB_PATH")

    def http_get(url):
        import requests  # lazy: requests itself may be the missing dep
        return requests.get(url, timeout=2)

    def run_cmd(argv):
        import subprocess  # lazy, and only reached on the daemon row
        try:
            p = subprocess.run(argv, capture_output=True, text=True, timeout=5)
            return p.returncode, p.stdout
        except (OSError, subprocess.SubprocessError):
            # No systemd, or no user manager. Not an error: the daemon is optional.
            return 1, "unavailable"

    checks = run_checks(env=env, find_spec=importlib.util.find_spec, which=shutil.which,
                        http_get=http_get, connect=sqlite3.connect, db_path=db_path,
                        run_cmd=run_cmd)
    print("doctor — worker preflight\n")
    print(format_report(checks))
    core_fail = [c for c in checks if c.core and not c.ok]
    print()
    if core_fail:
        print(f"FAIL: {len(core_fail)} core prerequisite(s) missing "
              f"({', '.join(c.label for c in core_fail)}). Provider rows are informational.")
        return 1
    print("core prerequisites present. Provider rows above are informational: "
          "read them to pick your requirements path.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
