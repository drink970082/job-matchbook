"""Checking a source: the one-off board check before an add, and the closed category an
error is stored under."""
from __future__ import annotations

import json

from .config import RECIPE_SOURCES
from .util import BotWall, DetailBreakerTripped, is_bot_wall

SOURCE_ERROR_CATEGORIES = frozenset({
    "invalid_request", "malformed_response", "identity_mismatch", "company_mismatch",
    "invalid_active", "incomplete_content", "timeout", "connection_error",
    "http_403", "http_404", "http_410", "http_429", "http_5xx", "http_error", "bot_wall",
    "detail_breaker", "refresh_error", "no_recheck_key",
})


def observation_error_category(exc: Exception) -> str:
    """Map a transport/parse exception to a closed, non-sensitive category."""
    response = getattr(exc, "response", None)
    if isinstance(exc, BotWall) or is_bot_wall(response):
        return "bot_wall"
    status = getattr(response, "status_code", None)
    if status == 403:
        return "http_403"
    if status == 404:
        return "http_404"
    if status == 410:
        return "http_410"
    if status == 429:
        return "http_429"
    if isinstance(status, int) and 500 <= status <= 599:
        return "http_5xx"
    if isinstance(status, int):
        return "http_error"
    if isinstance(exc, DetailBreakerTripped):
        return "detail_breaker"
    name = type(exc).__name__.lower()
    if "timeout" in name:
        return "timeout"
    if "connection" in name:
        return "connection_error"
    if isinstance(exc, (ValueError, json.JSONDecodeError)):
        return "malformed_response"
    return "refresh_error"


def verify_board(has_listings, source: str, slug: str, name: str) -> str | None:
    """Check a board once before it joins the watchlist (#231). None when the board lists
    at least one posting; otherwise the reason to reject it, so a wrong slug or a company
    that moved ATS never becomes a silent zero row."""
    return check_board(has_listings, source, slug, name)[1]


def check_board(has_listings, source: str, slug: str, name: str) -> tuple[str | None, str | None]:
    """(the category of the error that kept the list from being read, `verify_board`'s
    reason). No category: the list was read, or the source is not checked here.

    `has_listings` has `fetch.board_has_listings`' shape: it reads the board's list
    alone, never a per-posting detail call."""
    if source in RECIPE_SOURCES:
        return None, f"{source} boards are not verified here: add them with the onboard-board skill"
    try:
        listed = has_listings(source, slug, name)
    except Exception as exc:  # noqa: BLE001 - any failure leaves the board unverified
        category = observation_error_category(exc)
        if category == "http_404":
            return category, "board not found (HTTP 404): check the slug, or the company moved ATS"
        if category == "bot_wall":
            return category, ("could not verify the board: its site blocks the worker with a "
                              "bot wall (a Cloudflare challenge). That is not a wrong slug")
        return category, f"could not verify the board ({category}); try again later"
    if not listed:
        return None, "board lists no postings: check the slug, or the company moved ATS"
    return None, None
