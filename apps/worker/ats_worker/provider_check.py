"""Test connection (#253): one minimal call per stage, through the adapter a pass uses,
under the settings a pass would resolve. Pure: `call(stage, provider)` is injected (run.py
wires the real adapters and the stored keys) and raises on failure.

A result row is the stage, its backend and model, ok, and one closed category: never a
key, a base URL or provider text (an error message can echo the request).
"""
from __future__ import annotations

from . import settings
from .requirements.errors import provider_failure_category

CATEGORIES = ("provider_auth", "provider_unreachable", "model_not_found",
              "quota_exhausted", "provider_error")
# The tiny request: a one-field JSON reply.
PROMPT = 'Reply with the JSON object {"ok": true} and nothing else.'
SCHEMA = {"type": "object", "properties": {"ok": {"type": "boolean"}},
          "required": ["ok"], "additionalProperties": False}
# Where the CLI is missing or the request timed out, the provider cannot be reached
# from where the worker runs.
_FOLD = {"timeout": "provider_unreachable", "executable_missing": "provider_unreachable"}


def classify(exc: BaseException) -> str:
    """The closed category for a failed check. A 404 anywhere in the cause chain is an
    unknown model (OpenAI-compatible endpoints and Ollama answer one); otherwise the
    requirements stage's own classification (types and status codes only), folded into CATEGORIES."""
    seen, cur = 0, exc
    while cur is not None and seen < 10:
        if getattr(getattr(cur, "response", None), "status_code", None) == 404:
            return "model_not_found"
        cur = cur.__cause__ or cur.__context__
        seen += 1
    category = provider_failure_category(exc)
    category = _FOLD.get(category, category)
    return category if category in CATEGORIES else "provider_error"


def check(row: dict | None, flags: settings.Flags, *, call) -> list[dict]:
    """One row per stage. A stage sharing another's provider reuses its result, so two
    stages on one provider make one call."""
    try:
        st = settings.resolve(row, flags, requirements=True, triage=True)
    except settings.SettingsInvalid as exc:
        return [{"stage": "settings", "backend": None, "model": None, "ok": False,
                 "category": "settings_invalid", "setting": exc.setting}]
    done: dict = {}
    rows = []
    for stage, provider in (("requirements", st.requirements), ("triage", st.triage)):
        if provider not in done:
            try:
                call(stage, provider)
                done[provider] = None
            except Exception as exc:  # noqa: BLE001 - every failure is a category
                done[provider] = classify(exc)
        category = done[provider]
        rows.append({"stage": stage, "backend": provider.backend, "model": provider.model,
                     "ok": category is None, "category": category})
    return rows
