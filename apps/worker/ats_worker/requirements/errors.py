"""Provider response errors raised by the provider backends, and the closed category
vocabulary a provider failure is recorded under."""
from __future__ import annotations

import re

# Every category a failed call through `extract` can be stored or counted as. Names the cause so
# an expired login or a stopped Ollama reads as such, never as raw text. `provider_error` is a
# provider failure that names no cause.
PROVIDER_ERROR_CATEGORIES = frozenset({
    "provider_error", "timeout", "executable_missing",
    "provider_auth", "provider_unreachable", "quota_exhausted",
})

# The failures that can be the posting's own request or answer, and so count an attempt when a
# later posting in the same pass is judged (#471): no cause named, an answer to other questions, a
# call that ran out of time. An outage, a login or a quota failure never counts.
OWN_FAILURE_CATEGORIES = frozenset({"provider_error", "invalid_response", "timeout"})


# HTTP statuses that point at the request itself. Every other failure status is the provider's
# (an overload, a server error, an unknown model), never an attempt on the posting, or a timeout.
REQUEST_FAULT_STATUSES = frozenset({400, 413, 422})


def status_category(status: int | None) -> str | None:
    """The category an HTTP error status names; None for one about the request itself."""
    if status is None or status in REQUEST_FAULT_STATUSES:
        return None
    if status in (401, 403):
        return "provider_auth"
    if status in (402, 429):
        return "quota_exhausted"
    if status in (408, 504, 524):     # a gateway ran out of time: like the client's own timeout
        return "timeout"
    return "provider_unreachable"


class ModelResponseError(RuntimeError):
    """A model provider returned output that cannot be used safely. `category`, when
    the raiser knows the cause, is one of PROVIDER_ERROR_CATEGORIES. `forbidden`: the cause
    is a 403, which can be about the plan or the model and so is no proof of a logout."""

    def __init__(self, *args, category: str | None = None, forbidden: bool = False):
        super().__init__(*args)
        assert category is None or category in PROVIDER_ERROR_CATEGORIES
        self.category, self.forbidden = category, forbidden


_UNREACHABLE_NAMES = {"ConnectionError", "ConnectTimeout", "NewConnectionError",
                      "MaxRetryError"}
_TIMEOUT_NAMES = {"TimeoutError", "TimeoutExpired", "ReadTimeout", "Timeout"}


def _one(exc: BaseException) -> str | None:
    if isinstance(exc, ModelResponseError) and exc.category:
        return exc.category
    status = getattr(getattr(exc, "response", None), "status_code", None)
    if category := status_category(status):
        return category
    name = type(exc).__name__
    if name in _TIMEOUT_NAMES:
        return "timeout"
    if isinstance(exc, ConnectionError) or name in _UNREACHABLE_NAMES:
        return "provider_unreachable"
    if isinstance(exc, FileNotFoundError):
        return "executable_missing"
    return None


def provider_failure_category(exc: BaseException | None) -> str:
    """The closed category for a provider failure, walking the exception's cause chain
    (a backend wraps the transport error). Reads types and status codes only, never the
    message, which can echo job text or credentials."""
    seen = 0
    while exc is not None and seen < 10:
        category = _one(exc)
        if category:
            return category
        exc = exc.__cause__ or exc.__context__
        seen += 1
    return "provider_error"


# Phrases, not bare words. A status number only counts next to an HTTP/status/error word.
_STATUS = r"(?:http|status|error|code)[\s:/=.\d]*\b{}\b"
_CLI_QUOTA = re.compile("|".join((
    r"usage limit", r"rate[ -]limit(?:ed| exceeded| reached)?\b", r"insufficient_quota",
    r"quota (?:exceeded|exhausted)", _STATUS.format(429))))
_CLI_AUTH = re.compile("|".join((
    r"not logged in", r"please (?:log ?in|sign in)", r"login required", r"run `?\S+ login",
    r"unauthori[sz]ed", r"authentication (?:failed|required|error)",
    r"token (?:has )?expired", r"token (?:was |has been )?revoked", r"please run /login",
    r"log out and sign in again", _STATUS.format(401))))
_CLI_STATUS = re.compile(r"\bstatus:? (\d{3})\b")


def cli_failure_category(message: str) -> str | None:
    """Best-effort cause in a CLI's own error message. Pass nothing that can hold text of a
    prompt or an answer. A status the message names decides alone; the phrases are not
    verified against every CLI version. No match leaves the failure uncategorized
    (`provider_error`)."""
    text = message.lower()
    if status := _CLI_STATUS.search(text):
        # A 403 can be about the plan and is no logout, so it stays uncategorized here.
        return None if status[1] == "403" else status_category(int(status[1]))
    if _CLI_QUOTA.search(text):
        return "quota_exhausted"
    if _CLI_AUTH.search(text):
        return "provider_auth"
    return None


# A line of codex's own logger: "2026-12-17T08:07:02Z ERROR codex_login::auth::manager: ...".
_CODEX_LOG = re.compile(r"\d{4}-\d\d-\d\dT\S+Z\s+[A-Z]+ ")


def codex_error(returncode: int, stderr: str, prompt: str) -> str:
    """The `ERROR: ` line a failed `codex exec` ends its stderr with, else "". Lines of its
    logger can follow that line and are skipped.

    Its stderr is a header, the prompt word for word (seen on long prompts and control
    characters too), then its errors mixed with the model's text: an answer under a line `codex`
    or `thinking`, a reasoning summary under no marker at all (seen on 0.167.2). So only
    that last line is codex's own, and only when it exited by itself: stopped by a signal, the
    model's text can be last. An error with a line break in it is therefore not read. Nothing is read with no word-for-word echo before it, after a
    marker, or when the stderr ends in a second echo. Nor is an endpoint's raw JSON body, which
    codex prints for an HTTP 400 and which can quote the prompt."""
    if returncode <= 0:
        return ""
    stderr, prompt = (t.replace("\r\n", "\n").replace("\r", "\n").strip()
                      for t in (stderr or "", prompt))
    _, _, rest = stderr.partition(prompt or "\0")
    if re.search(r"^(?:codex|thinking)$", rest, flags=re.M):
        return ""
    while True:
        # Before each skip: an echoed prompt can itself end in what looks like a log line.
        if rest.endswith(prompt):
            return ""
        before, _, last = rest.rpartition("\n")
        if not _CODEX_LOG.match(last):
            break
        rest = before.rstrip()
    return last if last.startswith("ERROR: ") and not last.startswith("ERROR: {") else ""
