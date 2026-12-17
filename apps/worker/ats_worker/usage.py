"""Subscription quota telemetry: after a stage ran on a subscription CLI, read what is left
of that subscription from the provider's own usage endpoint and store it in `quota.json`,
which the web's quota bar shows.

`quota.json` maps a backend, by its `providers` name (`codex`, `claude-code`), to its snapshot:
`{backend, plan_type, limits: [{key, used_percent, window_minutes, resets_at}], as_of}`. A
logged-out backend also has `auth_required`, a ready-to-paste `login_command`, which the web
shows with no branch per backend, and `login_mark` (see `_login_mark`). A capture replaces its
own entry and keeps the others.

No line printed here holds a token, an account detail or the text of an answer: an exception is
named by its type, an unexpected answer by its keys.

Each snapshot describes the budget its provider spends: the ChatGPT subscription for `codex`,
the Claude subscription for `claude-code`. The metered `api` backend has no percent-of-quota
endpoint, so it has no snapshot.

`codex exec --json` never reports `rate_limits`; reading them from a session rollout would
leave the whole prompt on disk. So codex calls stay `--ephemeral` and the endpoint is asked.
"""
from __future__ import annotations

import fcntl
import http.client
import json
import math
import os
import ssl
import sys
import threading
import time
import urllib.error
import urllib.request
from contextlib import contextmanager, suppress
from datetime import datetime

_TIMEOUT = 10
# The codex endpoint answers 403 intermittently: the same request gets a 403 and a 200 within
# a minute (Cloudflare, which also refuses the codex CLI itself at times: openai/codex#18688).
# A 403 is therefore no verdict on the login or the quota. The growing gaps cover a short blip
# and a short-lived rate limit. Both are read at call time, so a test can shorten them.
_ATTEMPTS = 4
_RETRY_SLEEPS = (2.0, 8.0, 20.0)

CODEX_USAGE_URL = "https://chatgpt.com/backend-api/codex/usage"
CLAUDE_USAGE_URL = "https://api.anthropic.com/api/oauth/usage"

# chatgpt.com refuses (403) urllib's default `Python-urllib/3.x` and a browser-looking
# `Mozilla/5.0`; an honest client name passes.
_USER_AGENT = "ats-worker/1.0"

# Claude names its windows; codex reports raw seconds. The `limits[]` rows carry a
# `group` ("session" / "weekly") that maps to a duration; the flat buckets are keyed by
# name. An unmapped name yields None and the bar shows a generic label.
_CLAUDE_GROUP_MINUTES = {"session": 300, "weekly": 10080}
_CLAUDE_BUCKET_MINUTES = {
    "five_hour": 300,
    "seven_day": 10080,
    "seven_day_sonnet": 10080,
    "seven_day_opus": 10080,
}

# Per backend: the variable that moves the CLI's home, its default under $HOME, and the
# command that logs in again.
_CLI_LOGIN = {
    "codex": ("CODEX_HOME", ".codex", "codex login --device-auth"),
    "claude-code": ("CLAUDE_CONFIG_DIR", ".claude", "claude auth login"),
}
# A claude CLI with one of these set uses it and needs no credentials file.
_CLAUDE_ENV_LOGINS = ("CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY")


class LoginRequired(Exception):
    """The backend's CLI is logged out: it stored no usable token, or the endpoint answered
    401 to the one it stored."""


def _finite(text: str) -> float:
    """A JSON number; ValueError for `NaN`, `Infinity` and one too large for a float, which
    the web could not read back."""
    value = float(text)
    if not math.isfinite(value):
        raise ValueError("not a finite number")
    return value


def _loads(text: str):
    """Parse JSON; ValueError for anything that is none, nested too deep for the parser
    included."""
    try:
        return json.loads(text, parse_constant=_finite, parse_float=_finite)
    except RecursionError:
        raise ValueError("nested too deep") from None


def _cause(exc: BaseException) -> str:
    """An exception for the log: its type and the system's words for an error number. Never
    its message, which can quote a header with the token in it."""
    text = type(exc).__name__
    reason = getattr(exc, "reason", None)
    if isinstance(reason, BaseException):           # URLError wraps the one that says why
        return f"{text} ({_cause(reason)})"
    number = getattr(exc, "errno", None)
    if not isinstance(number, int) or number <= 0 or isinstance(exc, ssl.SSLError):
        return text                 # a resolver's or OpenSSL's number is no system error
    return f"{text}: {os.strerror(number)}"


def _keys(data: dict) -> str:
    return f"its keys are {sorted(data)}"[:160]


def _read_object(path: str) -> dict:
    """The JSON object in a file; empty when the file is missing, unreadable, cut off or
    holds anything else."""
    try:
        with open(path, encoding="utf-8") as fh:
            data = _loads(fh.read())
    except (OSError, ValueError):       # ValueError: malformed JSON, or bytes that are no text
        return {}
    return data if isinstance(data, dict) else {}


def _get_json(url: str, headers: dict, *, attempts: int | None = None, sleep=None):
    """GET `url` and parse the JSON body, up to `_ATTEMPTS` times; None when no attempt
    answered. Raises `LoginRequired` on a 401.

    A 401 and a 404 are not retried: they would be answered the same. At worst (an endpoint
    that hangs) this takes `attempts * _TIMEOUT + sum(_RETRY_SLEEPS)`, 70 s, inside the pass.
    """
    attempts = _ATTEMPTS if attempts is None else attempts
    sleep = time.sleep if sleep is None else sleep
    for attempt in range(1, attempts + 1):
        data, retryable = _get_json_once(url, headers)
        if data is not None or not retryable:
            return data
        if attempt < attempts:
            delay = _RETRY_SLEEPS[min(attempt - 1, len(_RETRY_SLEEPS) - 1)]
            print(f"[quota] retrying {url} in {delay:.0f}s ({attempt + 1}/{attempts})")
            sleep(delay)
    return None


def _get_json_once(url: str, headers: dict):
    """One GET -> `(data, retryable)`; `data` is None on a failure, whose cause is printed.

    Only the failures a provider produces are caught. `capture_usage` catches the rest, so a
    pass never fails on telemetry."""
    req = urllib.request.Request(url, headers=headers, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=_TIMEOUT) as resp:
            if resp.status != 200:      # urlopen raises on 4xx and 5xx, not on a 204
                print(f"[quota] {url} returned HTTP {resp.status}")
                return None, False
            return _loads(resp.read().decode("utf-8")), False
    except urllib.error.HTTPError as exc:
        print(f"[quota] {url} returned HTTP {exc.code}")
        if exc.code == 401:
            raise LoginRequired("the endpoint refused the stored token") from None
        return None, exc.code != 404
    except (urllib.error.URLError, http.client.HTTPException, OSError, ValueError) as exc:
        # HTTPException is named because a truncated body (IncompleteRead) is neither an
        # OSError nor a ValueError.
        print(f"[quota] {url} failed: {_cause(exc)}")
        return None, True


def _epoch(value):
    """A reset time as epoch seconds: codex sends an int, Claude an ISO-8601 string."""
    if isinstance(value, (int, float)):
        return int(value)
    if isinstance(value, str) and value.strip():
        try:
            return int(datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp())
        except ValueError:
            return None
    return None


def _snapshot(backend: str, plan_type, limits: list) -> dict:
    """A snapshot without its `as_of`, which `capture_usage` adds when it stores it."""
    return {"backend": backend, "plan_type": plan_type, "limits": limits}


def _cli_home(backend: str) -> str:
    """The directory a CLI keeps its login in: its own variable (with `~` expanded, since
    systemd does not expand it), else its default."""
    variable, default, _ = _CLI_LOGIN[backend]
    return os.path.abspath(os.path.expanduser(os.environ.get(variable) or f"~/{default}"))


def _login_command(backend: str) -> str:
    """The command that logs the CLI in again, in the directory the worker reads. That
    directory is written `$HOME`-relative, so the web never shows a username."""
    variable, default, command = _CLI_LOGIN[backend]
    home, user = _cli_home(backend), os.path.abspath(os.path.expanduser("~"))
    if home == os.path.join(user, default):
        return command
    if home.startswith(user + os.sep):
        home = "$HOME" + home[len(user):]
    return f'{variable}="{home}" {command}'


def _other_login(backend: str) -> bool:
    """Whether the CLI is logged in with a key or a token of its own, which comes before the
    subscription login: `_login_command` would not replace it."""
    if backend == "claude-code":
        return any(os.environ.get(v) for v in _CLAUDE_ENV_LOGINS)
    try:
        return bool(os.environ.get("CODEX_API_KEY")) or _codex_auth() is None
    except LoginRequired:
        return False


# --- codex / ChatGPT ------------------------------------------------------


def _codex_auth() -> tuple[str, str] | None:
    """`(access_token, account_id)` from the codex login, or None for a login with an API
    key, which has no subscription. Raises `LoginRequired`."""
    path = os.path.join(_cli_home("codex"), "auth.json")
    auth = _read_object(path)
    tokens = auth.get("tokens")
    tokens = tokens if isinstance(tokens, dict) else {}
    token, account = tokens.get("access_token"), tokens.get("account_id")
    if not token or not account:
        if auth.get("OPENAI_API_KEY") or os.environ.get("CODEX_API_KEY"):
            return None
        raise LoginRequired(f"no readable tokens in {path}")
    return str(token), str(account)


def fetch_codex_usage() -> dict | None:
    """The codex snapshot, or None when the endpoint gave none. Raises `LoginRequired`.
    Reads the same accounting `codex /status` shows: `rate_limit.primary_window` /
    `secondary_window`, each with `used_percent`, `limit_window_seconds` and `reset_at`."""
    auth = _codex_auth()
    if auth is None:
        print("[quota] codex: logged in with an API key, so there is no subscription usage to show")
        return None
    token, account = auth
    data = _get_json(CODEX_USAGE_URL, {
        "Authorization": f"Bearer {token}",
        "chatgpt-account-id": account,
        "Accept": "application/json",
        "User-Agent": _USER_AGENT,
    })
    if not isinstance(data, dict):
        if data is not None:            # _get_json already spoke for a None
            print(f"[quota] codex: 200 but body is {type(data).__name__}, not an object")
        return None
    rate = data.get("rate_limit")
    if not isinstance(rate, dict):
        print(f"[quota] codex: 200 but no rate_limit object; {_keys(data)}")
        return None
    limits = []
    for key in ("primary", "secondary"):
        window = rate.get(f"{key}_window")
        if not isinstance(window, dict) or window.get("used_percent") is None:
            continue
        secs = window.get("limit_window_seconds")
        limits.append({
            "key": key,
            "used_percent": window.get("used_percent"),
            "window_minutes": int(secs // 60) if isinstance(secs, (int, float)) else None,
            "resets_at": _epoch(window.get("reset_at")),
        })
    if not limits:
        print(f"[quota] codex: 200 but no usable window; {_keys(rate)}")
        return None
    return _snapshot("codex", data.get("plan_type"), limits)


# --- claude-code / Claude -------------------------------------------------


def _claude_login() -> dict:
    """The claude CLI's stored login (`accessToken`, `refreshToken`, `expiresAt` in ms);
    empty when there is none."""
    data = _read_object(os.path.join(_cli_home("claude-code"), ".credentials.json"))
    login = data.get("claudeAiOauth")
    return login if isinstance(login, dict) else {}


def _claude_limits(data: dict) -> list:
    """The windows of either response shape. `limits[]` is the richer one: each row has a
    `group` that maps to a duration, and a `weekly_scoped` row names its model, which tells
    "72% of the weekly pool" from "2% of one model's part". An account without it has the
    flat named buckets (`five_hour`, `seven_day`, each `{utilization, resets_at}`)."""
    rows = data.get("limits")
    if isinstance(rows, list):
        out = []
        for row in rows:
            if not isinstance(row, dict) or row.get("percent") is None:
                continue
            kind = str(row.get("kind") or "usage")
            model = (((row.get("scope") or {}).get("model") or {}).get("display_name"))
            out.append({
                "key": f"{kind} ({model})" if model else kind,
                "used_percent": row.get("percent"),
                "window_minutes": _CLAUDE_GROUP_MINUTES.get(str(row.get("group") or "")),
                "resets_at": _epoch(row.get("resets_at")),
            })
        if out:
            return out
    out = []
    for key, minutes in _CLAUDE_BUCKET_MINUTES.items():
        bucket = data.get(key)
        if not isinstance(bucket, dict) or bucket.get("utilization") is None:
            continue
        out.append({
            "key": key,
            "used_percent": bucket.get("utilization"),
            "window_minutes": minutes,
            "resets_at": _epoch(bucket.get("resets_at")),
        })
    return out


def fetch_claude_usage() -> dict | None:
    """The Claude subscription's snapshot, or None when the endpoint gave none. Raises
    `LoginRequired`."""
    login = _claude_login()
    token = login.get("accessToken")
    if not token:
        if sys.platform == "darwin" or any(os.environ.get(v) for v in _CLAUDE_ENV_LOGINS):
            # The CLI keeps its login in the macOS keychain, or takes it from the variable:
            # no file is no logout there.
            print("[quota] claude-code: no credentials file to read the usage with; the CLI "
                  "may be logged in without one")
            return None
        raise LoginRequired(f"no readable token in {_cli_home('claude-code')}/.credentials.json")
    try:
        data = _get_json(CLAUDE_USAGE_URL, {
            "Authorization": f"Bearer {token}",
            "anthropic-beta": "oauth-2025-04-20",
            "Accept": "application/json",
            "User-Agent": _USER_AGENT,
        })
    except LoginRequired:
        # The access token lasts hours and only the CLI renews it, so one that ran out is
        # refused after a pass that made no claude call. That alone is no logout; calls that
        # failed for the login are (`capture_usage`).
        expires = login.get("expiresAt")
        if login.get("refreshToken") and isinstance(expires, (int, float)) \
                and expires <= time.time() * 1000:
            print("[quota] claude-code: the access token ran out; the claude CLI renews it at "
                  "its next call")
            return None
        raise
    if not isinstance(data, dict):
        if data is not None:
            print(f"[quota] claude-code: 200 but body is {type(data).__name__}, not an object")
        return None
    limits = _claude_limits(data)
    if not limits:
        print(f"[quota] claude-code: 200 but no usable limit rows; {_keys(data)}")
        return None
    return _snapshot("claude-code", data.get("plan_type") or data.get("subscription_type"),
                     limits)


# --- persistence ----------------------------------------------------------

# Every `providers` row with `quota=True` has an entry (test_providers pins it).
_FETCHERS = {"codex": fetch_codex_usage, "claude-code": fetch_claude_usage}

# How long a capture waits for another one's write, which takes milliseconds.
_LOCK_WAIT = 5.0


@contextmanager
def _locked(directory: str):
    """Hold the directory's flock: two captures that read, change and replace the file at the
    same time would lose one entry. The kernel releases it with the process."""
    fd = os.open(directory or ".", os.O_RDONLY | os.O_CLOEXEC)
    try:
        deadline = time.monotonic() + _LOCK_WAIT
        while True:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.monotonic() >= deadline:
                    print("[quota] another capture holds the directory of the file")
                    raise TimeoutError from None
                time.sleep(0.02)
        yield
    finally:
        os.close(fd)


def _login_mark(backend: str) -> float:
    """A number that grows when the CLI's stored login is replaced; 0 when there is none. A
    notice keeps the mark of the login it is about, so a later login is told from it.

    claude keeps other things in its file too, so its mark is the token's expiry, not the
    file's date; a token stored without one has no mark."""
    if backend == "claude-code":
        login = _claude_login()
        expires = login.get("expiresAt")
        return expires if login.get("accessToken") and isinstance(expires, (int, float)) else 0
    try:
        _codex_auth()
        return os.stat(os.path.join(_cli_home("codex"), "auth.json")).st_mtime
    except (LoginRequired, OSError):
        return 0


def _update(path: str, backend: str, change) -> None:
    """Put `change(entry)` in the place of one backend's entry (`{}`: none) and keep the other
    backends' entries. What is no entry (a file that is broken or of another shape) is dropped.

    The write is atomic (a temporary file, then `os.replace`), so a reader or a write that is
    cut off never sees or leaves half a file."""
    with _locked(os.path.dirname(path)):
        stored = {name: entry for name, entry in _read_object(path).items()
                  if name in _FETCHERS and isinstance(entry, dict)}
        previous = stored.pop(backend, {})
        entry = change(previous)
        if entry == previous:
            return
        if entry:
            stored[backend] = entry
        tmp = f"{path}.{os.getpid()}.{threading.get_ident()}.tmp"
        try:
            with open(tmp, "w", encoding="utf-8") as fh:
                json.dump(stored, fh)
            os.replace(tmp, path)
        except BaseException:
            with suppress(OSError):
                os.unlink(tmp)
            raise


def _store(path: str, snapshot: dict) -> None:
    """Store a snapshot or a logout notice."""
    def change(previous):
        if snapshot.get("auth_required") and not snapshot["limits"] and previous.get("limits"):
            # A logout says nothing about the quota: the last numbers stay, with their own age.
            return {**snapshot, **{k: previous.get(k) for k in ("plan_type", "limits", "as_of")}}
        return snapshot
    _update(path, snapshot["backend"], change)


def _clear_notice(path: str, backend: str, *, logged_in: bool | None, mark: float) -> None:
    """Take back a logout notice when there is a login again: the backend answered a call, or
    its stored login is newer than the one the notice is about. The numbers stay."""
    def change(previous):
        if not previous.get("auth_required") or not (
                logged_in or mark > (previous.get("login_mark") or 0)):
            return previous
        print(f"[quota] {backend}: logged in again")
        return {k: previous.get(k) for k in ("backend", "plan_type", "limits", "as_of")} \
            if previous.get("limits") else {}
    _update(path, backend, change)


def capture_usage(path: str, backend: str, logged_in: bool | None = None) -> bool:
    """Fetch `backend`'s quota and store it in `path`; returns whether it was stored. Best
    effort: it never raises, and it prints the cause of every failure.

    `logged_in` is what the backend's own calls in this pass said last: True when one was
    answered, False when it failed for the login, None when none said either. It outranks the
    endpoint and the files, which can hold a token the CLI does not use or cannot renew. A
    failed login with a key or token of the CLI's own is only logged (`_other_login`).

    A failed fetch leaves the stored snapshot, whose `as_of` shows its age. A logout is
    stored as `auth_required` with the command that ends it."""
    try:
        fetch = _FETCHERS.get(backend)
        if fetch is None:
            print(f"[quota] no usage fetcher for backend {backend!r}")
            return False
        mark, snapshot, refused = _login_mark(backend), None, None
        try:
            snapshot = fetch()
        except LoginRequired as exc:
            refused = str(exc)
        if logged_in is False and _other_login(backend):
            print(f"[quota] {backend}: its calls failed for the login, which is a key or a token "
                  "set outside the subscription login: replace that one")
            refused = None
        elif logged_in is False:
            refused = refused or "its calls in this pass failed for the login"
        elif logged_in and refused is not None:
            print(f"[quota] {backend}: no usage ({refused}), but its calls were answered, so it "
                  "is logged in")
            refused = None
        if refused is not None:
            print(f"[quota] {backend}: not logged in ({refused})")
            snapshot = {**(snapshot or _snapshot(backend, None, [])), "auth_required": True,
                        "login_command": _login_command(backend), "login_mark": mark}
        if snapshot is None:             # the cause is printed
            _clear_notice(path, backend, logged_in=logged_in, mark=mark)
            return False
        _store(path, {**snapshot,
                      "as_of": datetime.now().astimezone().isoformat(timespec="seconds")})
        return True
    except Exception as exc:  # noqa: BLE001 - a pass must not fail on telemetry
        print(f"[quota] capture failed: {_cause(exc)}")
        return False
