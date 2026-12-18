"""The pass lock: one pipeline pass at a time per database."""
from __future__ import annotations

import errno
import fcntl
import os
from contextlib import contextmanager
from pathlib import Path


# One pipeline pass at a time per DB. Keyed on the resolved --db path (see
# `_lock_path_for`) rather than on the temp dir, because the temp dir is not something
# two passes on the same host agree on: a systemd unit with PrivateTmp=yes, or a cron
# job with a sanitized env, resolves a different one than an interactive shell that
# exports TMPDIR — so both would acquire and both would check the same rows, which
# is the failure that costs provider quota. The DB path is what they DO agree on.


def _lock_path_for(db_path) -> Path:
    """The pass lock for one database: `<db>.pass.lock`, beside the DB itself.

    `resolve()` so a relative `--db`, a symlinked checkout and an absolute path all
    land on ONE file — the guard is void the moment two passes name it differently.
    Beside the DB rather than in the temp dir for the reason above, and the sidecar
    naming matches what SQLite already puts there (`-wal`, `-shm`); the web container
    bind-mounts that directory but never takes this lock.
    """
    db = Path(db_path).resolve()
    return db.with_name(db.name + ".pass.lock")


class PassInProgress(RuntimeError):
    """Another pipeline pass on this host already holds the lock."""


def _recorded_holder(fd) -> str:
    """The pid recorded in the lock file, but only if a process by that number is
    actually alive — else "unknown".

    The file is never unlinked, so whatever pid it holds outlives its writer. Two ways
    a contender would otherwise report a corpse as the live holder and send the
    operator hunting a process that does not exist: a read-only holder cannot
    overwrite the previous pid at all, and even a writable one has a window between
    taking the flock and writing. Liveness is the only thing that distinguishes them
    from here. A recycled pid can still mislead — which is exactly why the lock is an
    flock and the pid is a diagnostic, not the mechanism.
    """
    raw = os.pread(fd, 32, 0).decode("utf-8", "replace").strip()
    try:
        os.kill(int(raw), 0)
    except ValueError:
        return "unknown"                 # empty file, or not a number
    except ProcessLookupError:
        return "unknown"                 # recorded, but that process is gone
    except PermissionError:
        return raw                       # alive, just not ours to signal (a root pass)
    except OSError:
        return "unknown"
    return raw


def _lock_open_error(path, exc) -> str:
    """The message for a lock we could not open AT ALL. Opening is not contention and
    must never be reported as it, so it names the path and the fix."""
    return (f"cannot open the pass lock at {path}: {exc}. Nothing is wrong with the "
            f"pipeline — fix the file (check its owner and mode) or point --db at a "
            f"directory this user can write.")


@contextmanager
def pass_lock(path=None, db_path=None):
    """Hold the pass lock for one database for the duration of one whole pass.

    `flock` rather than a bare PID file, because staleness then solves itself: the
    kernel drops the lock when the holder dies, so a host killed mid-pass leaves a
    file the next pass can take immediately — no manual cleanup, and no guessing
    whether a recorded pid is the same process or a reused number. Release therefore
    covers every exit: normal return, exception, SIGINT (the `finally` runs), and
    SIGTERM/SIGKILL (the kernel releases it with the process).

    Raises `PassInProgress` at once if another pass holds it — never blocks, never
    queues. The file is only truncated and rewritten with the holder's pid, never
    unlinked: unlinking races (a second process can end up holding a lock on an inode
    that is no longer the one at this path).

    An unwritable lock file degrades to a read-only hold rather than failing: `flock`
    needs no write access, so refusing there would trade a working guard for a broken
    daemon (see the PermissionError branch).
    """
    # An explicit `path` wins over `db_path`, so a test can point the lock anywhere.
    path = Path(path) if path is not None else _lock_path_for(db_path)
    _flags = os.O_CREAT | os.O_CLOEXEC | os.O_NOFOLLOW
    try:
        # O_NOFOLLOW: the temp dir is world-writable and sticky, so refuse to follow a
        # symlink another user planted at this path rather than truncating its target.
        fd = os.open(str(path), os.O_RDWR | _flags, 0o644)
    except PermissionError:
        # `flock` needs no write access, so an unwritable lock file must not stop the
        # guard from WORKING — it only stops the pid diagnostic. This matters because
        # the failure is otherwise both permanent and invisible: one accidental
        # `sudo python -m ats_worker.run` leaves a root-owned file that is never
        # unlinked (by design, see above), and every pass after the launch pass
        # runs inside the APScheduler job, so the RuntimeError below would be raised there,
        # where the executor catches and logs it. The unit would stay `active
        # (running)`, report a healthy schedule, and never complete a pass — which is
        # the worse failure, not the better one. Degrade to read-only instead.
        try:
            fd = os.open(str(path), os.O_RDONLY | _flags)
            read_only = True
        except OSError as exc:
            # Not even readable — a 0600 file owned by someone else lands HERE, not in
            # the generic branch below, because EACCES is a PermissionError. Nothing to
            # degrade to, so fail loud like any other unopenable lock.
            raise RuntimeError(_lock_open_error(path, exc)) from exc
    except OSError as exc:
        # Opening the lock is NOT contention, and must not be reported as it. A missing
        # TMPDIR, a symlink refused by O_NOFOLLOW (ELOOP), a read-only filesystem
        # (EROFS) — each fails here forever, and "never unlinked" means nothing
        # self-heals. Fail loud and name the path, rather than a traceback or a false
        # "already running".
        raise RuntimeError(_lock_open_error(path, exc)) from exc
    else:
        read_only = False
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            if exc.errno not in (errno.EWOULDBLOCK, errno.EAGAIN):
                # flock unsupported or broken on this filesystem (NFS without lockd, some
                # FUSE mounts). Reporting that as contention would refuse EVERY pass
                # forever while telling the operator a pass is already running.
                raise RuntimeError(
                    f"the pass lock at {path} could not be taken: {exc}. This is not "
                    f"contention — the filesystem holding it does not support flock. "
                    f"Put the DB on a local filesystem."
                ) from exc
            raise PassInProgress(
                f"another pipeline pass is already running on this host "
                f"(pid {_recorded_holder(fd)}, lock {path}) — refusing to start a "
                f"second one; a duplicate pass would re-spend provider quota"
            ) from None
        if read_only:
            # The lock is held and doing its job; only the pid record is unavailable,
            # so the file keeps whatever pid its last writable holder left. That is why
            # a contender checks liveness (_recorded_holder) instead of trusting the
            # bytes — otherwise it would name a corpse as the running pass. Say all of
            # it out loud: the operator should fix the file's owner, not learn to
            # ignore a degraded lock.
            print(f"[pass] holding {path} read-only (pid {os.getpid()} NOT recorded — "
                  f"this file is not writable by this user, so it still holds an older "
                  f"pid. Check its owner and mode)", flush=True)
        else:
            os.ftruncate(fd, 0)
            os.write(fd, f"{os.getpid()}\n".encode())
            # Printed because the guard is void between two passes that resolve the
            # path differently, and that is otherwise undetectable from the outside.
            print(f"[pass] holding {path} (pid {os.getpid()})", flush=True)
        yield path
    finally:
        os.close(fd)   # releases the flock
