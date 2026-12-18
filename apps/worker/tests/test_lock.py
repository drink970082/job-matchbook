"""The pass lock: one pipeline pass at a time per database (the wiring in main: test_run.py)."""
from __future__ import annotations

import errno
import os

import pytest

from ats_worker import lock


def test_a_second_pass_is_refused_while_the_first_holds_the_lock(tmp_path):
    # The real race: a hand-run pass landing inside a scheduled one. The second
    # acquisition must fail IMMEDIATELY (no blocking, no queueing) and name the holder.
    # Two fds on one file conflict under flock even inside one process, so this needs
    # no subprocess.
    path = tmp_path / "pass.lock"
    with lock.pass_lock(path):
        with pytest.raises(lock.PassInProgress) as exc:
            with lock.pass_lock(path):
                pytest.fail("a second pass acquired a lock the first one holds")
    assert str(os.getpid()) in str(exc.value)      # says WHICH process holds it
    assert "quota" in str(exc.value)               # and why a duplicate pass matters

    with lock.pass_lock(path):                      # released on normal exit
        pass


def test_a_stale_lockfile_does_not_wedge_the_pipeline(tmp_path):
    # Host killed mid-pass: the file survives with a dead pid in it, but the kernel
    # dropped the flock with the process. The next pass must take it with no operator
    # deleting anything by hand.
    #
    # This has to be a REAL subprocess that is REALLY killed. Writing a dead pid into a
    # file nobody ever flocked would pass against a plain PID-file implementation too,
    # and kernel-release-on-death is the entire reason flock was chosen over one.
    import subprocess
    import sys
    path = tmp_path / "pass.lock"
    holder = subprocess.Popen(
        [sys.executable, "-c",
         "import fcntl,os,sys\n"
         "fd = os.open(sys.argv[1], os.O_RDWR | os.O_CREAT, 0o644)\n"
         "fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)\n"
         "os.ftruncate(fd, 0); os.write(fd, f'{os.getpid()}\\n'.encode())\n"
         "print('held', flush=True)\n"
         "sys.stdin.read()\n",
         str(path)],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    try:
        assert holder.stdout.readline().strip() == "held"
        with pytest.raises(lock.PassInProgress):     # genuinely held by another process
            with lock.pass_lock(path):
                pytest.fail("took a lock another process holds")
        holder.kill()                               # SIGKILL: no cleanup can run
        holder.wait(timeout=10)
    finally:
        if holder.poll() is None:
            holder.kill()
            holder.wait(timeout=10)

    assert path.exists()                            # nothing unlinked it
    assert path.read_text().strip() == str(holder.pid)   # ... and it still names the dead pid
    with lock.pass_lock(path):                       # taken anyway, no manual cleanup
        assert path.read_text().strip() == str(os.getpid())


def test_an_unopenable_lock_is_not_reported_as_contention(tmp_path):
    # A root-owned leftover from one sudo run, a 0600 file, a missing TMPDIR: each makes
    # os.open fail forever, and "never unlinked" means nothing self-heals. The one thing
    # it must NOT do is claim a pass is already running, which would send the operator
    # hunting a process that does not exist.
    path = tmp_path / "missing-dir" / "pass.lock"
    with pytest.raises(RuntimeError) as exc:
        with lock.pass_lock(path):
            pytest.fail("opened a lock under a directory that does not exist")
    assert not isinstance(exc.value, lock.PassInProgress)
    assert str(path) in str(exc.value)              # names the path to fix
    assert "--db" in str(exc.value)


def test_an_unwritable_lock_still_guards_the_pass(tmp_path, capsys):
    # The expensive shape of the same failure: one accidental `sudo python -m
    # ats_worker.run` leaves a root-owned lock file that is never unlinked. flock needs
    # no write access, so refusing here would trade a WORKING guard for a daemon that
    # stays `active (running)`, reports a healthy schedule and never completes a pass —
    # the RuntimeError would be raised inside the APScheduler job, where the executor
    # catches and logs it. Degrade to a read-only hold instead.
    path = tmp_path / "pass.lock"
    path.write_text("999\n")
    path.chmod(0o444)
    with lock.pass_lock(path):
        # still exclusive: a second pass is refused, which is the whole point
        with pytest.raises(lock.PassInProgress):
            with lock.pass_lock(path):
                pytest.fail("two passes held an unwritable lock at once")
    out = capsys.readouterr().out
    assert "read-only" in out                    # the degradation is announced,
    assert "NOT recorded" in out                 # and so is the lost pid diagnostic


def test_an_unreadable_lock_fails_loud_instead_of_degrading(tmp_path, monkeypatch):
    # The read-only fallback exists for a lock we can still READ. One we cannot open at
    # all has nothing to degrade to, so it must fail loud like any other unopenable
    # lock — never silently proceed without a guard, and never claim contention.
    path = tmp_path / "pass.lock"
    path.write_text("1\n")
    real_open = os.open

    def denied(p, flags, *a, **kw):     # both modes refused, as for a 0600 file
        if str(p) == str(path):         # owned by another user
            raise PermissionError(errno.EACCES, "Permission denied")
        return real_open(p, flags, *a, **kw)

    monkeypatch.setattr(lock.os, "open", denied)
    with pytest.raises(RuntimeError) as exc:
        with lock.pass_lock(path):
            pytest.fail("held a lock that could not be opened in either mode")
    assert not isinstance(exc.value, lock.PassInProgress)
    assert str(path) in str(exc.value)
    assert "--db" in str(exc.value)


def test_a_contender_never_names_a_dead_pid_as_the_holder(tmp_path):
    # The lock file is never unlinked, so its pid outlives the process that wrote it.
    # A read-only holder cannot overwrite it at all, and even a writable one has a
    # window between taking the flock and writing — so the bytes alone would make a
    # contender report a corpse as the running pass and send the operator hunting a
    # process that does not exist. That is the very "is this pid the same process"
    # guessing game flock exists to avoid.
    path = tmp_path / "pass.lock"
    path.write_text("999999\n")                  # a pid that is not running
    path.chmod(0o444)                            # force the read-only hold
    with lock.pass_lock(path):
        with pytest.raises(lock.PassInProgress) as exc:
            with lock.pass_lock(path):
                pytest.fail("two passes held the lock at once")
    assert "pid unknown" in str(exc.value)
    assert "999999" not in str(exc.value)


def test_a_contender_names_the_holder_when_the_pid_is_live(tmp_path):
    # The diagnostic still works in the normal case — the liveness check must not
    # turn every contention message into a useless "unknown".
    path = tmp_path / "pass.lock"
    with lock.pass_lock(path):
        with pytest.raises(lock.PassInProgress) as exc:
            with lock.pass_lock(path):
                pytest.fail("two passes held the lock at once")
    assert f"pid {os.getpid()}" in str(exc.value)


def test_a_filesystem_without_flock_is_not_reported_as_contention(monkeypatch, tmp_path):
    # NFS without lockd, some FUSE mounts: flock raises ENOLCK/ENOSYS rather than
    # EWOULDBLOCK. Reporting that as contention refuses EVERY pass forever while telling
    # the operator one is already running — a permanent silent outage.
    def no_locks(fd, op):
        raise OSError(errno.ENOLCK, "No locks available")
    monkeypatch.setattr(lock.fcntl, "flock", no_locks)
    with pytest.raises(RuntimeError) as exc:
        with lock.pass_lock(tmp_path / "pass.lock"):
            pytest.fail("took a lock on a filesystem that cannot lock")
    assert not isinstance(exc.value, lock.PassInProgress)
    assert "not contention" in str(exc.value)


def test_the_lock_is_keyed_on_the_db_not_on_the_temp_dir(tmp_path, monkeypatch):
    # THE MONEY CASE. A systemd unit with PrivateTmp=yes, or a cron job with a sanitized
    # env, resolves a different temp dir than an interactive shell that exports TMPDIR.
    # Keyed on the temp dir, both passes acquired and both checked the same rows on
    # the paid backend. Keyed on the db, the second one is refused however TMPDIR moves.
    db = tmp_path / "applications.db"
    db.touch()
    with lock.pass_lock(db_path=db):
        with pytest.raises(lock.PassInProgress):
            with lock.pass_lock(db_path=str(db)):   # str vs Path
                pytest.fail("two passes acquired the same db — quota spent twice")

    # ...and a relative path naming the same file is still the same lock.
    monkeypatch.chdir(tmp_path)
    with lock.pass_lock(db_path=db):
        with pytest.raises(lock.PassInProgress):
            with lock.pass_lock(db_path="applications.db"):
                pytest.fail("a relative --db dodged the guard")

    # Two checkouts pointed at two DBs are genuinely independent and must NOT block.
    other = tmp_path / "other" / "applications.db"
    other.parent.mkdir()
    other.touch()
    with lock.pass_lock(db_path=db):
        with lock.pass_lock(db_path=other):
            pass

    assert lock._lock_path_for(db) == tmp_path / "applications.db.pass.lock"


def test_the_lock_is_released_when_the_pass_raises(tmp_path):
    path = tmp_path / "pass.lock"
    with pytest.raises(ValueError):
        with lock.pass_lock(path):
            raise ValueError("boom")
    with lock.pass_lock(path):
        pass
