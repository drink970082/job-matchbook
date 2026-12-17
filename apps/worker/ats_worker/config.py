"""The worker's fixed vocabularies and the two small value types other modules share.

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

# The `work_authorization` vocabulary of the candidate profile. It is a CLOSED set
# because the requirements stage checks sponsorship for NEEDS_SPONSORSHIP alone: an
# off-vocabulary string like "F-1 OPT" would silently disable the whole authorization
# check. Blank stays legal — that means "don't check this".
NEEDS_SPONSORSHIP = "needs visa sponsorship"
VALID_WORK_AUTHORIZATION = ("citizen", "permanent resident",
                            "authorized-no-sponsorship", NEEDS_SPONSORSHIP)


@dataclass(frozen=True)
class Candidate:
    """The candidate's hard-requirement facts as the requirements stage reads them (built from the
    candidate profile each pass). It decides disqualification in CODE: work
    authorization and location gate deterministically off the JD text / posting
    location, internships off the title, and degree / clearance compare the candidate's
    constraint against a fact the 4B model only *extracts* from the JD (the model never
    makes the pass/fail call). Everything empty = no requirements call, no disqualification.
    Skills and fit are not here."""
    highest_degree: str = ""
    work_authorization: str = ""
    security_clearance: str = ""
    locations: list[str] = field(default_factory=list)
    # Deterministic hard-constraint (decided in code from the job title, not the LLM):
    # when true, intern/co-op roles are disqualified — the 4B model is unreliable on
    # this, but the title is a clean signal. See requirements.engine._is_internship.
    exclude_internships: bool = False
    # Same shape, for contract / part-time / temporary titles (engine._is_non_fulltime).
    exclude_contract: bool = False

    def is_empty(self) -> bool:
        """True when nothing is configured, so the requirements stage has nothing to check."""
        return not any((
            self.highest_degree.strip(),
            self.work_authorization.strip(),
            self.security_clearance.strip(),
            self.locations,
            self.exclude_internships,
            self.exclude_contract,
        ))


@dataclass(frozen=True)
class Feed:
    """A discovery feed. `categories` is the cheap pre-filter keep-list."""
    name: str
    enabled: bool = False
    categories: list[str] = field(default_factory=lambda: list(DEFAULT_FEED_CATEGORIES))
