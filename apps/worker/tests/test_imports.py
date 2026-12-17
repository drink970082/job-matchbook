"""Every worker module imports alone, in an interpreter that loaded nothing else.

The suite loads the modules in one order, which hides a circular import that only another
first import meets (`import ats_worker.profile`, when the engine imports the profile)."""
from __future__ import annotations

import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

WORKER = Path(__file__).resolve().parents[1]


def _python(code: str) -> subprocess.CompletedProcess:
    return subprocess.run([sys.executable, "-c", code], cwd=WORKER, text=True,
                          capture_output=True, timeout=120)


def test_each_module_imports_alone():
    modules = sorted(".".join(p.relative_to(WORKER).with_suffix("").parts).removesuffix(".__init__")
                     for p in (WORKER / "ats_worker").rglob("*.py"))
    assert "ats_worker.profile" in modules and "ats_worker.requirements.engine" in modules
    with ThreadPoolExecutor(8) as pool:
        results = list(pool.map(lambda m: _python(f"import {m}"), modules))
    failed = {m: r.stderr[-600:] for m, r in zip(modules, results) if r.returncode}
    assert not failed, failed


def test_the_profile_vocabulary_loads_nothing_else_of_the_package():
    out = _python("import sys, ats_worker.profile_vocabulary\n"
                  "print(sorted(m for m in sys.modules if m.startswith('ats_worker')))")
    assert out.stdout.strip() == "['ats_worker', 'ats_worker.profile_vocabulary']", out.stderr
