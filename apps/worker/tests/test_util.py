"""Direct tests for html_to_text — the most-reused adapter helper.

Previously only exercised transitively through adapter fixtures, which left its
edge cases (nbsp, <br>/block-tag newlines, double-unescape, blank-collapse)
unguarded. The nbsp case also pins a real bug: an unescaped `&nbsp;` becomes
U+00A0, which the whitespace-collapse must fold to a normal space.
"""
from __future__ import annotations

import random
from urllib.parse import urlsplit

import pytest
import requests
import urllib3

from ats_worker.util import (get_redirect_safe, html_to_text, is_safe_public_url,
                             join_present, to_iso_date)
from tests._helpers import FakeResponse, FakeSession


@pytest.mark.parametrize("value,expected", [
    ("2026-04-17T05:58:03-04:00", "2026-04-17"),      # greenhouse first_published
    ("2024-03-04T14:29:08.532+00:00", "2024-03-04"),  # ashby publishedAt
    ("2026-04-17", "2026-04-17"),                     # workday startDate
    ("2026-04-17 05:58:03", "2026-04-17"),
    (" 2026-04-17\n", "2026-04-17"),
    ("2024-02-29", "2024-02-29"),
    (1553186035299, "2019-03-21"),                    # lever createdAt, epoch ms
    (1700000000000.0, "2023-11-14"),
    (1784386514, "2026-07-18"),                       # phenom postedTs, epoch seconds
    ("July 17, 2026", "2026-07-17"),                  # amazon posted_date
    ("Jul 17, 2026", "2026-07-17"),
    ("July 7, 2026", "2026-07-07"),
    ("2000-01-01", "2000-01-01"),                     # the earliest date read, in each form
    ("January 1, 2000", "2000-01-01"),
    (946684800, "2000-01-01"),
    (1000000000000, "2001-09-09"),                    # the first value read as ms
])
def test_to_iso_date_reads_each_board_format(value, expected):
    assert to_iso_date(value) == expected


@pytest.mark.parametrize("value", [
    None, "", "   ", "bad", "about 20 hours", "Posted 30+ Days Ago", "July 2026",
    "2026-02-30", "2025-02-29", "2026-13-01", "0000-01-01", "2026-04-171", "2026/04/17",
    "04/17/2026", "20260417T000000", "1553186035299", "February 30, 2026",
    "\uff12\uff10\uff12\uff16-04-17",                 # full-width digits
    # Before 2000: a "no date" placeholder or a misread number, never a posting's date.
    0, 0.0, -1, -1553186035299, 20260717, 946684799, "0001-01-01T00:00:00", "1970-01-01",
    "1999-12-31T23:59:59Z", "December 31, 1999", "Jan 1, 1970",
    999999999999,                                     # below the ms limit: no such second
    True, False, float("nan"), float("inf"), float("-inf"), 10**30, [], {}, ["2026-04-17"],
], ids=ascii)
def test_to_iso_date_is_none_for_anything_else(value):
    assert to_iso_date(value) is None


def test_none_and_empty_become_empty_string():
    assert html_to_text(None) == ""
    assert html_to_text("") == ""


@pytest.mark.parametrize("raw", ["x<br>y", "x<br/>y", "x<BR>y", "x<br />y"])
def test_br_becomes_newline_case_insensitive(raw):
    assert html_to_text(raw) == "x\ny"


def test_block_close_tags_become_newlines():
    assert html_to_text("<p>a</p><p>b</p>") == "a\nb"
    assert html_to_text("<li>one</li><li>two</li>") == "one\ntwo"


def test_tags_are_stripped():
    out = html_to_text("<div><strong>Hello</strong> world</div>")
    assert "<" not in out and ">" not in out
    assert "Hello world" in out


def test_double_escaped_entities_resolved():
    # Greenhouse double-escapes some content; two unescape passes resolve it.
    assert html_to_text("Python &amp;amp; Go") == "Python & Go"


def test_tag_only_input_is_empty():
    assert html_to_text("<div></div>") == ""


def test_blank_runs_collapse_to_one_blank_line():
    assert html_to_text("a\n\n\n\nb") == "a\n\nb"


def test_nbsp_is_collapsed_to_normal_space():
    # &nbsp; unescapes to U+00A0; it must not survive into the text.
    out = html_to_text("Senior&nbsp;Engineer")
    assert "\xa0" not in out
    assert out == "Senior Engineer"


def test_multiple_nbsp_collapse():
    assert html_to_text("a&nbsp;&nbsp;&nbsp;b") == "a b"


def test_is_safe_public_url_blocks_ssrf_targets():
    assert is_safe_public_url("https://boards.greenhouse.io/x") is True
    assert is_safe_public_url("http://169.254.169.254/latest/meta-data/") is False
    assert is_safe_public_url("http://127.0.0.1/") is False
    assert is_safe_public_url("http://localhost/") is False
    assert is_safe_public_url("http://[::1]/") is False
    assert is_safe_public_url("http://10.0.0.5/") is False
    assert is_safe_public_url("file:///etc/passwd") is False
    assert is_safe_public_url(None) is False


def test_is_safe_public_url_blocks_legacy_ipv4_and_dotless_bypasses():
    # inet_aton accepts these with NO DNS query, so ip_address() alone is
    # bypassable — the OS resolver still connects them straight to the numeric
    # address. All decode to a blocked (loopback/link-local) target.
    assert is_safe_public_url("http://2852039166/latest/meta-data/") is False  # decimal 169.254.169.254
    assert is_safe_public_url("http://2130706433:8931/x") is False  # decimal 127.0.0.1
    assert is_safe_public_url("http://0177.0.0.1/") is False  # octal 127.0.0.1
    assert is_safe_public_url("http://127.1/") is False  # short-form 127.0.0.1
    assert is_safe_public_url("http://localhost./") is False  # trailing-dot FQDN
    assert is_safe_public_url("http://[::1%25eth0]/") is False  # IPv6 zone-id (%-host)
    assert is_safe_public_url("https://boards.greenhouse.io/x") is True  # still allowed


# Each URL with the host the WHATWG URL parser (a browser) reads in it, None when it reads
# none; urllib, urllib3 and requests read another one in some of them, or none.
_AMBIGUOUS = [
    ("http://10.0.0.5\\@example.com/", "10.0.0.5"),
    ("http://10.0.0.5\\.example.com/", "10.0.0.5"),
    ("http://example.com\\@10.0.0.5/", "example.com"),
    ("http:\\\\10.0.0.5\\x", "10.0.0.5"),
    ("http:/\\10.0.0.5/", "10.0.0.5"),
    ("http:/10.0.0.5/", "10.0.0.5"),
    ("http:10.0.0.5/", "10.0.0.5"),
    ("http:///10.0.0.5/", "10.0.0.5"),
    ("http://example.com@10.0.0.5/", "10.0.0.5"),
    ("http://example.com:80@10.0.0.5/", "10.0.0.5"),
    ("http://a@example.com@10.0.0.5/", "10.0.0.5"),
    ("http://@example.com/", "example.com"),
    ("http://10.0.0.5:80\\@example.com/", "10.0.0.5"),
    ("http://10.0.\t0.5/", "10.0.0.5"),
    ("http://10.0.0.5\n/", "10.0.0.5"),
    ("ht\ttp://10.0.0.5/", "10.0.0.5"),
    ("\x01http://10.0.0.5/", "10.0.0.5"),
    ("http://exam ple.com/", None),
    ("http://example.com\x00.example.org/", None),
    ("http://%31%30.0.0.5/", "10.0.0.5"),
    ("http://10.0.0.5%2f.example.com/", None),
    ("http://\uff11\uff10.0.0.5/", "10.0.0.5"),                   # full-width digits
    ("http://10\u30020\u30020\u30025/", "10.0.0.5"),              # ideographic full stops
    ("http://\U0001fbf1\U0001fbf0.0.0.5/", "10.0.0.5"),           # segmented digits
    ("http://\u24dbocalhost/", "localhost"),                     # circled letter
    ("http://loca\u00adlhost/", "localhost"),                    # soft hyphen
    ("http://example.com\uff0f.example.org/", None),             # full-width solidus
    ("http://127.0x.0x.1/", "127.0.0.1"),                        # "0x" is a zero there
    ("http://0x/", "0.0.0.0"),
    ("http://10.0.0.5./", "10.0.0.5"),
    ("http://1.2.3.08/", None),
    ("http://example.com.1/", None),
    ("http://1.2.3.4.5/", None),
    ("http://[::ffff:10.0.0.5]/", "[::ffff:a00:5]"),
    ("http://[8.8.8.8]/", None),
    ("http://[::1]example.com/", None),
    ("http://[v1.x]/", None),
    ("http://[::1/", None),
    ("http://a..b/", "a..b"),
    ("http://.example.com/", ".example.com"),
    ("http://example.com:80:81/", None),
    ("http://example.com:x/", None),
    ("http://LOCALHOST/", "localhost"),
    ("http://a.localhost/", "a.localhost"),
    ("http\u017f://example.com/", None),                          # a long s, which folds to "s"
    ("//10.0.0.5/", None),
    ("http://", None),
]


@pytest.mark.parametrize("url", [u for u, _ in _AMBIGUOUS], ids=ascii)
def test_is_safe_public_url_refuses_a_host_that_is_internal_or_read_in_two_ways(url):
    assert is_safe_public_url(url) is False


@pytest.mark.parametrize("ip", [
    "[64:ff9b::a00:5]", "[64:ff9b::8.8.8.8]", "[64:ff9b:1::a00:5]",      # NAT64
    "[::a00:5]", "[::8.8.8.8]",                                         # IPv4-compatible
    "[::ffff:0:a00:5]", "[::ffff:0:8.8.8.8]",                           # IPv4-translated
    "[::ffff:a00:5]", "[::ffff:8.8.8.8]",                               # IPv4-mapped
    "[2002:a00:5::]", "[2002:808:808::]", "[2001:0:a00:5::]",           # 6to4, Teredo
    "[fec0::1]", "[fe80::1]", "[fc00::1]", "[fd00::1]", "[::]", "[::1]", "[2001:db8::1]",
    "[ff02::1]", "[ff0e::1]", "224.0.0.1", "239.255.255.250", "232.1.1.1", "3758096385",
    "0.0.0.0", "100.64.0.1", "172.16.0.1", "192.168.1.1", "198.18.0.1", "240.0.0.1", "255.255.255.255",
])
def test_is_safe_public_url_refuses_an_ip_that_is_not_public_unicast(ip):
    assert is_safe_public_url(f"http://{ip}/") is False


@pytest.mark.parametrize("ip", [
    "1.1.1.1", "8.8.8.8", "93.184.215.14", "172.32.0.1", "223.255.255.254",
    "[2001:4860:4860::8888]", "[2606:4700:4700::1111]", "[2620:fe::fe]", "[2a00:1450:4009::200e]", "[2400:cb00::1]",
])
def test_is_safe_public_url_allows_a_public_unicast_ip(ip):
    assert is_safe_public_url(f"http://{ip}/") is True


@pytest.mark.parametrize("value", [None, "", 5, {"a": 1}, ["http://example.com"], b"http://example.com"])
def test_is_safe_public_url_refuses_what_is_not_text(value):
    assert is_safe_public_url(value) is False


@pytest.mark.parametrize("url,host", [
    ("https://boards.greenhouse.io/x", "boards.greenhouse.io"),
    ("HTTPS://Boards.Greenhouse.IO/x", "boards.greenhouse.io"),
    (" https://example.com/x\n", "example.com"),                # as scraped
    ("https://example.com", "example.com"),
    ("https://example.com.", "example.com."),
    ("https://example.com:8443/x", "example.com"),
    ("https://example.com:/x", "example.com"),
    ("https://example.com?next=//a@b", "example.com"),
    ("https://example.com#//a@b", "example.com"),
    ("https://example.com/a\\@b", "example.com"),                # after the authority
    ("https://acme_co.wd5.myworkdayjobs.com/x", "acme_co.wd5.myworkdayjobs.com"),
    ("https://-a-.example.com/", "-a-.example.com"),
    ("https://1.example.com/", "1.example.com"),
    ("https://8.8.8.8:8443/x", "8.8.8.8"),
    ("https://134744072/", "134744072"),                        # 8.8.8.8
    ("https://[2606:4700::1111]/x", "[2606:4700::1111]"),
    ("https://[2606:4700::1111]:8443", "[2606:4700::1111]"),
    ("https://xn--mller-kva.example/", "xn--mller-kva.example"),
    ("https://m\u00fcller.example/jobs", "xn--mller-kva.example"),
    ("https://M\u00dcLLER.example/jobs", "xn--mller-kva.example"),
    ("https://\u6c42\u4eba.example/", "xn--gmqu33e.example"),
], ids=ascii)
def test_is_safe_public_url_allows_a_public_host_and_requests_connects_to_it(url, host):
    assert is_safe_public_url(url) is True
    sent = requests.Request("GET", url, params={"q": 1}).prepare().url
    assert urllib3.util.parse_url(sent).host == host
    assert urlsplit(sent).hostname == host.strip("[]")


def test_is_safe_public_url_accepts_only_what_the_parsers_agree_on():
    """Hosts and the characters that split an authority, joined at random. Whatever passes
    the check must be the same public host for urllib and for what `requests` sends."""
    rng = random.Random(0)
    hosts = ["10.0.0.5", "127.1", "localhost", "example.com", "8.8.8.8", "[::1]",
             "[2606:4700::1111]", "m\u00fcller.example", "0x7f.1", "\uff11\uff10.0.0.5"]
    joins = ["", "/", "\\", "@", "#", "?", ":", ":80", ".", "%2f", "\t", "\n", "\r", " ", "\x00",
             "\x0b", "\xa0", "\x85", "\u2028", ";", "&", "[", "]", "\uff0f", "\uff20", "\u3002"]
    internal = {"10.0.0.5", "127.1", "localhost", "::1", "0x7f.1"}
    accepted = 0
    for _ in range(30_000):
        url = rng.choice(["http://", "http://", "http://", "http:/", "http:", "http:\\\\", " http://"])
        for _ in range(rng.randint(1, 3)):
            url += rng.choice(hosts) + rng.choice(joins)
        if not is_safe_public_url(url):
            continue
        accepted += 1
        try:
            sent = requests.Request("GET", url).prepare().url
        except requests.RequestException:
            continue   # never sent
        connects_to = urllib3.util.parse_url(sent).host.strip("[]").rstrip(".")
        assert urlsplit(sent).hostname.rstrip(".") == connects_to, ascii(url)
        assert connects_to not in internal, ascii(url)
    assert accepted > 500


# --- get_redirect_safe: per-hop redirect re-validation --------------------

def test_get_redirect_safe_follows_a_legit_redirect_to_a_public_target():
    redirect = FakeResponse(status_code=302, is_redirect=True,
                            headers={"location": "https://boards.greenhouse.io/final"})
    final = FakeResponse(text="the final body", status_code=200)
    sess = FakeSession(responses=[redirect, final])

    resp = get_redirect_safe(sess, "https://example.com/start", timeout=5)

    assert resp.text == "the final body"
    assert [c[1] for c in sess.calls] == [
        "https://example.com/start", "https://boards.greenhouse.io/final",
    ]


def test_get_redirect_safe_refuses_redirect_to_internal_target_without_requesting_it():
    # The security invariant: a hop's Location is validated BEFORE it is ever
    # requested, so an internal target must never appear in the session's
    # recorded calls, even though it was reachable via a 302 from a public URL.
    redirect = FakeResponse(status_code=302, is_redirect=True,
                            headers={"location": "http://169.254.169.254/latest/meta-data/"})
    sess = FakeSession(responses=[redirect])

    with pytest.raises(ValueError):
        get_redirect_safe(sess, "https://example.com/start", timeout=5)

    assert len(sess.calls) == 1  # only the initial (safe) hop was requested
    assert not any("169.254.169.254" in c[1] for c in sess.calls)


@pytest.mark.parametrize("location", [
    "//10.0.0.5/", "//10.0.0.5\\@example.com/", "http://10.0.0.5\\@example.com/", "http:10.0.0.5/",
    "http:/10.0.0.5/", "http:///10.0.0.5/", "http://example.com@10.0.0.5/", "http://127.1/", "http://[::1]/",
    "\\\\10.0.0.5/", "/\\10.0.0.5/", "///10.0.0.5/", "ftp://example.com/", "file:///etc/passwd",
])
def test_get_redirect_safe_never_leaves_for_a_location_that_hides_its_host(location):
    redirect = FakeResponse(status_code=302, is_redirect=True, headers={"location": location})
    sess = FakeSession(responses=[redirect, FakeResponse()])
    try:
        get_redirect_safe(sess, "https://example.com/start", timeout=5)
    except ValueError:
        pass
    assert {urllib3.util.parse_url(url).host for _, url, _ in sess.calls} == {"example.com"}


@pytest.mark.parametrize("status,method,body", [
    (301, "GET", None), (302, "GET", None), (303, "GET", None), (307, "POST", {"a": 1}), (308, "POST", {"a": 1})])
def test_get_redirect_safe_repeats_a_post_only_for_307_and_308(status, method, body):
    redirect = FakeResponse(status_code=status, is_redirect=True, headers={"location": "/b?p=1"})
    sess = FakeSession(responses=[redirect, FakeResponse()])

    get_redirect_safe(sess, "https://example.com/a", method="post", timeout=5,
                      params={"p": 1}, json={"a": 1}, headers={"H": "h"})

    sent, url, kwargs = sess.calls[1]
    assert (sent, url, kwargs.get("json"), kwargs["headers"]) == (method, "https://example.com/b?p=1", body, {"H": "h"})
    assert "params" not in kwargs


def test_get_redirect_safe_raises_after_too_many_redirects():
    # Every hop targets a public host (so no ValueError from an unsafe target) —
    # this must fail purely on hop count, not on safety.
    responses = [
        FakeResponse(status_code=302, is_redirect=True,
                    headers={"location": f"https://example.com/hop{i}"})
        for i in range(6)  # max_redirects defaults to 5 -> 6 hops is one too many
    ]
    sess = FakeSession(responses=responses)

    with pytest.raises(ValueError):
        get_redirect_safe(sess, "https://example.com/start", timeout=5)

    assert len(sess.calls) == 6


# --- join_present -----------------------------------------------------------
# Shared by three adapters that each spell a location as flat sibling fields
# (workable city/state/country, smartrecruiters city/region/country, jobvite's
# JSON-LD addressLocality/addressRegion/addressCountry). Each had its own copy of
# the comprehension; these pin the behavior all three depended on.

def test_join_present_joins_in_key_order_not_dict_order():
    obj = {"country": "US", "city": "Boulder", "state": "CO"}
    assert join_present(obj, ("city", "state", "country")) == "Boulder, CO, US"


def test_join_present_returns_none_when_nothing_is_set():
    assert join_present({}, ("city", "state")) is None
    assert join_present({"city": None, "state": ""}, ("city", "state")) is None


def test_join_present_drops_blank_values_rather_than_joining_them():
    # The bug this guards: a present-but-empty city yielding ", CO, US".
    obj = {"city": "   ", "state": "CO", "country": "US"}
    assert join_present(obj, ("city", "state", "country")) == "CO, US"


def test_join_present_strips_and_coerces_non_strings():
    # Board JSON is untyped: a region can arrive as a number.
    obj = {"city": "  Austin  ", "state": 78701}
    assert join_present(obj, ("city", "state")) == "Austin, 78701"


def test_join_present_treats_falsy_scalars_as_absent():
    # 0 and False are falsy, so the original comprehension skipped them; keeping
    # that means a numeric-zero region never becomes the string "0".
    assert join_present({"city": 0, "state": False}, ("city", "state")) is None
    # ...but a "0" STRING is real data and survives.
    assert join_present({"city": "0"}, ("city",)) == "0"


def test_join_present_ignores_keys_absent_from_the_object():
    assert join_present({"city": "Boulder"}, ("city", "state", "country")) == "Boulder"
