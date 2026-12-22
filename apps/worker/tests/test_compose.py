"""docker-compose.yml keeps one worker per database (SPEC section 9, "One worker per
database under compose"). Read as text: the worker carries no YAML parser."""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
COMPOSE = ROOT / "docker-compose.yml"


def _services(text: str) -> dict[str, list[str]]:
    """Each top-level service's lines: a two-space key under `services:`."""
    body = text.split("\nservices:\n", 1)[1]
    out: dict[str, list[str]] = {}
    name = None
    for line in body.splitlines():
        if line and not line.startswith(" ") and not line.startswith("#"):
            break  # the next top-level key
        m = re.match(r"^  ([a-z][a-z0-9_-]*):\s*$", line)
        if m:
            name = m.group(1)
            out[name] = []
        elif name:
            out[name].append(line.strip())
    return out


def test_compose_starts_the_worker_only_under_its_profile():
    services = _services(COMPOSE.read_text(encoding="utf-8"))
    assert set(services) == {"web", "autoheal", "schema", "worker"}
    for name in ("worker", "schema"):
        assert 'profiles: ["worker"]' in services[name], name
    for name in ("web", "autoheal"):
        assert not any(line.startswith("profiles:") for line in services[name]), name
    # The Docker install's template is what turns the profile on.
    template = (ROOT / ".env.example").read_text(encoding="utf-8").splitlines()
    assert "COMPOSE_PROFILES=worker" in template
    # The shared database is a DIRECTORY mount everywhere (PRINCIPLES 11, WAL sidecars).
    for name in ("web", "schema", "worker"):
        assert any(re.match(r"- \./db:/data(\s|$)", line) for line in services[name]), name


def test_compose_passes_the_root_env_lines_the_web_reads():
    """An `.env` line that compose does not pass on is silently ignored in the container."""
    web = _services(COMPOSE.read_text(encoding="utf-8"))["web"]
    for name in ("WEB_HOSTS", "ATS_API_KEY_READ_WRITE", "ATS_API_KEY_READ"):
        assert f'{name}: "${{{name}:-}}"' in web, name
        assert f"# {name}=" in (ROOT / ".env.example").read_text(encoding="utf-8").splitlines(), name


def test_compose_publishes_on_ports_the_root_env_can_change():
    web = _services(COMPOSE.read_text(encoding="utf-8"))["web"]
    # MCP stays on loopback whatever WEB_BIND is; only its port moves.
    assert '- "${WEB_BIND:-127.0.0.1}:${WEB_PUBLISH_PORT:-3000}:3000"' in web
    assert '- "127.0.0.1:${MCP_PUBLISH_PORT:-3001}:3001"' in web
    # The web shows the published port in the commands that connect a client.
    assert 'MCP_PUBLISH_PORT: "${MCP_PUBLISH_PORT:-}"' in web
    template = (ROOT / ".env.example").read_text(encoding="utf-8").splitlines()
    for line in ("# WEB_PUBLISH_PORT=3000", "# MCP_PUBLISH_PORT=3001"):
        assert line in template, line


def test_the_demo_stack_stays_clear_of_a_real_install():
    text = (ROOT / "docker-compose.demo.yml").read_text(encoding="utf-8")
    services = _services(text)
    assert set(services) == {"schema", "seed", "web"}
    assert "name: matchbook-demo" in text.splitlines()
    # Its data is a volume of its own: no ./db, no fixed container name, no image tag of an install.
    assert "./db" not in "\n".join(line for line in text.splitlines() if not line.lstrip().startswith("#"))
    assert "container_name" not in text and "image: ats-" not in text
    # Loopback only, on ports no install uses by default.
    assert re.findall(r'- "(\S+:\d+)"', text) == [
        "127.0.0.1:${DEMO_WEB_PORT:-3200}:3000", "127.0.0.1:${DEMO_MCP_PORT:-3201}:3001"]
