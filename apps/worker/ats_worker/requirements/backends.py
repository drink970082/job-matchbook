"""Provider backends — the `extract(prompt, schema) -> dict` adapters that
`requirements.engine.evaluate_requirements` consumes.

Adapters behind the backend values (registry: ats_worker.providers):
  · HTTP — ollama (the local server's /api/generate) and api (any OpenAI-compatible
    endpoint)
  · CLI subprocess — codex (schema written to a file, `--output-schema`), claude-code
    (schema passed inline, `--json-schema` takes JSON text and errors on a bare path —
    verified behaviorally 2026-07-23, contrary to what the flag name suggests)
  · none — no adapter at all; providers.make_extractor returns None

Every adapter returns the PARSED dict or raises ModelResponseError. Nothing here decides
whether a posting is disqualified: the model only extracts JOB facts, and
`requirements.engine._requirements_verdict` applies the candidate's constraint in code. A raised
ModelResponseError is caught by evaluate_requirements and errs toward KEEP.

Imports of provider SDKs are deferred to the first call so importing this module —
and building an adapter in tests — never needs the SDK or a key.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import tempfile

from .errors import ModelResponseError
from .errors import cli_failure_category, codex_error
from ats_worker.providers import PROVIDERS

# The context window asked of Ollama, in tokens. Ollama drops what does not fit, so each
# stage cuts the description well below it (MAX_DESCRIPTION_CHARS there).
OLLAMA_NUM_CTX = 8192

def _parse(raw: str, provider: str) -> dict:
    """Parse a provider's text response into the extraction dict, or raise."""
    try:
        data = json.loads(raw)
    except (json.JSONDecodeError, TypeError) as exc:
        raise ModelResponseError(f"{provider} returned non-JSON: {raw!r}") from exc
    if not isinstance(data, dict):
        raise ModelResponseError(f"{provider} response was not a JSON object: {data!r}")
    return data


def make_ollama_extract(*, http, ollama_host: str, model: str | None = None,
                        temperature: float = 0.0, seed: int = 0,
                        num_ctx: int = OLLAMA_NUM_CTX, timeout: int = 180):
    """Build the `extract(prompt, schema) -> dict` callable for the local Ollama
    provider, the only free one.

    `schema` is accepted and ignored: this call uses Ollama's `format="json"` mode,
    which constrains output to *some* JSON object rather than to a schema. Keeping
    the parameter means every backend has one signature; the schema-enforcing
    backends use it. Behavior is byte-identical to the pre-seam call.
    """
    options = {
        "temperature": temperature,
        "seed": seed,
        "num_ctx": num_ctx,
        # Cap generation: the JSON answers are small, so this only bounds a
        # runaway (which otherwise stalls a call past the read timeout).
        "num_predict": 512,
    }

    def extract(prompt: str, schema: dict) -> dict:
        return _post(http, ollama_host, model, prompt, options=options, timeout=timeout)

    return extract


def _post(http, ollama_host: str, model: str, prompt: str, *, options: dict, timeout: int) -> dict:
    """One Ollama /api/generate call, returning the parsed JSON object."""
    resp = http.post(
        f"{ollama_host}/api/generate",
        json={
            "model": model,
            "prompt": prompt,
            "format": "json",
            # Disable "thinking" mode. Reasoning models (Qwen3/Qwen3.5, etc.)
            # otherwise route output to a separate `thinking` field and leave
            # `response` EMPTY under format=json, so parsing fails on every posting.
            "think": False,
            "stream": False,
            # Keep the model resident across the batch (one call per posting), so it
            # isn't unloaded+reloaded (the main cause of stalls).
            "keep_alive": "10m",
            "options": options,
        },
        timeout=timeout,
    )
    resp.raise_for_status()
    envelope = resp.json()
    inner = envelope.get("response", "") if isinstance(envelope, dict) else ""
    try:
        data = json.loads(inner)
    except (json.JSONDecodeError, TypeError) as exc:
        raise ModelResponseError(f"Ollama returned non-JSON response: {inner!r}") from exc
    if not isinstance(data, dict):
        raise ModelResponseError(f"Ollama response was not a JSON object: {data!r}")
    return data


_THINK = re.compile(r"<think>.*?</think>", re.S)
_FENCE = re.compile(r"```(?:json)?\s*(.*?)\s*```", re.S)


def _strip_wrappers(text: str) -> str:
    """Drop a reasoning model's `<think>` block and a ```json fence around the reply —
    what a non-strict endpoint commonly returns instead of bare JSON."""
    text = _THINK.sub("", text or "").strip()
    m = _FENCE.search(text)
    return m.group(1) if m else text


def make_api_extract(*, base_url: str, api_key: str | None, model: str, http,
                     timeout: int = 60):
    """Extract via any OpenAI-compatible chat/completions endpoint (OpenAI, OpenRouter,
    Gemini's compatible endpoint, LM Studio, vLLM, ...) over plain `requests`. `http`
    is injected (the real `requests` module is bound only in run.py) so tests use a
    fake transport and no network. `api_key=None` sends no Authorization header (a
    keyless local server).

    Sends `response_format: json_schema` strict first. A 400 is retried once without
    `response_format`; only when that retry succeeds does non-strict mode stick (with
    one log line) for the rest of this extract's life, so a non-strict endpoint does
    not pay two requests per posting while a 400 with another cause (an over-long
    prompt, a bad model) raises and leaves strict mode on. The prompt already asks for JSON; the reply is parsed after stripping
    `<think>` blocks and code fences. Any other HTTP error raises.
    """
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    strict = [True]

    def post(prompt, schema):
        body = {"model": model, "messages": [{"role": "user", "content": prompt}]}
        if strict[0]:
            body["response_format"] = {"type": "json_schema", "json_schema": {
                "name": "screen", "strict": True, "schema": schema}}
        return http.post(f"{base_url}/chat/completions", json=body, headers=headers,
                         timeout=timeout)

    def extract(prompt: str, schema: dict) -> dict:
        resp = post(prompt, schema)
        if strict[0] and resp.status_code == 400:
            strict[0] = False
            resp = post(prompt, schema)
            if 200 <= resp.status_code < 300:
                print(f"[requirements] {base_url} rejected strict json_schema (HTTP 400); "
                      "continuing without response_format")
            else:
                strict[0] = True
        resp.raise_for_status()
        payload = resp.json()
        choices = payload.get("choices") if isinstance(payload, dict) else None
        if not choices:
            raise ModelResponseError(f"api returned no choices: {payload!r}")
        content = (choices[0].get("message") or {}).get("content") or ""
        return _parse(_strip_wrappers(content), "api")

    return extract


# The measured expanded requirements-corpus comparison picked Luna; the evaluation's effort
# provenance is unknown, so its result does not establish medium-effort quality.
DEFAULT_CODEX_MODEL = PROVIDERS["codex"].default_model


def _codex_failure(proc, prompt) -> dict:
    error = codex_error(proc.returncode, proc.stderr, prompt)
    return {"category": cli_failure_category(error)}


def _claude_failure(proc, _prompt) -> dict:
    """With `--output-format json` the claude CLI (seen on 2.1.351) leaves stderr empty and
    prints its result envelope: `is_error`, the `api_error_status` the API answered, and the
    error in `result`. That text is read only with no status (logged out, no request was made)
    and no output token, so it is never the model's."""
    try:
        envelope = json.loads(proc.stdout)
    except (TypeError, ValueError, RecursionError):
        return {}
    if not isinstance(envelope, dict) or envelope.get("is_error") is not True:
        return {}
    status, used = envelope.get("api_error_status"), envelope.get("usage")
    if status is None:
        own = isinstance(used, dict) and used.get("output_tokens") == 0
        return {"category": cli_failure_category(str(envelope.get("result") or ""))} if own else {}
    if status in (401, 403):
        return {"category": "provider_auth", "forbidden": status == 403}
    return {"category": "quota_exhausted"} if status == 429 else {}


def _run_cli(runner, cmd, prompt, timeout, provider, failure):
    """Shared subprocess call for the CLI-shaped backends."""
    try:
        proc = runner(cmd, input=prompt, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired as exc:
        raise ModelResponseError(f"{provider} timed out after {timeout}s") from exc
    except FileNotFoundError as exc:
        raise ModelResponseError(f"{provider} binary not found: {cmd[0]!r}") from exc
    if proc.returncode != 0:
        tail = (proc.stdout or proc.stderr or "").strip()[-400:]
        raise ModelResponseError(f"{provider} failed (exit {proc.returncode}): {tail}",
                         **failure(proc, prompt))
    return proc


def make_codex_extract(model: str = DEFAULT_CODEX_MODEL, *,
                       reasoning_effort: str | None = None,
                       codex_bin: str = "codex", timeout: int = 180, runner=None):
    """Extract via the Codex CLI on the operator's ChatGPT subscription.

    Runs TOOL-LESS (`--disable shell_tool`, `web_search="disabled"`) — a security
    boundary, not a tuning choice: a JD is untrusted scraped text and `codex exec` is
    natively an agent holding a shell, so a posting could otherwise ask it to read
    ~/.codex/auth.json and echo a secret into the output. Same posture as the fit
    backend. `--ephemeral` suppresses the session rollout so a JD never lands on disk.
    """
    runner = runner or subprocess.run

    def extract(prompt: str, schema: dict) -> dict:
        with tempfile.TemporaryDirectory() as tmp:
            schema_path = os.path.join(tmp, "schema.json")
            out_path = os.path.join(tmp, "out.json")
            with open(schema_path, "w", encoding="utf-8") as fh:
                json.dump(schema, fh)
            cmd = [codex_bin, "exec", "--model", model,
                   "--disable", "shell_tool",
                   "-c", 'web_search="disabled"',
                   *(["-c", f"model_reasoning_effort={reasoning_effort}"]
                     if reasoning_effort else []),
                   "--output-schema", schema_path,
                   "--output-last-message", out_path,
                   "--sandbox", "read-only", "--skip-git-repo-check",
                   "--ephemeral", "--color", "never", "-C", tmp, "-"]
            _run_cli(runner, cmd, prompt, timeout, "codex extract", _codex_failure)
            try:
                with open(out_path, encoding="utf-8") as fh:
                    return _parse(fh.read(), "codex extract")
            except OSError as exc:
                raise ModelResponseError(f"codex extract wrote no output: {exc}") from exc

    return extract


def make_claude_code_extract(model: str | None = None, *, claude_bin: str = "claude",
                             timeout: int = 180, runner=None):
    """Extract via the Claude Code CLI on the operator's subscription.

    Runs TOOL-LESS, for the reason the codex adapter does: a JD is untrusted text, and
    `claude --print` otherwise keeps its default tool set (file reads in the working
    directory need no approval; the operator's allow rules apply) and connects the MCP
    servers its config names. `--tools ""` removes the built-in tools,
    `--strict-mcp-config` with no `--mcp-config` loads no MCP server, and
    `--disallowedTools "mcp__*"` removes any MCP tool that still arrives (the CLI
    documents that `--tools` leaves MCP tools alone). `--no-session-persistence` keeps
    the JD out of a session transcript on disk, as `--ephemeral` does for codex. Taken
    from `claude --help` and the CLI reference (v2.1.332). Three live calls with these
    flags (2026-12-03) returned the schema output: `result` holds it as JSON text, equal
    to the envelope's `structured_output` object. None tried to read a file, so the
    no-file-read boundary rests on the CLI's documentation.

    `--json-schema` constrains the structured output and `--output-format json` wraps
    the result; both require `--print`. The wrapper's `result` field carries the model's
    text, which is the schema-constrained JSON we want.

    `--json-schema` takes the schema INLINE (JSON text), not a file path — verified
    behaviorally 2026-07-23: `claude --print --json-schema <missing-path> ...` fails
    with "not valid JSON", not a missing-file error, despite the flag name suggesting
    otherwise. So unlike the codex adapter (which writes `--output-schema` to a temp
    file), this one passes `json.dumps(schema)` directly and needs no temp directory.
    """
    runner = runner or subprocess.run

    def extract(prompt: str, schema: dict) -> dict:
        cmd = [claude_bin, "--print",
               "--tools", "",
               "--strict-mcp-config",
               "--disallowedTools", "mcp__*",
               "--no-session-persistence",
               "--json-schema", json.dumps(schema),
               "--output-format", "json"]
        if model:
            cmd += ["--model", model]
        proc = _run_cli(runner, cmd, prompt, timeout, "claude-code extract",
                        _claude_failure)
        envelope = _parse(proc.stdout, "claude-code extract")
        return _parse(str(envelope.get("result", "")), "claude-code extract")

    return extract
