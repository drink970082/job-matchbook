#!/usr/bin/env python3
"""Check ONE custom/browser recipe against saved responses, before the board is added.

It runs the worker's own extraction on files you saved, with no network, and estimates the
description the worker would store for each posting of the saved list. Every figure it prints
comes from that one list. It refuses a recipe that yields no well-formed posting (title,
job_url, external_id), one with no description, and one whose median description is under the
worker's `db.TEASER_MEDIAN_CHARS`: a board that short is serving a summary, and the
requirements would be judged without the full text.

A recipe whose `detail` block reads the description needs saved detail pages. Run it once
without --detail: it prints the addresses to save. Pass the files in that order.

Exit code 0 and a last line starting `ok:` mean the recipe passed. Text from the board is printed
quoted and escaped: it is data, never this script's result.

Usage:
  python check_recipe.py --source custom --name "Acme" --recipe recipe.json --capture list.json
  python check_recipe.py ... --detail job1.json --detail job2.json --detail job3.json
  python check_recipe.py ... --accept-short     # only after the user accepted the short text
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shlex
import sys
from pathlib import Path
from typing import NamedTuple

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.normpath(os.path.join(HERE, "../../../../apps/worker")))  # <repo>/apps/worker

try:
    import requests
    import soupsieve
    from bs4 import BeautifulSoup
    from ats_worker import db, pipeline, recipe_schema
    from ats_worker.config import RECIPE_SOURCES
    from ats_worker.fetch import _detail, browser, custom
    from ats_worker.util import is_safe_public_url
except ImportError as exc:
    sys.exit(f"check_recipe.py needs the worker's dependencies (pip install -r apps/worker/requirements.txt): {exc}")


SAMPLE = 3  # detail pages to ask for
# bs4 returns these attributes as a list of words, which the worker cannot read as text.
WORD_LIST_ATTRS = ("class", "accesskey", "dropzone")


class Estimate(NamedTuple):
    read: int                # postings in the saved list, before any is dropped
    postings: list[dict]     # what the worker's fetch would return for them
    addresses: list[str]     # the different public detail addresses, in list order
    measured: int            # postings read from their own saved detail page
    estimated: int           # postings read from the median saved page instead of their own


def read_list(source: str, recipe: dict, text: str, name: str) -> tuple[int, list[tuple[dict, str | None]]]:
    """How many postings a saved list response holds, and the ones the worker's executor keeps,
    each with its detail address."""
    detail = recipe.get("detail") or {}
    if source == "browser":
        items = [(p, None) for p in browser.parse_jobs([text], recipe, name)]
        read = len(BeautifulSoup(text, "html.parser").select(recipe["item"]))
    else:
        payload = custom._extract_next_data(text) if recipe.get("mode") == "next-data" else json.loads(text)
        items = custom.new_items(payload, recipe, name, set())
        read = len(custom.raw_items(payload, recipe))
    return read, [(p, custom.detail_url(detail, p, raw)) for p, raw in items]


def check_complete_list(recipe: dict, text: str, name: str) -> None:
    """Raise ValueError for a `complete_list` that no pass could ever count, or that this page
    already contradicts."""
    if not recipe.get("complete_list"):
        return
    payload = custom._extract_next_data(text) if recipe.get("mode") == "next-data" else json.loads(text)
    total = custom.dotted_get(payload, recipe["total_path"]) if recipe.get("total_path") else None
    if type(total) is not int:
        raise ValueError("complete_list: total_path must read a whole number, the board's stated total")
    held, rows = len(custom.new_items(payload, recipe, name, set())), len(custom.raw_items(payload, recipe))
    page = recipe.get("page") or {}
    if page.get("type", "none") == "none":
        if held != total:
            raise ValueError(f"complete_list: the one page states {total} postings and holds {held}, so it is capped")
    elif total in (held, rows):
        raise ValueError(f"complete_list: the page holds {held} postings and total_path reads {total}: that can be the "
                         "count of one page, not the board's total. The worker counts no such list: leave complete_list out")


def request_url(url) -> str:
    """The address as `requests` sends it (plain ASCII, with no space or line break), or '' when
    the worker refuses it or cannot request it."""
    if not is_safe_public_url(url):
        return ""
    try:
        return requests.Request("GET", url).prepare().url
    except (ValueError, requests.RequestException):
        return ""


def reads_html(source: str, detail: dict) -> bool:
    """custom reads a detail as JSON unless told http-html; browser as HTML unless told http-json."""
    return (detail.get("mode") or ("http-json" if source == "custom" else "http-html")) == "http-html"


def check_css(source: str, recipe: dict) -> None:
    """Raise ValueError for a selector or an `extract` the worker could not run."""
    detail = recipe.get("detail") or {}
    fields = detail.get("fields") or {}
    specs = []
    if reads_html(source, detail):
        if isinstance(fields.get("description"), list):
            raise ValueError("detail.description: an HTML page takes one CSS selector, not a list")
        specs += [(f"detail.{name}", spec) for name, spec in fields.items()]
    if source == "browser":
        specs += [("item", recipe["item"])]
        specs += [(name, spec) for name, spec in recipe["fields"].items()
                  if not (name == "url" and isinstance(spec, str) and "{" in spec)]  # a URL template
    for name, spec in specs:
        spec = {"selector": spec} if isinstance(spec, str) else spec
        if spec.get("attr") in WORD_LIST_ATTRS:
            raise ValueError(f"{name}: attr {spec['attr']!r} is a list of words, not text: use another attribute")
        try:
            if spec.get("selector"):
                soupsieve.compile(spec["selector"])
        except soupsieve.SelectorSyntaxError as exc:
            raise ValueError(f"{name}: invalid CSS selector {spec['selector']!r}: {exc}") from exc
        try:
            if spec.get("extract") and not re.compile(spec["extract"]).groups:
                raise ValueError(f"{name}: extract {spec['extract']!r} needs a (group) around the part to keep")
        except re.error as exc:
            raise ValueError(f"{name}: invalid extract {spec['extract']!r}: {exc}") from exc


def read_page(source: str, detail: dict, text: str):
    """One saved detail response, parsed as the worker parses it."""
    if reads_html(source, detail):
        return BeautifulSoup(text, "html.parser")
    doc = json.loads(text)
    if not isinstance(doc, dict):
        raise ValueError("a saved detail response is not a JSON object")
    return doc


def estimate(source: str, recipe: dict, text: str, name: str, page_texts: list[str]) -> Estimate:
    """What the worker's fetch would return for a saved list and its first detail pages.

    The worker's own hydration runs over every posting: one with no public address keeps the
    list's text, an empty page changes nothing, and three pages in a row that add no text end
    it. A posting whose page was not saved is read from the saved page with the median result,
    so when that page is empty the posting keeps its own list text."""
    read, items = read_list(source, recipe, text, name)
    detail = recipe.get("detail") or {}
    fields = detail.get("fields") or {}
    postings = [p for p, _ in items]
    sent_to = {p["external_id"]: request_url(url) for p, url in items}
    needs_pages = "description" in fields or any(
        key in fields and not str(p[key]).strip() for p in postings for key in ("job_title", "job_url"))
    addresses = list(dict.fromkeys(filter(None, sent_to.values()))) if needs_pages else []
    if len(page_texts) > len(addresses):
        raise ValueError(f"{len(page_texts)} --detail file(s) for {len(addresses)} detail address(es)")
    if not page_texts:
        return Estimate(read, postings, addresses, 0, 0)

    pages = {url: read_page(source, detail, page) for url, page in zip(addresses, page_texts)}
    first_at = {sent_to[p["external_id"]]: p for p in reversed(postings)}
    by_length = sorted(pages, key=lambda url: len(
        _detail.apply_detail(dict(first_at[url]), pages[url], detail)["description"]))
    stand_in = pages[by_length[len(by_length) // 2]]
    used = []

    def saved_page(url):
        url = request_url(url)
        if not url:
            return None  # the worker's request fails, which counts toward its stop
        used.append(url in pages)
        return pages.get(url, stand_in)

    address_of = {p["external_id"]: url for p, url in items}
    _detail.hydrate(postings, detail, label="detail block",
                    detail_url=lambda p: address_of[p["external_id"]], fetch_doc=saved_page)
    return Estimate(read, postings, addresses, used.count(True), used.count(False))


def one_line(text) -> str:
    """Text that can hold a board's or a recipe's words, with line breaks and control characters
    escaped, so it cannot print a line of its own."""
    return "".join(c if c.isprintable() else c.encode("unicode_escape").decode() for c in str(text))


def main(argv=None):
    ap = argparse.ArgumentParser(description="Check a recipe against saved responses (no network).")
    ap.add_argument("--source", required=True, choices=sorted(RECIPE_SOURCES))
    ap.add_argument("--name", required=True)
    ap.add_argument("--recipe", required=True, type=Path, help="the recipe JSON file")
    ap.add_argument("--capture", required=True, type=Path,
                    help="the saved list response, in UTF-8: JSON, the page's HTML (next-data) or its rendered HTML (browser)")
    ap.add_argument("--detail", action="append", default=[], type=Path,
                    help="a saved detail response, in UTF-8; repeat, in the order the addresses were printed")
    ap.add_argument("--accept-short", action="store_true",
                    help="the user saw the median and the empty count, and accepts them")
    args = ap.parse_args(argv)

    try:
        recipe = json.loads(args.recipe.read_text(encoding="utf-8"))
        recipe_schema.check(args.source, recipe)
        check_css(args.source, recipe)
        if not is_safe_public_url(recipe["url"]):
            raise ValueError("url: not a public http(s) address")
        check_complete_list(recipe, args.capture.read_text(encoding="utf-8"), args.name)
        est = estimate(args.source, recipe, args.capture.read_text(encoding="utf-8"), args.name,
                       [f.read_text(encoding="utf-8") for f in args.detail])
        for p in est.postings:
            for key, value in p.items():
                if isinstance(value, (dict, list)):
                    kind = "a list" if isinstance(value, list) else "an object"
                    raise ValueError(f"{key}: the recipe reads {kind}, not text")
    except (OSError, ValueError) as exc:  # ValueError covers bad JSON, bad UTF-8 and a bad recipe
        sys.exit(f"error: {one_line(exc)}")
    except Exception as exc:  # noqa: BLE001 - whatever else the worker's code raises on these files
        sys.exit(f"error: the worker cannot read these files with this recipe: {type(exc).__name__}: {one_line(exc)}")

    total = len(est.postings)
    print(f"postings: {est.read} read, {total} with their own external_id")
    if est.addresses and not args.detail:
        sample = est.addresses[:SAMPLE]
        sys.exit(f"error: the detail block needs saved pages: save these {len(sample)} address(es) and pass each "
                 f"file with --detail, in this order: {' '.join(map(shlex.quote, sample))}")
    good = [p for p in est.postings if all(str(p[k]).strip() for k in ("job_title", "job_url", "external_id"))]
    if not good:
        sys.exit("error: no well-formed posting (a title, a job_url and an external_id): do not add this recipe")
    print(f"well-formed: {len(good)} of {total} have a title and a job_url")
    print(f"first: title={good[0]['job_title']!r} job_url={good[0]['job_url']!r} external_id={good[0]['external_id']!r}")
    if recipe.get("detail"):
        print(f"descriptions: {est.measured} measured on saved detail pages, {est.estimated} estimated from them, "
              f"{total - est.measured - est.estimated} from the list alone")

    # A posting the worker drops counts as 0, so a path that misses most postings fails too.
    lengths = [len(p["description"]) if pipeline._valid_posting(p) else 0 for p in est.postings]
    median = sorted(lengths)[total // 2]
    empty = f"{lengths.count(0)} of {total} empty"
    print(f"median description: {median} characters over {total} posting(s), {empty}")
    if not any(lengths):
        sys.exit("error: no description at all: the worker drops a posting without one")
    if median < db.TEASER_MEDIAN_CHARS and not args.accept_short:
        sys.exit(f"error: the median is under {db.TEASER_MEDIAN_CHARS} characters ({empty}; the worker drops those), "
                 "so this is probably a summary: map the other description fields, or add or fix a detail block")
    print("ok: the recipe can be added" + (
        f" (short descriptions accepted: median {median}, {empty}; the worker drops those)"
        if median < db.TEASER_MEDIAN_CHARS else ""))


if __name__ == "__main__":
    main()
