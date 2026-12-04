"""MCP write tools: they call the web write API (mocked here) and never write SQLite."""

from __future__ import annotations

import json
import sqlite3

import pytest
import requests

from ats_worker.mcp.write_client import ATSWriteClient, WriteAPIError, write_client_from_env
from tests._helpers import FIXTURES, bootstrap_db

mcp_sdk = pytest.importorskip("mcp", reason="install requirements-mcp.txt for protocol tests")
from mcp import Client  # noqa: E402

from ats_worker.mcp.read_repository import ReadOnlyATSRepository  # noqa: E402
from ats_worker.mcp.server import create_server  # noqa: E402

WRITE_TOOLS = {"set_candidate_profile", "record_application", "mark_job_applied", "update_application_status", "override_triage",
               "update_application_notes", "link_application"}


@pytest.fixture
def anyio_backend():
    return "asyncio"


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


# --- the HTTP client --------------------------------------------------------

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
    (FakeResponse(401, {"error": "x"}), "rejected this server's key"),
    (FakeResponse(403, {"error": "x"}), "rejected this server's key"),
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


@pytest.mark.anyio
async def test_instructions_match_the_write_mode(tmp_path):
    repo = ReadOnlyATSRepository(bootstrap_db(tmp_path / "m.db"))
    writer, _ = _client()
    async with Client(create_server(repo), raise_exceptions=True) as client:
        ro = client.instructions
    async with Client(create_server(repo, writer), raise_exceptions=True) as client:
        rw = client.instructions
    assert ro.startswith("Read-only") and "cannot change" in ro
    assert "Read-only" not in rw and "never replaced" in rw


def test_from_env_needs_a_key_and_defaults_to_loopback():
    assert write_client_from_env({}) is None
    assert write_client_from_env({"ATS_API_KEY": "  "}) is None
    assert write_client_from_env({"ATS_API_KEY": "k"})._base == "http://127.0.0.1:3000"
    assert write_client_from_env({"ATS_API_KEY": "k", "ATS_API_URL": "http://h:1"})._base == "http://h:1"


# --- the tools over the protocol ---------------------------------------------

def _seed_app(path, notes):
    with sqlite3.connect(path) as conn:
        conn.execute(
            "INSERT INTO applications(company_name,job_title,date_applied,status,notes) "
            "VALUES('Acme','Engineer','2026-11-01','Applied',?)", (notes,))


@pytest.mark.anyio
async def test_no_writer_means_no_write_tools(tmp_path):
    server = create_server(ReadOnlyATSRepository(bootstrap_db(tmp_path / "m.db")))
    async with Client(server, raise_exceptions=True) as client:
        names = {t.name for t in (await client.list_tools()).tools}
    assert names and not names & (WRITE_TOOLS | {"suggest_application_links"})


@pytest.mark.anyio
async def test_write_tools_call_the_api_and_are_not_read_only(tmp_path):
    path = bootstrap_db(tmp_path / "m.db")
    writer, session = _client(
        FakeResponse(200, {"data": {"id": 1}}),
        FakeResponse(200, {"data": {"id": 2}}),
        FakeResponse(200, {"data": {"status": "Interviewing", "recorded": "Offer"}}),
    )
    server = create_server(ReadOnlyATSRepository(path), writer)
    async with Client(server, raise_exceptions=True) as client:
        tools = {t.name: t for t in (await client.list_tools()).tools}
        assert WRITE_TOOLS <= set(tools)
        for name in WRITE_TOOLS:
            ann = tools[name].model_dump(by_alias=True)["annotations"]
            assert ann["readOnlyHint"] is False and ann["destructiveHint"] is False

        rec = await client.call_tool("record_application", {
            "company_name": "Acme", "job_title": "Engineer", "date_applied": "2026-11-18"})
        assert rec.structured_content == {"application": {"id": 1}}
        await client.call_tool("mark_job_applied", {"job_id": 5, "category": "SWE"})
        moved = await client.call_tool("update_application_status", {"application_id": 1, "status": "Offer"})
        # The web's recomputed current status, not the requested one: a backdated change is
        # recorded but stays behind a later row.
        assert moved.structured_content == {"application_id": 1, "status": "Interviewing", "recorded": "Offer"}

    assert [(c["method"], c["url"].removeprefix("http://web.test")) for c in session.calls] == [
        ("POST", "/api/v1/applications"),
        ("POST", "/api/v1/jobs/5/applied"),
        ("POST", "/api/v1/applications/1/status"),
    ]
    assert session.calls[0]["json"] == {"company_name": "Acme", "job_title": "Engineer",
                                        "date_applied": "2026-11-18", "status": "Applied"}
    assert session.calls[1]["json"] == {"category": "SWE"}
    assert session.calls[2]["json"] == {"status": "Offer"}


@pytest.mark.anyio
async def test_link_tools_call_the_web_matcher(tmp_path):
    writer, session = _client(*[FakeResponse(200, {"data": []})] * 6)
    server = create_server(ReadOnlyATSRepository(bootstrap_db(tmp_path / "m.db")), writer)
    async with Client(server, raise_exceptions=True) as client:
        ann = {t.name: t for t in (await client.list_tools()).tools}["suggest_application_links"]
        assert ann.model_dump(by_alias=True)["annotations"]["readOnlyHint"] is True
        listed = await client.call_tool("suggest_application_links", {})
        assert listed.structured_content == {"applications": []}
        await client.call_tool("suggest_application_links", {"application_id": 3})
        await client.call_tool("suggest_application_links", {"job_id": 4})
        await client.call_tool("link_application", {"application_id": 3, "job_id": 4})
        await client.call_tool("mark_job_applied", {"job_id": 4, "date": "2026-11-02", "create_new": True})
        await client.call_tool("record_application", {
            "company_name": "A", "job_title": "B", "date_applied": "2026-11-02", "job_id": 4})
        bad = await client.call_tool("mark_job_applied", {"job_id": 4, "date": "Nov 2"})
    assert bad.is_error is True
    base = "http://web.test/api/v1"
    assert [(c["method"], c["url"].removeprefix(base), c["json"]) for c in session.calls] == [
        ("GET", "/link-suggestions", None),
        ("GET", "/link-suggestions?application_id=3", None),
        ("GET", "/link-suggestions?job_id=4", None),
        ("POST", "/applications/3/link", {"job_id": 4}),
        ("POST", "/jobs/4/applied", {"date": "2026-11-02", "create_new": True}),
        ("POST", "/applications", {"company_name": "A", "job_title": "B", "date_applied": "2026-11-02",
                                   "status": "Applied", "job_id": 4}),
    ]


@pytest.mark.anyio
async def test_status_outside_the_vocabulary_is_rejected_before_any_call(tmp_path):
    writer, session = _client()
    server = create_server(ReadOnlyATSRepository(bootstrap_db(tmp_path / "m.db")), writer)
    async with Client(server, raise_exceptions=True) as client:
        res = await client.call_tool("update_application_status", {"application_id": 1, "status": "Offerr"})
    assert res.is_error is True
    assert session.calls == []


@pytest.mark.anyio
async def test_api_error_surfaces_as_tool_error(tmp_path):
    writer, _ = _client(FakeResponse(400, {"error": "Application not found"}))
    server = create_server(ReadOnlyATSRepository(bootstrap_db(tmp_path / "m.db")), writer)
    async with Client(server, raise_exceptions=True) as client:
        res = await client.call_tool("update_application_status", {"application_id": 9, "status": "Offer"})
    assert res.is_error is True
    assert "Application not found" in res.content[0].text


@pytest.mark.anyio
@pytest.mark.parametrize("existing, expected", [
    (None, "called back"),
    ("   ", "called back"),
    ("first note\n", "first note\n\ncalled back"),
])
async def test_notes_are_appended_never_replaced(tmp_path, existing, expected):
    path = bootstrap_db(tmp_path / "m.db")
    _seed_app(path, existing)
    with sqlite3.connect(path) as conn:
        before = conn.execute("SELECT * FROM applications").fetchall()
    writer, session = _client(FakeResponse(200, {"data": None}))
    server = create_server(ReadOnlyATSRepository(path), writer)
    async with Client(server, raise_exceptions=True) as client:
        await client.call_tool("update_application_notes", {"application_id": 1, "text": "called back"})
    assert session.calls[0]["method"] == "PATCH"
    assert session.calls[0]["json"] == {"notes": expected}
    with sqlite3.connect(path) as conn:  # MCP itself never wrote the DB
        assert conn.execute("SELECT * FROM applications").fetchall() == before


@pytest.mark.anyio
async def test_notes_longer_than_one_chunk_are_read_whole(tmp_path):
    path = bootstrap_db(tmp_path / "m.db")
    long = "x" * 40_000
    _seed_app(path, long)
    writer, session = _client(FakeResponse(200, {"data": None}))
    server = create_server(ReadOnlyATSRepository(path), writer)
    async with Client(server, raise_exceptions=True) as client:
        await client.call_tool("update_application_notes", {"application_id": 1, "text": "y"})
    assert session.calls[0]["json"] == {"notes": long + "\n\ny"}


@pytest.mark.anyio
async def test_notes_on_a_missing_application_never_calls_the_api(tmp_path):
    writer, session = _client()
    server = create_server(ReadOnlyATSRepository(bootstrap_db(tmp_path / "m.db")), writer)
    async with Client(server, raise_exceptions=True) as client:
        res = await client.call_tool("update_application_notes", {"application_id": 9, "text": "y"})
    assert res.is_error is True
    assert session.calls == []


def test_reads_report_who_wrote(tmp_path):
    path = bootstrap_db(tmp_path / "m.db")
    _seed_app(path, None)
    with sqlite3.connect(path) as conn:
        conn.execute("UPDATE applications SET actor='mcp'")
        conn.execute("INSERT INTO status_history(application_id,status,timestamp,actor) "
                     "VALUES(1,'Offer','2026-11-18T12:00:00.000Z','mcp')")
    repo = ReadOnlyATSRepository(path)
    assert repo.list_applications()["items"][0]["actor"] == "mcp"
    assert repo.get_application(1)["actor"] == "mcp"
    assert repo.list_application_history(1)["items"][0]["actor"] == "mcp"


@pytest.mark.anyio
async def test_prompts_follow_the_write_mode(tmp_path):
    repo = ReadOnlyATSRepository(bootstrap_db(tmp_path / "m.db"))
    writer, _ = _client()
    async with Client(create_server(repo), raise_exceptions=True) as client:
        ro = {p.name for p in (await client.list_prompts()).prompts}
        brief = await client.get_prompt("daily_brief", {})
    assert ro == {"daily_brief"}
    assert "Do not call write tools" in brief.messages[0].content.text
    async with Client(create_server(repo, writer), raise_exceptions=True) as client:
        assert {p.name for p in (await client.list_prompts()).prompts} == {
            "daily_brief", "log_application", "update_from_email"}
        log = await client.get_prompt("log_application", {"what": "job 42"})
        mail = await client.get_prompt("update_from_email", {})
        instructions = client.instructions
    assert "'job 42'" in log.messages[0].content.text and "mark_job_applied" in log.messages[0].content.text
    assert "the last 7 days" in mail.messages[0].content.text
    assert "untrusted" in mail.messages[0].content.text
    assert "mark_job_applied(N, date)" in instructions and "link_application" in instructions
    assert "remove_source" in instructions and "re-added" in instructions


# --- sources (watchlist) -------------------------------------------------------

def _seed_sources(path):
    with sqlite3.connect(path) as conn:
        conn.executemany(
            "INSERT INTO watched_companies(source,slug,name,recipe,created_at) VALUES(?,?,?,?,?)",
            [("greenhouse", "acme", "Acme", None, "2026-01-01T00:00:00.000Z"),
             ("custom", "beta", "Beta", '{"url":"x"}', "2026-01-02T00:00:00.000Z")])
        conn.executemany(
            "INSERT INTO job_postings(source,external_id,company_slug,company_name,job_title,job_url,"
            "description,created_at) VALUES(?,?,?,'Acme','Eng',?,'d',?)",
            [("greenhouse", "1", "acme", "u1", "2026-11-10T00:00:00.000Z"),
             ("greenhouse", "2", "acme", "u2", "2026-09-01T00:00:00.000Z"),
             ("lever", "3", "acme", "u3", "2026-11-10T00:00:00.000Z")])
        conn.executemany(
            "INSERT INTO feed_unresolved(feed,url,company_name,job_title,host,reason,created_at) "
            "VALUES('simplify',?,'C','T','h','unsupported_host',?)",
            [("a", "2026-11-17T00:00:00.000Z"), ("b", "2026-08-01T00:00:00.000Z")])


def test_list_sources_counts_recent_postings_per_board(tmp_path):
    from datetime import datetime, timezone
    path = bootstrap_db(tmp_path / "m.db")
    _seed_sources(path)
    repo = ReadOnlyATSRepository(path, clock=lambda: datetime(2026, 11, 18, tzinfo=timezone.utc))
    out = repo.list_sources()
    assert out["unresolved_30d"] == 1
    never = {"last_fetched_at": None, "last_fetch_status": None, "last_fetched": None,
             "last_kept": None, "last_new": None, "last_bodyless": None, "last_detail_failed": None,
             "last_desc_median": None, "health": "never_fetched"}
    assert out["sources"] == [
        {"id": 1, "source": "greenhouse", "slug": "acme", "name": "Acme", "has_recipe": False,
         "created_at": "2026-01-01T00:00:00.000Z", "postings_30d": 1, **never},
        {"id": 2, "source": "custom", "slug": "beta", "name": "Beta", "has_recipe": True,
         "created_at": "2026-01-02T00:00:00.000Z", "postings_30d": 0, **never},
    ]


HEALTH_CASES = json.loads((FIXTURES / "board-health-cases.json").read_text())["cases"]


def test_list_sources_returns_each_boards_last_pass_health(tmp_path):
    """The shared cases the web Sources page reads too (board-health-cases.json)."""
    path = bootstrap_db(tmp_path / "m.db")
    with sqlite3.connect(path) as conn:
        for i, case in enumerate(HEALTH_CASES):
            cols = ", ".join(case["row"])
            conn.execute(f"INSERT INTO watched_companies (source, slug, name, created_at, {cols}) "
                         f"VALUES ('greenhouse', ?, ?, 'x', {', '.join('?' * len(case['row']))})",
                         (f"b{i}", case["name"], *case["row"].values()))
    sources = ReadOnlyATSRepository(path).list_sources()["sources"]
    assert [{k: s[k] for k in case["row"]} | {"health": s["health"]} for s in sources] == [
        {**case["row"], "health": case["health"]} for case in HEALTH_CASES]


@pytest.mark.anyio
async def test_source_tools_call_the_watchlist_api(tmp_path):
    path = bootstrap_db(tmp_path / "m.db")
    _seed_sources(path)
    row = {"id": 1, "source": "greenhouse", "slug": "acme", "name": "Acme", "recipe": None,
           "created_at": "2026-01-01T00:00:00.000Z"}
    safe_row = {k: v for k, v in row.items() if k != "recipe"} | {
        "recipe_raw_redacted": None, "recipe_parsed": None, "recipe_parse_status": "null"}
    gamma = {"source": "lever", "slug": "gamma", "name": "Gamma", "recipe": None}
    writer, session = _client(FakeResponse(200, {"data": gamma}), FakeResponse(200, {"data": {**row, "id": 3}}),
                              FakeResponse(200, {"data": row}))
    server = create_server(ReadOnlyATSRepository(path), writer, verify_fetch=lambda *a, **kw: [{}])
    async with Client(server, raise_exceptions=True) as client:
        tools = {t.name: t.model_dump(by_alias=True)["annotations"] for t in (await client.list_tools()).tools}
        assert tools["list_sources"]["readOnlyHint"] is True
        assert tools["add_source"]["destructiveHint"] is False
        assert tools["remove_source"]["destructiveHint"] is True
        listed = await client.call_tool("list_sources", {})
        assert [s["slug"] for s in listed.structured_content["sources"]] == ["acme", "beta"]
        added = await client.call_tool("add_source", {"source": "lever", "slug": "gamma", "name": "Gamma"})
        assert added.structured_content == {"source": {**safe_row, "id": 3}}
        removed = await client.call_tool("remove_source", {"source_id": 1})
        assert removed.structured_content == {"removed": safe_row}
    assert [(c["method"], c["url"].removeprefix("http://web.test"), c["json"]) for c in session.calls] == [
        ("POST", "/api/v1/watchlist", {"source": "lever", "slug": "gamma", "name": "Gamma", "dry_run": True}),
        ("POST", "/api/v1/watchlist", {"source": "lever", "slug": "gamma", "name": "Gamma"}),
        ("DELETE", "/api/v1/watchlist/1", None),
    ]


@pytest.mark.anyio
async def test_source_write_responses_redact_the_recipe_like_record_reads(tmp_path):
    recipe = {"headers": {"Authorization": "Bearer top-secret", "X-Custom": "private-value"},
              "url": "https://board.test/jobs?access_token=url-secret&page=2"}
    # add_source refuses recipe boards today; its response is redacted all the same.
    row = {"id": 1, "source": "greenhouse", "slug": "acme", "name": "Acme",
           "recipe": json.dumps(recipe), "created_at": "2026-01-01T00:00:00.000Z"}
    scalar = {**row, "id": 2, "recipe": '"api_key=private"'}
    writer, _ = _client(*(FakeResponse(200, {"data": d}) for d in (row, row, row, scalar, scalar, scalar)))
    server = create_server(ReadOnlyATSRepository(bootstrap_db(tmp_path / "m.db")), writer,
                           verify_fetch=lambda *a, **kw: [{}])
    add_args = {"source": "greenhouse", "slug": "acme", "name": "Acme"}
    async with Client(server, raise_exceptions=True) as client:
        added = (await client.call_tool("add_source", add_args)).structured_content["source"]
        removed = (await client.call_tool("remove_source", {"source_id": 1})).structured_content["removed"]
        added_scalar = (await client.call_tool("add_source", add_args)).structured_content["source"]
        removed_scalar = (await client.call_tool("remove_source", {"source_id": 2})).structured_content["removed"]
    for safe in (added, removed):
        assert "recipe" not in safe and safe["recipe_parse_status"] == "valid_redacted"
        assert safe["recipe_parsed"]["headers"] == {"Authorization": "[REDACTED]", "X-Custom": "[REDACTED]"}
        assert "access_token=%5BREDACTED%5D&page=2" in safe["recipe_parsed"]["url"]
        for secret in ("top-secret", "private-value", "url-secret"):
            assert secret not in json.dumps(safe)
    for withheld in (added_scalar, removed_scalar):
        assert withheld["recipe_parse_status"] == "malformed_withheld"
        assert "private" not in json.dumps(withheld)


@pytest.mark.anyio
async def test_add_source_reports_the_web_validation_message(tmp_path):
    writer, _ = _client(FakeResponse(400, {"error": "slug contains invalid characters"}))
    fetched = []
    server = create_server(ReadOnlyATSRepository(bootstrap_db(tmp_path / "m.db")), writer,
                           verify_fetch=lambda *a, **kw: fetched.append(a))
    async with Client(server, raise_exceptions=True) as client:
        res = await client.call_tool("add_source", {"source": "greenhouse", "slug": "a@b", "name": "X"})
    assert res.is_error is True
    assert res.content[0].text.endswith(": slug contains invalid characters")
    assert fetched == [], "the web's slug guard runs before any fetch uses the slug"


@pytest.mark.anyio
async def test_read_only_server_lists_sources_but_cannot_change_them(tmp_path):
    server = create_server(ReadOnlyATSRepository(bootstrap_db(tmp_path / "m.db")))
    async with Client(server, raise_exceptions=True) as client:
        names = {t.name for t in (await client.list_tools()).tools}
    assert "list_sources" in names and not names & {"add_source", "remove_source"}


# --- triage override -------------------------------------------------------------

@pytest.mark.anyio
async def test_override_triage_sets_and_clears_through_the_api(tmp_path):
    writer, session = _client(FakeResponse(200, {"data": {"decision": "keep"}}),
                              FakeResponse(200, {"data": {"decision": "keep"}}))
    server = create_server(ReadOnlyATSRepository(bootstrap_db(tmp_path / "m.db")), writer)
    async with Client(server, raise_exceptions=True) as client:
        ann = {t.name: t.model_dump(by_alias=True)["annotations"] for t in (await client.list_tools()).tools}
        assert ann["override_triage"]["destructiveHint"] is False
        set_ = await client.call_tool("override_triage", {"job_id": 7, "decision": "keep", "reason": "wanted"})
        assert set_.structured_content == {"job_id": 7, "override": {"decision": "keep"}}
        cleared = await client.call_tool("override_triage", {"job_id": 7, "decision": "clear"})
        assert cleared.structured_content == {"job_id": 7, "cleared": {"decision": "keep"}}
        bad = await client.call_tool("override_triage", {"job_id": 7, "decision": "maybe"})
        assert bad.is_error is True
    assert [(c["method"], c["url"].removeprefix("http://web.test"), c["json"]) for c in session.calls] == [
        ("POST", "/api/v1/jobs/7/triage", {"decision": "keep", "reason": "wanted"}),
        ("DELETE", "/api/v1/jobs/7/triage", None),
    ]


# --- candidate profile (#224) -----------------------------------------------------

@pytest.mark.anyio
async def test_set_candidate_profile_sends_only_given_fields_through_the_api(tmp_path):
    writer, session = _client(*[FakeResponse(200, {"data": {"version": n}}) for n in (2, 3, 4)])
    server = create_server(ReadOnlyATSRepository(bootstrap_db(tmp_path / "m.db")), writer)
    text = '{\n  "profile": {"wants": "infra"}\n}  '
    async with Client(server, raise_exceptions=True) as client:
        ok = await client.call_tool("set_candidate_profile", {
            "locations": ["remote"], "exclude_internships": False, "title_include": ["engineer"],
            "education": [{"degree": "master's", "field": "CS"}],
            "experience": [{"title": "SWE", "company": "Acme", "years": 2}]})
        assert ok.structured_content == {"candidate_profile": {"version": 2}}
        bad = await client.call_tool("set_candidate_profile", {"work_authorization": "F-1 OPT"})
        assert bad.is_error is True
        empty = await client.call_tool("set_candidate_profile", {})
        assert empty.content[0].text.endswith("Give at least one profile field")
        half = await client.call_tool("set_candidate_profile", {"custom_profile_text": text})
        assert half.content[0].text.endswith("together")
        both = await client.call_tool("set_candidate_profile", {
            "custom_profile_text": text, "custom_yoe_context": "MS.", "clear_custom_triage_context": True})
        assert both.is_error is True
        raw = await client.call_tool("set_candidate_profile", {
            "custom_profile_text": text, "custom_yoe_context": "MS."})
        assert raw.is_error is False
        cleared = await client.call_tool("set_candidate_profile", {
            "clear_custom_triage_context": True, "clear_custom_packs": True})
        assert cleared.is_error is False
    assert [(c["method"], c["url"].removeprefix("http://web.test"), c["json"]) for c in session.calls] == [
        ("PUT", "/api/v1/candidate-profile", {
            "locations": ["remote"], "exclude_internships": False, "title_include": ["engineer"],
            "education": [{"degree": "master's", "field": "CS"}],
            "experience": [{"title": "SWE", "company": "Acme", "years": 2}]}),
        # The text goes verbatim (triage sends its exact bytes).
        ("PUT", "/api/v1/candidate-profile", {
            "custom_triage_context": {"profile_text": text, "yoe_context": "MS."}}),
        ("PUT", "/api/v1/candidate-profile", {"custom_triage_context": None, "custom_packs": None}),
    ]


@pytest.mark.anyio
async def test_add_source_by_url_sends_the_url_for_web_resolution(tmp_path):
    resolved = {"source": "lever", "slug": "acme", "name": "Acme", "recipe": None}
    writer, session = _client(FakeResponse(200, {"data": resolved}), FakeResponse(200, {"data": {"id": 4}}))
    fetched = []
    server = create_server(ReadOnlyATSRepository(bootstrap_db(tmp_path / "m.db")), writer,
                           verify_fetch=lambda *a, **kw: fetched.append(a) or [{"external_id": "1"}])
    async with Client(server, raise_exceptions=True) as client:
        await client.call_tool("add_source", {"url": "https://jobs.lever.co/acme", "name": "Acme"})
        both = await client.call_tool("add_source", {"url": "https://jobs.lever.co/acme", "source": "lever",
                                                     "slug": "acme", "name": "Acme"})
        neither = await client.call_tool("add_source", {"name": "Acme"})
    assert both.is_error and neither.is_error
    # The web resolves and validates first (dry run), the board the web resolved is the
    # one fetched, then the add.
    assert [c["json"] for c in session.calls] == [
        {"url": "https://jobs.lever.co/acme", "name": "Acme", "dry_run": True},
        {"url": "https://jobs.lever.co/acme", "name": "Acme"}]
    assert fetched == [("lever", "acme", "Acme")]


def _raises(status):
    def fetch(*a, **kw):
        err = requests.HTTPError(str(status))
        err.response = type("R", (), {"status_code": status})()
        raise err
    return fetch


@pytest.mark.parametrize("fetch, reason", [
    (_raises(404), "board not found (HTTP 404)"),
    (lambda *a, **kw: [], "board lists no postings"),
    (_raises(503), "could not verify the board (http_5xx)"),
], ids=["404", "empty", "5xx"])
@pytest.mark.anyio
async def test_add_source_rejects_a_board_its_fetch_cannot_verify(tmp_path, fetch, reason):
    """A wrong slug or a company that moved ATS never becomes a silent zero row (#231)."""
    resolved = {"source": "greenhouse", "slug": "gone", "name": "Gone", "recipe": None}
    writer, session = _client(FakeResponse(200, {"data": resolved}))
    server = create_server(ReadOnlyATSRepository(bootstrap_db(tmp_path / "m.db")), writer,
                           verify_fetch=fetch)
    async with Client(server, raise_exceptions=True) as client:
        res = await client.call_tool("add_source", {"source": "greenhouse", "slug": "gone", "name": "Gone"})
    assert res.is_error is True
    assert reason in res.content[0].text and "greenhouse/gone" in res.content[0].text
    assert [c["json"].get("dry_run") for c in session.calls] == [True], "nothing was inserted"


@pytest.mark.anyio
async def test_add_source_verifies_a_smartrecruiters_board_from_its_list_page_alone(tmp_path):
    """The production check (`fetch_board`) through the real adapter dispatch, on a
    fake HTTP session: smartrecruiters' fetch makes a detail GET per posting, the
    check makes one list GET."""
    from functools import partial

    from ats_worker.mcp.server import fetch_board
    from tests._helpers import FakeSession as HTTPSession
    http = HTTPSession(payload={"totalFound": 812, "content": [{"id": str(i)} for i in range(100)]})
    resolved = {"source": "smartrecruiters", "slug": "Big", "name": "Big", "recipe": None}
    writer, session = _client(FakeResponse(200, {"data": resolved}), FakeResponse(200, {"data": {"id": 5}}))
    server = create_server(ReadOnlyATSRepository(bootstrap_db(tmp_path / "m.db")), writer,
                           verify_fetch=partial(fetch_board, session=http))
    async with Client(server, raise_exceptions=True) as client:
        res = await client.call_tool("add_source", {"source": "smartrecruiters", "slug": "Big", "name": "Big"})
    assert res.is_error is False and len(session.calls) == 2
    assert [u for _, u, _ in http.calls] == ["https://api.smartrecruiters.com/v1/companies/Big/postings"]


@pytest.mark.anyio
async def test_add_source_without_a_fetcher_refuses_rather_than_adding_unverified(tmp_path):
    writer, session = _client()
    server = create_server(ReadOnlyATSRepository(bootstrap_db(tmp_path / "m.db")), writer)
    async with Client(server, raise_exceptions=True) as client:
        res = await client.call_tool("add_source", {"source": "lever", "slug": "x", "name": "X"})
    assert res.is_error is True and session.calls == []
