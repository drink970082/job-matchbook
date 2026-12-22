"""Guard: board-source allowlists, the profile's closed words and the source error categories
must not drift across the worker (config.py / profile_vocabulary.py / fetch / source_check.py),
the web (sources.ts, candidate-profile.ts, source-lifecycle.ts), and SPEC's
hand-maintained source-coverage matrix.
Mirrors test_schema_sync.py: text-parse the .ts/.md, import the Python modules.

Scoped to the genuinely-duplicated + cheaply-comparable items (Ponytail):
VALID_SOURCES, RECIPE_SOURCES, WORK_AUTHORIZATIONS, SECURITY_CLEARANCES,
SOURCE_ERROR_CATEGORIES, TEASER_MEDIAN_CHARS, and the SPEC matrix. The scattered
pipeline_status vocabulary and the full notify/matched verdict-predicate SQL are NOT guarded
here — see docs/PROGRESS.md.
"""
from __future__ import annotations

import ast
import inspect
import json
import re
from pathlib import Path
from types import SimpleNamespace

import pytest
import requests

from ats_worker import config, db, fetch, profile_vocabulary
from ats_worker.source_check import SOURCE_ERROR_CATEGORIES, observation_error_category
from ats_worker.util import BotWall, DetailBreakerTripped

WORKER_PACKAGE = Path(__file__).parents[1] / "ats_worker"
WEB_LIB = Path(__file__).parents[3] / "apps" / "web" / "src" / "lib"
SOURCES_TS = WEB_LIB / "sources.ts"
CANDIDATE_PROFILE_TS = WEB_LIB / "candidate-profile.ts"
SOURCE_LIFECYCLE_TS = WEB_LIB / "source-lifecycle.ts"
BOARD_HEALTH_TS = WEB_LIB / "board-health.ts"
SPEC_MD = Path(__file__).parents[3] / "docs" / "SPEC.md"


def _ts_array(name: str, path: Path = SOURCES_TS) -> list[str]:
    m = re.search(rf"export const {name}\s*=\s*\[(.*?)\]", path.read_text(), re.S)
    assert m, f"{name} not found in {path.name}"
    return re.findall(r"'([^']+)'", m.group(1))


def test_valid_sources_match_web():
    assert list(config.VALID_SOURCES) == _ts_array("VALID_SOURCES")


def test_recipe_sources_match_web():
    assert list(config.RECIPE_SOURCES) == _ts_array("RECIPE_SOURCES")


def test_undated_sources_match_web():
    assert fetch.UNDATED_SOURCES == set(_ts_array("UNDATED_SOURCES"))


def test_the_profile_words_match_web():
    # The degrees are compared through candidate-profile-cases.json, on both sides.
    assert list(profile_vocabulary.VALID_WORK_AUTHORIZATION) == _ts_array(
        "WORK_AUTHORIZATIONS", CANDIDATE_PROFILE_TS)
    assert list(profile_vocabulary.VALID_SECURITY_CLEARANCE) == _ts_array(
        "SECURITY_CLEARANCES", CANDIDATE_PROFILE_TS)


def test_teaser_threshold_matches_web():
    # The worker's health line and the web's `teaser` state flag the same boards.
    m = re.search(r"export const TEASER_MEDIAN_CHARS = (\d+)", BOARD_HEALTH_TS.read_text())
    assert m, "TEASER_MEDIAN_CHARS not found in board-health.ts"
    assert int(m.group(1)) == db.TEASER_MEDIAN_CHARS


def test_source_error_categories_match_web():
    # The web reads a category outside its own list as none.
    m = re.search(r"const ERROR_CATEGORIES = new Set\(\[(.*?)\]\)",
                  SOURCE_LIFECYCLE_TS.read_text(), re.S)
    assert m, "ERROR_CATEGORIES not found in source-lifecycle.ts"
    assert set(re.findall(r"'([^']+)'", m.group(1))) == SOURCE_ERROR_CATEGORIES


def _http(status: int) -> Exception:
    return requests.HTTPError("x", response=SimpleNamespace(status_code=status))


def _wall(status: int) -> Exception:
    return requests.HTTPError("x", response=SimpleNamespace(
        status_code=status, text="<script>window._cf_chl_opt = {}</script>",
        headers={"Server": "cloudflare", "Content-Type": "text/html; charset=UTF-8"}))


def _tripped(status: int) -> Exception:
    exc = DetailBreakerTripped("x")
    exc.response = SimpleNamespace(status_code=status)
    return exc


CATEGORY_CASES = [
    (_http(403), "http_403"), (_http(404), "http_404"), (_http(410), "http_410"),
    (_http(429), "http_429"), (_http(500), "http_5xx"), (_http(599), "http_5xx"),
    (_http(418), "http_error"), (_wall(429), "bot_wall"), (_wall(403), "bot_wall"),
    (BotWall(None, "jobs.example.com"), "bot_wall"),
    (requests.ReadTimeout("x"), "timeout"), (requests.ConnectionError("x"), "connection_error"),
    (ValueError("x"), "malformed_response"), (json.JSONDecodeError("x", "", 0), "malformed_response"),
    (DetailBreakerTripped("x"), "detail_breaker"), (_tripped(429), "http_429"), (RuntimeError("x"), "refresh_error"),
]


@pytest.mark.parametrize("exc, category", CATEGORY_CASES)
def test_an_error_maps_to_a_known_category(exc, category):
    assert observation_error_category(exc) == category
    assert category in SOURCE_ERROR_CATEGORIES


def test_every_branch_of_the_error_mapping_has_a_case():
    returns = [n.value for n in ast.walk(ast.parse(inspect.getsource(observation_error_category)))
               if isinstance(n, ast.Return)]
    assert all(isinstance(v, ast.Constant) for v in returns)
    assert {v.value for v in returns} == {category for _, category in CATEGORY_CASES}


def test_every_inconclusive_check_stores_a_known_category():
    # The one writer of a non-null source_last_check_error_category. Each call passes a
    # literal of the set or what observation_error_category returns (checked above).
    stored = []
    for path in sorted(WORKER_PACKAGE.rglob("*.py")):
        for call in ast.walk(ast.parse(path.read_text())):
            if not isinstance(call, ast.Call) or not ast.unparse(call.func).endswith("record_check_inconclusive"):
                continue
            value = next(k.value for k in call.keywords if k.arg == "category")
            if isinstance(value, ast.Constant):
                stored.append(value.value)
            else:
                assert ast.unparse(value).startswith("observation_error_category("), (
                    f"{path.name}:{call.lineno} stores a category this test cannot read")
    assert stored and set(stored) <= SOURCE_ERROR_CATEGORIES


def test_valid_sources_are_real_adapters():
    assert set(config.VALID_SOURCES) <= set(fetch.ADAPTERS)


def test_watchlist_sources_can_list():
    # A watchlist source is enumerated per BOARD, so its adapter must expose `fetch`;
    # a feed-only source (oracle/jobvite) has only `fetch_one` and must stay out.
    missing = [s for s in config.VALID_SOURCES
               if not callable(getattr(fetch.ADAPTERS.get(s), "fetch", None))]
    assert not missing, f"watchlist sources with no adapter.fetch: {missing}"


MATRIX_HEADER = "| Platform | Host(s) | Adapter | Feed router | Watchlist |"


def _cell(text: str) -> str:
    """Normalize one table cell. A guard that reds CI because someone bolded a word or
    backticked a term is worse than no guard, so the markup a legitimate docs edit adds
    is stripped before comparison: `code`, **bold**, and [label](url) -> label."""
    text = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", text)
    return text.replace("`", "").replace("**", "").strip()


def _spec_matrix() -> list[tuple[str, str]]:
    """(source, watchlist cell) per row of SPEC's source-coverage matrix.

    The source name is the platform label's first word, lowercased and
    stripped to alnum ('Oracle Cloud HCM' -> oracle, 'Custom (recipe)' -> custom) — a
    convention, not a second mapping table. It has known limits: a platform whose source
    name is not its first word ('SAP SuccessFactors' -> sap) breaks it. That is a LOUD
    failure at the moment someone adds such a source, which is the right time to revisit
    the convention. Rows routed through another module's adapter ('via greenhouse') own
    no source name and are skipped.
    """
    text = SPEC_MD.read_text()
    assert MATRIX_HEADER in text, (
        f"source-coverage matrix header not found in {SPEC_MD}; if the columns changed, "
        f"update MATRIX_HEADER and this parser together")
    rows = []
    for line in text[text.index(MATRIX_HEADER):].splitlines()[2:]:
        line = line.strip()
        if not line.startswith("|"):
            break
        # Split on UNESCAPED pipes only: `\|` is the sole legal way to put a literal
        # pipe in a GFM cell, and Host(s) is exactly where one would appear. Splitting
        # naively shifts every later index, so the watchlist column would be read from
        # Feed router — a silently WRONG value rather than a failure.
        cells = [_cell(c) for c in re.split(r"(?<!\\)\|", line)[1:-1]]
        assert len(cells) == 5, f"expected 5 cells, got {len(cells)}: {line}"
        if cells[2].lower().startswith("via "):
            continue
        rows.append((re.sub(r"[^a-z0-9]", "", cells[0].split()[0].lower()), cells[4]))
    return rows


def test_spec_matrix_matches_adapters():
    # Guards the Platform and Watchlist columns ONLY. Adapter, Host(s) and Feed router
    # are read by no assertion: `resolve_url` is a URL-pattern parser rather than a
    # registry, and the adapter cell's prose ('list', 'detail (`fetch_one`)') has no
    # single source of truth to compare against. Say so in SPEC too — claiming more
    # coverage than this has is how a matrix guard rots.
    rows = _spec_matrix()
    assert len(rows) == len(fetch.ADAPTERS), (
        f"parsed {len(rows)} matrix rows for {len(fetch.ADAPTERS)} adapters — a "
        f"truncated parse or a duplicate platform name")
    assert {r[0] for r in rows} == set(fetch.ADAPTERS)
    assert {r[0] for r in rows if r[1].lower().startswith("yes")} == set(config.VALID_SOURCES)
