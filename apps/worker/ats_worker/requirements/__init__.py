"""The requirements stage."""
from __future__ import annotations

from .errors import ModelResponseError

from .backends import (
    DEFAULT_CODEX_MODEL, make_api_extract, make_claude_code_extract,
    make_codex_extract, make_ollama_extract,
)
from .engine import (
    candidate_hash, deterministic_gate, deterministic_requirements, evaluate_requirements, requirements_need_provider,
    citizenship_snippets, sponsorship_snippets, verdict_block,
)
from .location import location_verdict
from .prompts import REQUIREMENTS_HEADER, REQUIREMENTS_SCHEMA

__all__ = [
    "ModelResponseError", "DEFAULT_CODEX_MODEL", "candidate_hash", "deterministic_gate", "deterministic_requirements",
    "location_verdict", "make_api_extract", "make_claude_code_extract",
    "make_codex_extract", "make_ollama_extract",
    "evaluate_requirements", "requirements_need_provider", "citizenship_snippets", "sponsorship_snippets",
    "verdict_block", "REQUIREMENTS_HEADER", "REQUIREMENTS_SCHEMA",
]
