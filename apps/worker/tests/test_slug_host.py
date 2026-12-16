"""A slug must never choose the host a board request goes to (SPEC section 11).

Every adapter is driven through the real dispatchers with a transport that records the
first request and stops there. The recorded host is read with urllib3, the parser
`requests` connects with, not with the guard's own parser."""
from __future__ import annotations

import json
from pathlib import Path

import pytest
import urllib3

from ats_worker import util
from ats_worker.config import RECIPE_SOURCES
from ats_worker.feed.resolve import resolve_url
from ats_worker.fetch import (ADAPTERS, DETAIL_SOURCES, board_has_listings, fetch_company,
                              fetch_one_company)

CASES = json.loads((Path(__file__).parent / "fixtures" / "board-url-cases.json")
                   .read_text(encoding="utf-8"))["cases"]


class _Requested(Exception):
    pass


class _Recorder:
    def __init__(self):
        self.hosts = []

    def _record(self, url, **_kw):
        self.hosts.append(urllib3.util.parse_url(url).host)
        raise _Requested

    get = post = _record


def _list(source, slug, session):
    return fetch_company(source, slug, "X", session=session)


def _one(source, slug, session):
    return fetch_one_company(source, slug, "/job/x/R1", "X", session=session)


def _verify(source, slug, session):
    return board_has_listings(source, slug, "X", session=session)


SOURCES = sorted(set(ADAPTERS) - set(RECIPE_SOURCES))
ENTRIES = [pytest.param(source, call, id=f"{source}-{call.__name__.strip('_')}")
           for source in SOURCES for call in (_list, _one, _verify)
           if (source in DETAIL_SOURCES if call is _one else hasattr(ADAPTERS[source], "fetch"))]

# Where the slug goes in each source's slug format; the rest of the format is valid.
SLUG_FORMS = {"workday": ("{}/wd5/Site", "acme/{}/Site"), "phenom": ("{}/acme.com",),
              "oracle": ("{}/CX_1",)}
IN_HOST = {"icims", "pinpoint", "workday", "phenom", "oracle"}

# Values that make, or try to make, the request leave the host the adapter means.
HOSTILE = [
    "10.0.0.5/x", "10.0.0.5/", "169.254.169.254/latest", "localhost/x", "evil.com/x",
    "metadata.google.internal/x",              # resolves to an internal address
    "10.0.0.5#", "10.0.0.5?", "10.0.0.5:80", "10.0.0.5:80/", "10.0.0.5:80#",
    "x@10.0.0.5", "x@10.0.0.5/", "x:y@10.0.0.5#",
    "10.0.0.5\\", "10.0.0.5\\@x", "\\\\10.0.0.5\\",
    "10.0.0.5%2f", "10.0.0.5%23", "10.0.0.5%00", "%31%30.0.0.5/",
    "10.0.0.5 ", " 10.0.0.5/", "10.0.0.5\t/", "10.0.0.5\n/", "10.0.0.5\r\n", "10.0.0.5\x00/",
    "2130706433/", "0x7f000001/", "0x7f.1/", "0177.0.0.1/", "127.1/", "0/",
    "[::1]/", "[::1]", "[::ffff:127.0.0.1]/", "[fe80::1%25eth0]/", "::1/",
    "localhost./", "10.0.0.5./", "acme.", ".acme", "a..b", "..", ".",
    "１０.0.0.5/", "10。0。0。5/", "acmé",   # full-width digits, dots
]


def _slugs(source, value):
    return [form.format(value) for form in SLUG_FORMS.get(source, ("{}",))]


@pytest.mark.parametrize("value", HOSTILE, ids=ascii)
@pytest.mark.parametrize("source,call", ENTRIES)
def test_no_slug_moves_the_request_off_its_host(source, call, value):
    for slug in _slugs(source, value):
        session = _Recorder()
        if source not in IN_HOST:
            # The host is fixed text and the slug sits in the path.
            with pytest.raises(_Requested):
                call(source, slug, session)
            assert session.hosts == [_fixed_host(source)]
            continue
        if source in ("phenom", "oracle") and value.partition("/")[0] in (
                "evil.com", "metadata.google.internal"):
            continue   # the slug IS the host there: any public name is a board
        with pytest.raises(ValueError):
            call(source, slug, session)
        assert session.hosts == []


def _fixed_host(source):
    return {"greenhouse": "boards-api.greenhouse.io", "lever": "api.lever.co",
            "ashby": "api.ashbyhq.com", "smartrecruiters": "api.smartrecruiters.com",
            "workable": "apply.workable.com", "jobvite": "jobs.jobvite.com"}[source]


@pytest.mark.parametrize("ip", ["10.0.0.5", "127.0.0.1", "169.254.169.254", "2130706433",
                                "0x7f000001", "0177.0.0.1", "127.1", "localhost"])
@pytest.mark.parametrize("source,call", [e for e in ENTRIES if e.values[0] in ("phenom", "oracle")])
def test_a_slug_that_is_the_host_cannot_be_internal(source, call, ip):
    session = _Recorder()
    with pytest.raises(ValueError):
        call(source, _slugs(source, ip)[0], session)
    assert session.hosts == []


@pytest.mark.parametrize("source,slug,host", [
    *((c["source"], c["slug"], None) for c in CASES if c["source"]),
    ("icims", "careers-sig", "careers-sig.icims.com"),
    ("icims", "a.b", "a.b.icims.com"),                # a stored nested name stays on the suffix
    ("pinpoint", "acme", "acme.pinpointhq.com"),
    ("workday", "arrowstreetcapital/wd5/Campus_Careers",
     "arrowstreetcapital.wd5.myworkdayjobs.com"),
    ("workday", "acme_co/wd5/Ext", "acme_co.wd5.myworkdayjobs.com"),
    ("phenom", "apply.careers.microsoft.com/microsoft.com", "apply.careers.microsoft.com"),
    ("oracle", "jpmc.fa.oraclecloud.com/CX_1001", "jpmc.fa.oraclecloud.com"),
    ("oracle", "hdhe.fa.em3.oraclecloud.com/CX_1", "hdhe.fa.em3.oraclecloud.com"),
])
def test_a_valid_slug_still_reaches_its_board(source, slug, host):
    for s, call in (e.values for e in ENTRIES):
        if s != source:
            continue
        session = _Recorder()
        with pytest.raises(_Requested):
            call(source, slug, session)
        assert host is None or session.hosts == [host]


@pytest.mark.parametrize("url", [
    "https://10.0.0.5\\.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/1",
    "https://127.1\\.myworkdayjobs.com/Site/job/Boston/Engineer_R1",
])
def test_a_feed_url_with_a_backslash_host_is_not_requested(url):
    # urlparse reads a host ending in the platform's suffix; requests connects to the IP.
    source, slug, external_id = resolve_url(url)
    session = _Recorder()
    with pytest.raises(ValueError):
        fetch_one_company(source, slug, external_id, "X", session=session)
    assert session.hosts == []


def test_slug_url_fills_the_template():
    assert (util.slug_url("https://{slug}.example.com/{id}", slug="acme", id="1 2")
            == "https://acme.example.com/1 2")
