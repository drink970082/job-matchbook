"""Native OpenRouter System One JEV question and response contracts.

Validates a triage question pack and the provider's reply to it. A pack question is a
`choice` and an answer is one of its criteria: no pack can ask for a number, so no answer
is a score or an order (direction N1, N2).
"""

from __future__ import annotations

from dataclasses import dataclass
import math
import re
from typing import Any


class JevContractError(ValueError):
    """A native JEV question pack or response violates its frozen contract."""


_ID_RE = re.compile(r"[a-z][a-z0-9_-]{0,63}\Z")
_SET_KEYS = {"version", "questions"}
_QUESTION_KEYS = {"id", "type", "instructions", "criteria"}


@dataclass(frozen=True)
class NativeJevQuestion:
    id: str
    choice_criteria: tuple[tuple[str, str], ...]


@dataclass(frozen=True)
class NativeJevQuestionSet:
    questions: tuple[NativeJevQuestion, ...]


@dataclass(frozen=True)
class ValidatedNativeJevAnswer:
    question_id: str
    choice: str


@dataclass(frozen=True)
class ValidatedNativeJevResponse:
    answers: tuple[ValidatedNativeJevAnswer, ...]


def _text(value: Any, path: str) -> str:
    if not isinstance(value, str) or not value or value.strip() != value:
        raise JevContractError(f"{path} must be non-empty trimmed text")
    if any(ord(char) < 32 or 0xD800 <= ord(char) <= 0xDFFF for char in value):
        raise JevContractError(f"{path} contains unsupported characters")
    return value


def _number(value: Any, path: str, *, minimum: float | None = None, maximum: float | None = None) -> int | float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise JevContractError(f"{path} must be a finite number")
    if type(value) is int and value.bit_length() > 256:
        raise JevContractError(f"{path} exceeds the numeric size limit")
    if type(value) is float and not math.isfinite(value):
        raise JevContractError(f"{path} must be a finite number")
    if minimum is not None and value < minimum or maximum is not None and value > maximum:
        raise JevContractError(f"{path} is outside its allowed range")
    return value


def jev_question_set_from_value(value: Any) -> NativeJevQuestionSet:
    if not isinstance(value, dict) or set(value) != _SET_KEYS:
        raise JevContractError("native JEV question set has an invalid object shape")
    _text(value["version"], "question_set.version")
    raw_questions = value["questions"]
    if not isinstance(raw_questions, list) or not raw_questions:
        raise JevContractError("question_set.questions must be a non-empty array")
    questions: list[NativeJevQuestion] = []
    seen: set[str] = set()
    for index, raw in enumerate(raw_questions):
        path = f"question_set.questions[{index}]"
        if not isinstance(raw, dict):
            raise JevContractError(f"{path} must be an object")
        if raw.get("type") != "choice":
            raise JevContractError(f"{path}.type must be 'choice'")
        if set(raw) != _QUESTION_KEYS:
            raise JevContractError(f"{path} has an invalid object shape")
        question_id = _text(raw["id"], f"{path}.id")
        if _ID_RE.fullmatch(question_id) is None or question_id in seen:
            raise JevContractError(f"{path}.id is invalid or duplicated")
        seen.add(question_id)
        _text(raw["instructions"], f"{path}.instructions")
        criteria = raw["criteria"]
        if not isinstance(criteria, dict) or not criteria:
            raise JevContractError(f"{path}.criteria must be a non-empty object")
        checked: list[tuple[str, str]] = []
        for key, description in criteria.items():
            criterion_id = _text(key, f"{path}.criteria key")
            if len(criterion_id) > 128:
                raise JevContractError(f"{path}.criteria key is too long")
            checked.append((criterion_id, _text(description, f"{path}.criteria.{criterion_id}")))
        questions.append(NativeJevQuestion(question_id, tuple(checked)))
    return NativeJevQuestionSet(tuple(questions))


def _object(value: Any, path: str) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise JevContractError(f"{path} must be an object")
    return value


def _check_probabilities(value: Any, keys: set[str], path: str) -> None:
    distribution = _object(value, path)
    if set(distribution) != keys:
        raise JevContractError(f"{path} does not match the complete criteria set")
    checked = [_number(distribution[key], f"{path}.{key}", minimum=0.0, maximum=1.0) for key in sorted(keys)]
    if not math.isclose(sum(checked), 1.0, rel_tol=0.0, abs_tol=0.02):
        raise JevContractError(f"{path} does not sum to one")


def validate_jev_response(
    value: Any,
    question_set: NativeJevQuestionSet,
    *,
    expected_model: str | None = None,
) -> ValidatedNativeJevResponse:
    """Validate exact native answer cardinality and all distributions/rubrics."""
    payload = _object(value, "response")
    if set(payload) - {"id", "model", "provider", "answers", "usage"}:
        raise JevContractError("response contains unsupported fields")
    served_model = _text(payload.get("model"), "response.model")
    if expected_model is not None and served_model != expected_model:
        raise JevContractError("response.model differs from the frozen resolved model")
    for optional in ("id", "provider"):
        if optional in payload:
            _text(payload[optional], f"response.{optional}")
    raw_answers = _object(payload.get("answers"), "response.answers")
    expected_ids = {question.id for question in question_set.questions}
    if set(raw_answers) != expected_ids:
        raise JevContractError("response answer IDs differ from the frozen question set")

    validated: list[ValidatedNativeJevAnswer] = []
    for question in question_set.questions:
        answer = _object(raw_answers[question.id], f"response.answers.{question.id}")
        if answer.get("type") != "choice":
            raise JevContractError(f"response.answers.{question.id}.type must be 'choice'")
        if set(answer) != {"type", "choice", "probabilities", "confidence"}:
            raise JevContractError(f"response.answers.{question.id} has an invalid Choice shape")
        _number(answer["confidence"], f"answers.{question.id}.confidence", minimum=0.0, maximum=1.0)
        choice = _text(answer["choice"], f"answers.{question.id}.choice")
        criteria = dict(question.choice_criteria)
        if choice not in criteria:
            raise JevContractError(f"answers.{question.id}.choice is outside the frozen criteria")
        _check_probabilities(answer["probabilities"], set(criteria), f"answers.{question.id}.probabilities")
        validated.append(ValidatedNativeJevAnswer(question.id, choice))

    _validate_native_usage(payload.get("usage"))
    return ValidatedNativeJevResponse(tuple(validated))


def _validate_native_usage(value: Any) -> None:
    if value is None:
        return
    usage = _object(value, "response.usage")
    allowed = {
        "input_tokens",
        "output_tokens",
        "cached_input_tokens",
        "cost",
        "is_byok",
        "cost_details",
    }
    if set(usage) - allowed:
        raise JevContractError("response.usage contains unsupported fields")
    for key in ("input_tokens", "output_tokens", "cached_input_tokens"):
        if key in usage and (type(usage[key]) is not int or usage[key] < 0):
            raise JevContractError(f"response.usage.{key} must be a non-negative integer")
    if "cost" in usage:
        _number(usage["cost"], "response.usage.cost", minimum=0.0)
    if "is_byok" in usage and type(usage["is_byok"]) is not bool:
        raise JevContractError("response.usage.is_byok must be boolean")
    if "cost_details" in usage:
        details = _object(usage["cost_details"], "response.usage.cost_details")
        expected_cost_fields = {
            "upstream_inference_cost",
            "upstream_inference_prompt_cost",
            "upstream_inference_completions_cost",
        }
        if set(details) != expected_cost_fields:
            raise JevContractError("response.usage.cost_details has an invalid object shape")
        for key in sorted(expected_cost_fields):
            _number(details[key], f"response.usage.cost_details.{key}", minimum=0.0)
