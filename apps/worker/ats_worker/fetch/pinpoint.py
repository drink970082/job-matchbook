"""Pinpoint public job board API adapter.

Endpoint: https://{slug}.pinpointhq.com/postings.json
Returns {"data": [...]}. Each posting splits its JD across several HTML sections
(`description`, `key_responsibilities`, `skills_knowledge_expertise`) which we
merge into one readable block, plus a `location` object and a hosted `url`.
"""
from __future__ import annotations

import requests

from ats_worker.fetch._capabilities import Capabilities
from ats_worker.util import get_redirect_safe, html_to_text, slug_url

SOURCE = "pinpoint"
# One call returns the whole board or raises, so an id missing from it is absent, except
# a listed posting without a `url`, which parse_jobs skips.
# The ids are short numbers, and no source says that two companies never share one.
# `postings.json` gives no posted date, only `deadline_at`, the closing date. The posting's own
# page has one (JSON-LD `datePosted`), at one request per posting on every pass.
CAPABILITIES = Capabilities(absence_closes=True, id_scope="company", posted_dates=False)
API = "https://{slug}.pinpointhq.com/postings.json"

# JD sections to merge, in reading order (benefits/perks are boilerplate, skipped).
_DESC_PARTS = ("description", "key_responsibilities", "skills_knowledge_expertise")


def parse_jobs(payload: dict, company_name: str) -> list[dict]:
    jobs = payload.get("data", []) if isinstance(payload, dict) else []
    out: list[dict] = []
    for j in jobs:
        url = j.get("url") or ""
        if not url:
            continue  # m2: a linkless posting is an unclickable record; drop it
        loc = j.get("location") or {}
        location = loc.get("name") if isinstance(loc, dict) else loc
        body = "\n\n".join(j[k] for k in _DESC_PARTS if j.get(k))
        out.append(
            {
                "source": SOURCE,
                "external_id": str(j["id"]),
                "company_name": company_name,
                "job_title": (j.get("title") or "").strip(),
                "location": location or None,
                "job_url": url,
                "description": html_to_text(body),
                "posted_at": None,
            }
        )
    return out


def fetch(slug: str, company_name: str, session: requests.Session | None = None,
          timeout: int = 20) -> list[dict]:
    http = session or requests
    resp = get_redirect_safe(http, slug_url(API, slug=slug), timeout=timeout)
    resp.raise_for_status()
    return parse_jobs(resp.json(), company_name)
