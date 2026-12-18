"""Per-host request pacing with bounded 429 retry (#273), and the bot wall (#400).

Every Workday and phenom request goes through the one `PACER`, which

- spaces requests to the same host by MIN_INTERVAL (other hosts are not held back),
- on 429 (or on what the caller counts as a throttle: `throttle`) waits Retry-After
  (delta-seconds or an HTTP-date) when it states a wait still to come, else
  BACKOFF * 2**attempt (capped at MAX_DELAY), and retries up to RETRIES times
  (delivery uncertainty: RETRY, PRINCIPLES),
- after the last 429 returns that response, so the caller's raise_for_status reports
  http_429 and the row stays alive and inconclusive (KEEP), and answers every request
  to that host with the same answer, without sending it, for COOLDOWN seconds. A
  Retry-After above MAX_DELAY, or one that cannot be read, is not clamped and retried:
  retrying sooner than the server asked is not compliance. The host gives up at
  once and cools for that long (at least COOLDOWN, at most MAX_COOLDOWN). So the time
  one throttled tenant costs a pass is bounded per host,
- raises `BotWall` on a Cloudflare challenge (`util.is_bot_wall`), at once: no wait answers
  it. The host then gets no request for the rest of the pass, in any stage: every later one
  raises `BotWall` with `remembered` set. The next pass asks the host again. Outside a pass
  (the add-a-board check) a wall is remembered for COOLDOWN. A wall is remembered per
  `client`: one that walls plain HTTP need not wall the browser (`browser.page_client`), so
  each has its own. The spacing and a rate limit's cooldown are the host's, whoever asks.

The detail pages of the recipe and iCIMS boards (`_detail.http_doc`) go through it for the
bot wall alone: they are neither spaced nor retried.

Thread-safe: the feed calls fetch_one from a thread pool. A slot is reserved under
the lock and slept for outside it; the cooldown is re-checked after the sleep.
"""
from __future__ import annotations

import math
import threading
import time
from datetime import timezone
from email.utils import parsedate_to_datetime
from urllib.parse import urlparse

from ats_worker.util import BotWall, get_redirect_safe, is_bot_wall

# Workday and phenom publish no rate limit. 0.5s caps one host at 2 req/s, about what a
# serial fetch issues anyway at typical latency; it only spaces bursts.
MIN_INTERVAL = 0.5
BACKOFF = 2.0      # first wait when a 429 carries no Retry-After; doubles per retry
RETRIES = 3        # retries after the first 429; worst case 2+4+8s per request
MAX_DELAY = 30.0   # ceiling on any single wait, Retry-After included
COOLDOWN = 120.0   # a host that exhausted its retries is answered 429 locally this long
MAX_COOLDOWN = 900.0  # ceiling on a cooldown taken from a long Retry-After


def retry_after(resp, now: float) -> float | None:
    """Seconds the server asked to wait before the next request: None when it sent no
    `Retry-After`; the delta-seconds value; or the time from wall-clock `now` (epoch
    seconds) to an HTTP-date. Anything else (garbage, nan, inf) is math.inf, so a value
    that cannot be read counts as longer than any cap, never as zero."""
    raw = (getattr(resp, "headers", None) or {}).get("Retry-After")
    text = "" if raw is None else str(raw).strip()
    if not text:
        return None
    try:
        value = float(text)
    except ValueError:
        try:
            when = parsedate_to_datetime(text)
        except (TypeError, ValueError, IndexError):
            return math.inf
        if when.tzinfo is None:
            when = when.replace(tzinfo=timezone.utc)
        return when.timestamp() - now
    return value if math.isfinite(value) else math.inf


class HostPacer:
    def __init__(self, clock=time.monotonic, sleep=time.sleep, wall=time.time):
        """`clock` paces and times cooldowns; `wall` (epoch seconds) reads an HTTP-date
        Retry-After."""
        self._clock, self._sleep, self._wall = clock, sleep, wall
        self._lock = threading.Lock()
        self._next: dict[str, float] = {}        # host -> earliest next send
        self._cooling: dict[str, tuple[float, object]] = {}  # host -> (until, its last 429)
        self._walls: dict[tuple[str, str], tuple[float, object]] = {}  # (client, host) -> (until, wall)
        self._in_pass = False

    def pass_boundary(self, *, started: bool) -> None:
        """A pass starts, or has made its last board request: forget every wall. While a
        pass runs, a wall found is remembered until the next boundary. A rate limit's
        cooldown is the server's to end, so it stays."""
        with self._lock:
            self._in_pass = started
            self._walls.clear()

    def _cooled(self, host: str, client: str = ""):
        """What the host answers while it cools down (its last 429), or None; raises for a
        host that walled `client`. Called with the lock held."""
        until, wall = self._walls.get((client, host), (0.0, None))
        if wall is not None and until > self._clock():
            raise BotWall(wall, host, remembered=True)
        until, resp = self._cooling.get(host, (0.0, None))
        if resp is None or until <= self._clock():
            return None
        return resp

    def _slot(self, host: str, delay: float = 0.0, spaced: bool = True, client: str = ""):
        """Reserve the host's next send slot and wait for it; None to send, or the
        cached 429 while the host is cooling down."""
        with self._lock:
            cached = self._cooled(host, client)
            if cached is not None:
                return cached
            now = self._clock()
            last = self._next.get(host)
            at = max(now + delay, now if last is None or not spaced else last + MIN_INTERVAL)
            self._next[host] = at
        if at > now:
            self._sleep(at - now)
            with self._lock:   # another thread may have cooled the host meanwhile
                return self._cooled(host, client)
        return None

    def _wait(self, resp, backoff: float) -> float:
        """Seconds to wait after a throttled `resp`. Zero or a time already past states no
        wait: back off as if none was sent."""
        wait = retry_after(resp, self._wall())
        return wait if wait is not None and wait > 0 else min(backoff, MAX_DELAY)

    def back_off(self, resp, backoff: float) -> float | None:
        """Wait after a throttled answer that the caller, not `request`, retries. The seconds
        waited, or None, with no wait, when the server asked for more than MAX_DELAY."""
        if self.over_cap(resp):
            return None
        wait = self._wait(resp, backoff)
        self._sleep(wait)
        return wait

    def over_cap(self, resp) -> bool:
        """Whether the server asked for a longer wait than a request gets, or for one that
        cannot be read."""
        wait = retry_after(resp, self._wall())
        return wait is not None and wait > MAX_DELAY

    def request(self, http, method: str, url: str, *, throttle=(429,), spaced: bool = True,
                client: str = "", **kwargs):
        """`throttle`: the statuses that are waited on, retried, and cool the host when
        they last. Empty: the request is only spaced, and any answer is the caller's.
        `spaced` False: not that either, so only the rule of the bot wall is left.
        `client`: who asks, for the wall's memory alone ("" plain HTTP, "browser")."""
        host = urlparse(url).hostname or ""
        delay, cool = 0.0, COOLDOWN
        for attempt in range(RETRIES + 1):
            cached = self._slot(host, delay, spaced, client)
            if cached is not None:
                return cached
            resp = get_redirect_safe(http, url, method=method, **kwargs)
            if is_bot_wall(resp):
                with self._lock:
                    self._walls[(client, host)] = (
                        math.inf if self._in_pass else self._clock() + COOLDOWN, resp)
                raise BotWall(resp, host)
            if getattr(resp, "status_code", None) not in throttle:
                return resp
            wait = retry_after(resp, self._wall())
            if self.over_cap(resp):
                cool = max(COOLDOWN, min(wait, MAX_COOLDOWN))
                break   # the server asked for longer than a pass should wait
            delay = self._wait(resp, BACKOFF * 2 ** attempt)
        with self._lock:
            self._cooling[host] = (self._clock() + cool, resp)
        return resp


# One for the process, so a host that cools in one stage is left alone in the next.
PACER = HostPacer()
