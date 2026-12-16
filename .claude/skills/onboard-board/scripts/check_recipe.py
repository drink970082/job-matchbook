#!/usr/bin/env python3
"""Check ONE custom/browser recipe against saved responses, before the board is added.

It runs the worker's own extraction on files you saved, with no network. It refuses a recipe
that yields no well-formed posting (title, job_url, external_id), one with no description, and
one whose median description is under the worker's `db.TEASER_MEDIAN_CHARS`: a board that
short is serving a summary, and the requirements would be judged without the full text.

A recipe whose `detail` block reads the description is measured on saved detail responses,
because that is the text the worker stores. Run it once without --detail: it prints the
address to save.

Usage:
  python check_recipe.py --source custom --name "Acme" --recipe recipe.json --capture list.json
  python check_recipe.py ... --detail job1.json --detail job2.json
  python check_recipe.py ... --accept-short     # only after the user accepted the short text
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.normpath(os.path.join(HERE, "../../../../apps/worker")))  # <repo>/apps/worker

try:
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


def detail_description(source: str, detail: dict, text: str) -> str:
    """The description the `detail` block reads from one saved detail response."""
    # custom reads JSON unless told http-html; browser reads HTML unless told http-json.
    mode = detail.get("mode") or ("http-json" if source == "custom" else "http-html")
    doc = BeautifulSoup(text, "html.parser") if mode == "http-html" else json.loads(text)
    if mode == "http-json" and not isinstance(doc, dict):
        raise ValueError("a saved detail response is not a JSON object")
    return apply_detail({"description": ""}, doc, detail)["description"]


def main(argv=None):
    ap = argparse.ArgumentParser(description="Check a recipe against saved responses (no network).")
    ap.add_argument("--source", required=True, choices=sorted(RECIPE_SOURCES))
    ap.add_argument("--name", required=True)
    ap.add_argument("--recipe", required=True, type=Path, help="the recipe JSON file")
    ap.add_argument("--capture", required=True, type=Path,
                    help="the saved list response: JSON, or the page's HTML (next-data, browser)")
    ap.add_argument("--detail", action="append", default=[], type=Path,
                    help="a saved detail response; repeat for more postings")
    ap.add_argument("--accept-short", action="store_true",
                    help="the user saw the median and accepts short descriptions")
    args = ap.parse_args(argv)

    try:
        recipe = json.loads(args.recipe.read_text(encoding="utf-8"))
        recipe_schema.check(args.source, recipe)
        listed = read_list(args.source, recipe, args.capture.read_text(encoding="utf-8"), args.name)
        good = [(p, url) for p, url in listed if p["job_title"] and p["job_url"] and p["external_id"]]
        print(f"postings: {len(listed)} read, {len(good)} with a title, a job_url and an external_id")
        if not good:
            sys.exit("error: no well-formed posting: do not add this recipe")
        first, detail_url = good[0]
        print(f"first: {first['job_title']} | {first['job_url']} | {first['external_id']}")

        detail = recipe.get("detail") or {}
        if "description" in (detail.get("fields") or {}):
            if not is_safe_public_url(detail_url):
                sys.exit(f"error: the detail block gives no public address for the first posting ({detail_url!r}): "
                         "fix its url or url_field")
            if not args.detail:
                sys.exit(f"error: the description comes from the detail block: save {detail_url} "
                         "(and one or two more postings) and pass each file with --detail")
            lengths = [len(detail_description(args.source, detail, f.read_text(encoding="utf-8")))
                       for f in args.detail]
        else:
            lengths = [len(p["description"]) for p, _ in good]
    except (OSError, ValueError) as exc:  # ValueError covers bad JSON, bad UTF-8 and a bad recipe
        sys.exit(f"error: {exc}")

    # An empty description counts as 0 here, so a path that misses most postings fails too.
    median = sorted(lengths)[len(lengths) // 2]
    print(f"median description: {median} characters over {len(lengths)} posting(s)")
    if not any(lengths):
        sys.exit("error: no description at all: the worker drops a posting without one")
    if median < db.TEASER_MEDIAN_CHARS and not args.accept_short:
        sys.exit(f"error: the median is under {db.TEASER_MEDIAN_CHARS} characters, so this is probably a summary: "
                 "map the other description fields, or add or fix a detail block")
    print("ok: the recipe can be added" + (" (short descriptions accepted)"
                                           if median < db.TEASER_MEDIAN_CHARS else ""))


if __name__ == "__main__":
    main()
