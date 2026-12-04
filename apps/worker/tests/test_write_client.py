"""The HTTP client for the web's write API (/api/v1) that the onboard-board add script uses."""

from __future__ import annotations

import pytest
import requests

from ats_worker.write_client import ATSWriteClient, WriteAPIError, write_client_from_env


class FakeResponse:
    def __init__(self, status: int, payload=None, raw: bool = False):
        self.status_code = status
        self._payload = payload
        self._raw = raw

    def json(self):
        if self._raw:
            raise ValueError("not json")
        return self._payload


class FakeSession:
    def __init__(self, *responses):
        self.responses = list(responses)
        self.calls = []

    def request(self, method, url, json=None, timeout=None, headers=None):
        self.calls.append({"method": method, "url": url, "json": json, "headers": headers})
        resp = self.responses.pop(0)
        if isinstance(resp, Exception):
            raise resp
        return resp


def _client(*responses):
    session = FakeSession(*responses)
    return ATSWriteClient("http://web.test/", "k", session=session), session


def test_client_sends_bearer_and_returns_data():
    client, session = _client(FakeResponse(200, {"data": {"id": 7}}))
    assert client.call("POST", "/api/v1/applications", {"a": 1}) == {"id": 7}
    assert session.calls[0]["url"] == "http://web.test/api/v1/applications"
    assert session.calls[0]["headers"] == {"Authorization": "Bearer k"}
    assert session.calls[0]["json"] == {"a": 1}


@pytest.mark.parametrize("resp, message", [
    (FakeResponse(400, {"error": "Invalid status"}), "Invalid status"),
    (FakeResponse(400, None, raw=True), "HTTP 400"),
    (FakeResponse(500, ["x"]), "HTTP 500"),
    # web's unexpected-failure answer: a fixed message, never the driver text
    (FakeResponse(500, {"error": "ATS web failed; see the web server log"}), "see the web server log"),
    (FakeResponse(401, {"error": "x"}), "rejected this key"),
    (FakeResponse(403, {"error": "x"}), "rejected this key"),
    (FakeResponse(503, {"error": "x"}), "disabled"),
    (requests.ConnectionError("refused"), "unreachable at http://web.test"),
])
def test_client_maps_failures_to_safe_messages(resp, message):
    client, _ = _client(resp)
    with pytest.raises(WriteAPIError, match=message):
        client.call("POST", "/x")


def test_long_web_errors_are_bounded():
    client, _ = _client(FakeResponse(400, {"error": "e" * 5000}))
    with pytest.raises(WriteAPIError) as exc:
        client.call("POST", "/x")
    assert len(str(exc.value)) == 300


def test_from_env_needs_a_key_and_defaults_to_loopback():
    assert write_client_from_env({}) is None
    assert write_client_from_env({"ATS_API_KEY": "  "}) is None
    assert write_client_from_env({"ATS_API_KEY": "k"})._base == "http://127.0.0.1:3000"
    assert write_client_from_env({"ATS_API_KEY": "k", "ATS_API_URL": "http://h:1"})._base == "http://h:1"
