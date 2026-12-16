#!/usr/bin/env python3
"""Check ONE custom/browser recipe against saved responses, before the board is added.

It runs the worker's own extraction on files you saved, with no network. It refuses a recipe
that yields no well-formed posting (title, job_url, external_id), one with no description, and
one whose median description is under the worker's `db.TEASER_MEDIAN_CHARS`: a board that
short is serving a summary, and the requirements would be judged without the full text.

A recipe whose `detail` block reads the description is measured on saved detail responses,
because that is the text the worker stores. Run it once without --detail: it prints the
addresses to save.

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
import sys
from pathlib import Path

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.normpath(os.path.join(HERE, "../../../../apps/worker")))  # <repo>/apps/worker

try:
    import soupsieve
    from bs4 import BeautifulSoup
    from ats_worker import db, recipe_schema
    from ats_worker.fetch import RECIPE_SOURCES, browser, custom
    from ats_worker.fetch._detail import apply_detail
    from ats_worker.fetch._recipe import interpolate
    from ats_worker.util import is_safe_public_url
except ImportError as exc:
    sys.exit(f"check_recipe.py needs the worker's dependencies (pip install -r apps/worker/requirements.txt): {exc}")


def read_list(source: str, recipe: dict, text: str, name: str) -> list[tuple[dict, str]]:
    """Each posting of a saved list response with its detail address ('' when it has none)."""
    detail = recipe.get("detail") or {}
    field = detail.get("url_field")
    if source == "browser":
        return [(p, p.get(field) or "") for p in browser.parse_jobs([text], recipe, name)]
    payload = custom._extract_next_data(text) if recipe.get("mode") == "next-data" else json.loads(text)
    template = detail.get("url")
    return [(p, interpolate(template, raw) if template else p.get(field) or "")
            for p, raw in zip(custom.parse_jobs(payload, recipe, name), custom.raw_items(payload, recipe))]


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


def detail_description(source: str, detail: dict, text: str) -> str:
    """The description the `detail` block reads from one saved detail response."""
    html = reads_html(source, detail)
    doc = BeautifulSoup(text, "html.parser") if html else json.loads(text)
    if not html and not isinstance(doc, dict):
        raise ValueError("a saved detail response is not a JSON object")
    return apply_detail({"description": ""}, doc, detail)["description"]


def stored(listed: list[tuple[dict, str]]) -> list[tuple[dict, str]]:
    """The postings the worker would keep: the executors drop an empty or repeated id, and the
    first one wins. Postings with no title or job_url are left out too."""
    by_id: dict[str, tuple[dict, str]] = {}
    for posting, url in listed:
        by_id.setdefault(posting["external_id"], (posting, url))
    return [(p, url) for p, url in by_id.values()
            if p["external_id"].strip() and p["job_title"].strip() and p["job_url"].strip()]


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
                    help="a saved detail response, in UTF-8; repeat for more postings")
    ap.add_argument("--accept-short", action="store_true",
                    help="the user saw the median and the empty count, and accepts them")
    args = ap.parse_args(argv)

    try:
        recipe = json.loads(args.recipe.read_text(encoding="utf-8"))
        recipe_schema.check(args.source, recipe)
        check_css(args.source, recipe)
        listed = read_list(args.source, recipe, args.capture.read_text(encoding="utf-8"), args.name)
        good = stored(listed)
        print(f"postings: {len(listed)} read, {len(good)} with a title, a job_url and their own external_id")
        if not good:
            sys.exit("error: no well-formed posting: do not add this recipe")
        first = good[0][0]
        print(f"first: title={first['job_title']!r} job_url={first['job_url']!r} external_id={first['external_id']!r}")

        detail = recipe.get("detail") or {}
        if "description" in (detail.get("fields") or {}):
            public = [url for _, url in good if is_safe_public_url(url)]
            if not public:
                sys.exit("error: the detail block gives no posting a public address "
                         f"(the first gets {good[0][1]!r}): fix its url or url_field")
            if len(public) < len(good):
                print(f"no public detail address: {len(good) - len(public)} of {len(good)} posting(s), "
                      "which keep the list's description")
            if not args.detail:
                sys.exit("error: the description comes from the detail block: save these detail responses "
                         f"and pass each file with --detail: {' '.join(map(repr, public[:3]))}")
            lengths = [len(detail_description(args.source, detail, f.read_text(encoding="utf-8")))
                       for f in args.detail]
        else:
            lengths = [len(p["description"]) for p, _ in good]
    except (OSError, ValueError) as exc:  # ValueError covers bad JSON, bad UTF-8 and a bad recipe
        sys.exit(f"error: {one_line(exc)}")

    # An empty description counts as 0 here, so a path that misses most postings fails too.
    median = sorted(lengths)[len(lengths) // 2]
    empty = f"{lengths.count(0)} of {len(lengths)} empty"
    print(f"median description: {median} characters over {len(lengths)} posting(s), {empty}")
    if not any(lengths):
        sys.exit("error: no description at all: the worker drops a posting without one")
    if median < db.TEASER_MEDIAN_CHARS and not args.accept_short:
        sys.exit(f"error: the median is under {db.TEASER_MEDIAN_CHARS} characters ({empty}; the worker drops a "
                 "posting without a description), so this is probably a summary: "
                 "map the other description fields, or add or fix a detail block")
    print("ok: the recipe can be added" + (
        f" (short descriptions accepted: median {median}, {empty}; the worker drops the empty ones)"
        if median < db.TEASER_MEDIAN_CHARS else ""))


if __name__ == "__main__":
    main()
