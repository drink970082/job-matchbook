"""add_posting's key (#570): the web's lib/posting-url.ts derives (source, slug, external_id) from
a job URL; the feed resolver must derive the same key from each one, so a posting an AI client
added and the same posting collected through the feed are one row. The null cases are the web's
`client` source; the feed may read some of them (it fetches what it reads), so they are not held
to None here."""
import json
from pathlib import Path

import pytest

from ats_worker.feed.resolve import resolve_url

CASES = json.loads((Path(__file__).parent / "fixtures" / "posting-url-cases.json").read_text())["cases"]


@pytest.mark.parametrize("url,key", [c for c in CASES if c[1]], ids=lambda c: str(c))
def test_the_feed_derives_the_key_add_posting_stores(url, key):
    assert resolve_url(url) == tuple(key)
