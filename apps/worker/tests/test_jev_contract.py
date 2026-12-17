"""Hermetic tests for the native JEV question-pack and response contract."""

from __future__ import annotations

from copy import deepcopy

import pytest

from ats_worker.jev_contract import (
    JevContractError,
    NativeJevQuestionSet,
    jev_question_set_from_value,
    validate_jev_response,
)


QUESTIONS = {
    "version": "synthetic-role-v1",
    "questions": [
        {
            "id": "role",
            "type": "choice",
            "instructions": "Classify the synthetic role evidence.",
            "criteria": {"expanded": "More scope.", "stable": "Same scope.", "unknown": "Unclear."},
        },
        {
            "id": "level",
            "type": "choice",
            "instructions": "Classify the synthetic level.",
            "criteria": {"low": "Low.", "high": "High."},
        },
    ],
}
MODEL = "fake-jev-test-v1"


def native_reply():
    return {
        "id": "synthetic-response-1",
        "model": MODEL,
        "provider": "synthetic-route",
        "answers": {
            "role": {
                "type": "choice", "choice": "stable",
                "probabilities": {"expanded": 0.2, "stable": 0.7, "unknown": 0.1},
                "confidence": 0.7,
            },
            "level": {"type": "choice", "choice": "low",
                      "probabilities": {"low": 0.6, "high": 0.4}, "confidence": 0.6},
        },
        "usage": {
            "input_tokens": 123, "output_tokens": 41, "cached_input_tokens": 5,
            "cost": 0.0123, "is_byok": False,
            "cost_details": {
                "upstream_inference_cost": 0.0123,
                "upstream_inference_prompt_cost": 0.01,
                "upstream_inference_completions_cost": 0.0023,
            },
        },
    }


def test_native_choice_contract():
    question_set = jev_question_set_from_value(QUESTIONS)
    assert isinstance(question_set, NativeJevQuestionSet)
    validated = validate_jev_response(native_reply(), question_set, expected_model=MODEL)
    assert {a.question_id: a.choice for a in validated.answers} == {"role": "stable", "level": "low"}


@pytest.mark.parametrize(
    "mutate",
    [
        lambda value: value.update(extra="field"),
        lambda value: value.update(version=" "),
        lambda value: value.update(questions=[]),
        lambda value: value.update(questions=[None]),
        lambda value: value["questions"][0].update(id="BadID"),
        lambda value: value["questions"][0].update(instructions=" padded "),
        lambda value: value["questions"][0].update(criteria={}),
        lambda value: value["questions"][0].update(criteria={"long" * 40: "text"}),
        lambda value: value["questions"][0].update(criteria={"stable": "line\nbreak"}),
        lambda value: value["questions"][1].update(extra="field"),
        lambda value: value["questions"][1].pop("criteria"),
    ],
)
def test_question_set_rejects_invalid_shapes_and_criteria(mutate):
    value = deepcopy(QUESTIONS)
    mutate(value)
    with pytest.raises(JevContractError):
        jev_question_set_from_value(value)


@pytest.mark.parametrize("question_type", [[], {}, True, None, "unsupported"])
def test_question_set_rejects_invalid_question_types(question_type):
    value = {"version": "synthetic-v1", "questions": [
        {"id": "field", "type": question_type, "instructions": "text", "criteria": {"a": "b"}},
    ]}
    with pytest.raises(JevContractError, match="type"):
        jev_question_set_from_value(value)


def test_question_set_rejects_duplicate_ids():
    duplicate = deepcopy(QUESTIONS)
    duplicate["questions"][1]["id"] = duplicate["questions"][0]["id"]
    with pytest.raises(JevContractError, match="duplicated"):
        jev_question_set_from_value(duplicate)


@pytest.mark.parametrize(
    "mutate",
    [
        lambda payload: payload.update(extra="field"),
        lambda payload: payload.update(model="wrong-model"),
        lambda payload: payload.update(id=" padded "),
        lambda payload: payload.update(answers=[]),
        lambda payload: payload["answers"]["role"].update(type="noul"),
        lambda payload: payload["answers"]["role"].update(confidence=1.01),
        lambda payload: payload["answers"]["role"].update(probabilities={"stable": 1.0}),
        lambda payload: payload["answers"]["role"].update(
            probabilities={"expanded": 0.1, "stable": 0.1, "unknown": 0.1}),
        # Sums to one, so only the range of each number refuses it.
        lambda payload: payload["answers"]["role"].update(
            probabilities={"expanded": -0.2, "stable": 1.0, "unknown": 0.2}),
        # Sums to one, so only its type refuses the boolean.
        lambda payload: payload["answers"]["role"].update(
            probabilities={"expanded": 0.0, "stable": True, "unknown": 0.0}),
        lambda payload: payload["answers"]["role"].update(choice="not-allowed"),
        lambda payload: payload["answers"]["role"].update(extra="field"),
        lambda payload: payload["answers"].update(level={"type": "noul", "noul": 0.35}),
        lambda payload: payload["answers"].pop("level"),
        lambda payload: payload["answers"].update(odds=payload["answers"]["level"]),
    ],
)
def test_native_response_rejects_malformed_or_unbound_answers(mutate):
    payload = native_reply()
    mutate(payload)
    with pytest.raises(JevContractError):
        validate_jev_response(payload, jev_question_set_from_value(QUESTIONS), expected_model=MODEL)


@pytest.mark.parametrize("stable,accepted", [(0.679, False), (0.681, True), (0.719, True), (0.721, False)])
def test_probabilities_sum_to_one_within_two_hundredths(stable, accepted):
    payload = native_reply()
    payload["answers"]["role"]["probabilities"] = {"expanded": 0.2, "stable": stable, "unknown": 0.1}
    question_set = jev_question_set_from_value(QUESTIONS)
    if accepted:
        validate_jev_response(payload, question_set, expected_model=MODEL)
    else:
        with pytest.raises(JevContractError, match="sum to one"):
            validate_jev_response(payload, question_set, expected_model=MODEL)


@pytest.mark.parametrize(
    "usage",
    [
        [],
        {"input_tokens": True},
        {"input_tokens": -1},
        {"cost": -0.1},
        {"cost": float("nan")},
        {"is_byok": "false"},
        {"extra": 1},
        {"cost_details": []},
        {"cost_details": {"upstream_inference_cost": 0.1}},
        {"cost_details": {
            "upstream_inference_cost": 0.1,
            "upstream_inference_prompt_cost": 0.1,
            "upstream_inference_completions_cost": -0.1,
        }},
    ],
)
def test_native_usage_rejects_malformed_accounting(usage):
    payload = native_reply()
    payload["usage"] = usage
    with pytest.raises(JevContractError):
        validate_jev_response(payload, jev_question_set_from_value(QUESTIONS), expected_model=MODEL)


@pytest.mark.parametrize("value", [None, [], {"version": "v1", "questions": []}])
def test_question_set_rejects_non_object_empty_or_unknown_shape(value):
    with pytest.raises(JevContractError):
        jev_question_set_from_value(value)


@pytest.mark.parametrize("question", [
    {"id": "risk", "type": "score", "instructions": "Rate.", "criteria": ["Low", "High"]},
    {"id": "odds", "type": "noul", "instructions": "Estimate a chance."},
])
def test_a_pack_cannot_ask_for_a_number(question):
    # Direction N2: a model stage stores a verdict and its reasons, never a number to
    # order postings by. The question types that asked for one are refused at load.
    pack = {"version": "v1", "questions": [question]}
    with pytest.raises(JevContractError, match="type must be 'choice'"):
        jev_question_set_from_value(pack)


def test_native_response_rejects_oversized_integer():
    payload = native_reply()
    payload["answers"]["role"]["confidence"] = 10**400
    with pytest.raises(JevContractError, match="numeric size"):
        validate_jev_response(payload, jev_question_set_from_value(QUESTIONS), expected_model=MODEL)
