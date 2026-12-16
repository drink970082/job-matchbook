"""The requirements-stage provider registry: invariants the rest of the worker relies on."""
import subprocess
import sys
from pathlib import Path

from ats_worker import usage
from ats_worker.providers import PROVIDERS


def test_registry_imports_stdlib_only():
    # doctor lists the rows on a checkout with missing deps, so importing the registry
    # must not pull in any adapter dependency.
    code = ("import sys, ats_worker.providers; "
            "bad = {'requests', 'pycountry', 'bs4', 'yaml'} & set(sys.modules); "
            "assert not bad, bad")
    subprocess.run([sys.executable, "-c", code], check=True, cwd=Path(__file__).parents[1])


def test_quota_rows_have_a_usage_fetcher():
    assert {n for n, p in PROVIDERS.items() if p.quota} == set(usage._FETCHERS)


def test_only_the_api_backend_is_metered():
    assert [n for n, p in PROVIDERS.items() if p.paid] == ["api"]
