"""The worker's source lists, two defaults and the `Feed` value type.

There is no config file. The watchlist is DB-owned (`watched_companies`, read by
`db.get_watchlist`), the candidate profile is the `candidate_profile` row
(ats_worker/profile.py), and the runtime settings are the `runtime_settings` row
(ats_worker/settings.py). All three are set in the web.
"""
from __future__ import annotations

from dataclasses import dataclass, field

# The watchlist-capable sources (boards we can enumerate): fetch.ADAPTERS without the
# feed-only per-listing ones (oracle, jobvite). An explicit list, because importing fetch
# here would pull in `requests`.
VALID_SOURCES = ("greenhouse", "lever", "ashby", "workday", "pinpoint",
                 "smartrecruiters", "workable", "icims", "phenom", "custom", "browser")

# Sources whose fetch is driven by a declarative `recipe` (not a slug alone). A
# watchlist row for one of these MUST carry a recipe mapping, and `fetch` passes the
# `recipe` kwarg only to these: a plain adapter would reject it.
RECIPE_SOURCES = ("custom", "browser")

# The pass interval when none is stored.
DEFAULT_SCHEDULE_HOURS = 24

# The Simplify feed's category keep-list when the stored row names none. The keep-list
# drops Product/Hardware; the requirements stage still judges sponsorship/location from
# the posting text (the feed's flags are too sparse).
DEFAULT_FEED_CATEGORIES = ("Software", "AI/ML/Data", "Quant")


@dataclass(frozen=True)
class Feed:
    """A discovery feed. `categories` is the cheap pre-filter keep-list."""
    name: str
    enabled: bool = False
    categories: list[str] = field(default_factory=lambda: list(DEFAULT_FEED_CATEGORIES))
