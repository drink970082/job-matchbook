import time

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
    # And name a database for `main`, whose --db takes DB_PATH from the environment, else from
    # the --env file. A test that calls main() without --db would otherwise open the one the
    # operator's environment or `.env` names.
    default_db = tmp_path / "default-applications.db"
    default_db.touch()                      # `main` refuses a file that is not there
    monkeypatch.setenv("DB_PATH", str(default_db))
    # And the CLI homes the quota capture reads its tokens from: a test that reaches main()
    # must not find the operator's login and make a live request with it. With no token in
    # them, the capture ends before any request.
    monkeypatch.setenv("CODEX_HOME", str(tmp_path / "no-codex-home"))
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path / "no-claude-home"))


@pytest.fixture(autouse=True)
def _utc():
    """The schedule counts clock hours of the process's zone: pin it, so no test depends on
    this machine's. A test of another zone passes it in (`pass_due(tz=...)`)."""
    with pytest.MonkeyPatch.context() as m:
        m.setenv("TZ", "UTC")
        time.tzset()
        yield
    time.tzset()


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
