"""add_posting's key (#570): the web's lib/posting-url.ts derives (source, slug, external_id) from
a job URL; the feed resolver must derive the same key from each form it reads, so a posting an AI
client added and the same posting collected through the feed are one row. A case marked false is a
form the feed does not read (gh_jid, the embed form, an id in another case): the key's id is
the adapter's (embedded_gh.py stores the gh_jid; workable the upper-case shortcode; lever and ashby
their lower-case uuids), and the feed's board resolver names the same board. The null cases are
the web's `client` source; the feed may read some of them, so they are not held to None."""
import json
from pathlib import Path

import pytest

from ats_worker.feed.resolve import resolve_board, resolve_url

CASES = json.loads((Path(__file__).parent / "fixtures" / "posting-url-cases.json").read_text())["cases"]


@pytest.mark.parametrize("case", [c for c in CASES if c[1] and len(c) == 2], ids=lambda c: c[0])
def test_the_feed_derives_the_key_add_posting_stores(case):
    url, key = case
    assert resolve_url(url) == tuple(key)


@pytest.mark.parametrize("case", [c for c in CASES if c[1] and len(c) == 3], ids=lambda c: c[0])
def test_a_form_the_feed_does_not_read_names_the_same_board(case):
    url, key, _ = case
    assert resolve_board(url) == tuple(key[:2])
