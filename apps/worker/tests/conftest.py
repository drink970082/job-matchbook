import pytest

from ats_worker import run
from ats_worker.fetch import _pacing, workday
from tests._helpers import bootstrap_db


@pytest.fixture(autouse=True)
def _isolated_pass_lock(tmp_path, monkeypatch):
    """Every test that reaches run.main() takes the pass lock for real, so point the
    no-db fallback at a per-test temp file: the suite must not contend with a live
    pass on this host (nor leave a lock behind in the shared temp dir). A test that
    reaches main() is already isolated by its `--db`, which is where the real lock is
    keyed; this covers the paths that never name one. Tests that exercise the lock
    itself pass their own path explicitly."""
    monkeypatch.setattr(run, "_LOCK_PATH", tmp_path / "pass.lock")
    # And redirect the DEFAULT --db, which `main` reads from the environment. A test that
    # calls main() without naming one would otherwise resolve the operator's real
    # ../web/prisma/applications.db and leave a lock file in the live db/ directory —
    # observed, not hypothetical. Isolating it here covers every such test at once.
    monkeypatch.setenv("DB_PATH", str(tmp_path / "default-applications.db"))
    # And redirect the credential homes the quota telemetry reads. Without this a test
    # that reaches main() finds the OPERATOR'S REAL `~/.codex/auth.json`, authenticates,
    # and makes a live HTTPS call to chatgpt.com — which CLAUDE.md forbids outright
    # ("tests mock everything, no network/keys") and which was costing a real round trip
    # per test unnoticed, because a fast failure looks like a fast pass. It surfaced the
    # moment `_get_json` grew retries and one test went from 0.1s to 30s of real sleeping.
    # Pointing these at an empty temp dir makes `_codex_auth()`/`_claude_token()` return
    # None, so the fetch short-circuits before any socket is opened.
    monkeypatch.setenv("CODEX_HOME", str(tmp_path / "no-codex-home"))
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path / "no-claude-home"))


@pytest.fixture(autouse=True)
def check_loops(monkeypatch):
    """The daemon's connection-test poll is a real thread; a test that starts the daemon
    records the tick here instead."""
    started: list = []
    monkeypatch.setattr(run, "_start_check_loop", started.append)
    return started


@pytest.fixture(autouse=True)
def _no_real_pacing_sleep(monkeypatch):
    """Workday's per-host pacer would really sleep between a test's fake requests;
    give each test a fresh pacer whose sleep is a no-op. test_workday_pacing installs
    its own fake clock on top."""
    monkeypatch.setattr(workday, "_PACER", _pacing.HostPacer(sleep=lambda s: None))


@pytest.fixture
def db_path(tmp_path) -> str:
    """A temp, file-based SQLite db with the Prisma schema applied.

    File-based (not :memory:) so WAL-mode behaviour can be exercised. Schema
    bootstrap is shared with the integration tier via tests._helpers.bootstrap_db.
    """
    return bootstrap_db(tmp_path / "applications.db")


@pytest.fixture(autouse=True)
def _confirmed_profile(monkeypatch, request):
    """The pass tests model a confirmed install: the confirmation gate (#227) would
    otherwise stop every pass before the requirements stage. Tests of the gate itself are marked
    `real_gate` and read the stored `confirmed_at`."""
    if "real_gate" not in request.keywords:
        monkeypatch.setattr(run.db, "profile_confirmed", lambda conn: True)
