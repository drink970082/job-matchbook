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
    assert 'profiles: ["worker"]' in services["worker"]
    # The schema push runs on every `up`, a native-worker host's included.
    for name in ("web", "autoheal", "schema"):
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


def test_compose_starts_web_and_the_worker_only_after_a_schema_push_that_succeeded():
    """SPEC section 6: a refused or failed push starts neither (#575)."""
    services = _services(COMPOSE.read_text(encoding="utf-8"))
    for name in ("web", "worker"):
        lines = services[name]
        start = lines.index("depends_on:")
        assert lines[start + 1:start + 3] == ["schema:", "condition: service_completed_successfully"], name
        assert "required: false" not in lines, name


def test_compose_pulls_the_published_images_and_the_override_builds():
    """An install builds nothing; docker-compose.build.yml builds under local tags only (#575)."""
    services = _services(COMPOSE.read_text(encoding="utf-8"))
    version = "${ATS_VERSION:-"
    web = f"image: ghcr.io/drink970082/job-matchbook-web:{version}"
    assert any(line.startswith(web) for line in services["web"])
    assert any(line.startswith(web) for line in services["schema"])
    assert any(line.startswith("image: ghcr.io/drink970082/job-matchbook-${WORKER_TARGET:-worker}:" + version)
               for line in services["worker"])
    for name in ("web", "schema", "worker"):
        assert not any(line.startswith("build:") for line in services[name]), name
        assert 'user: "${HOST_UID:-1000}:${HOST_GID:-1000}"' in services[name], name
    # One pinned version, so the file and the images it names always match.
    pins = set(re.findall(r"\$\{ATS_VERSION:-([^}]*)\}", COMPOSE.read_text(encoding="utf-8")))
    assert len(pins) == 1, pins
    build = _services((ROOT / "docker-compose.build.yml").read_text(encoding="utf-8"))
    assert set(build) == {"web", "schema", "worker"}
    for name, lines in build.items():
        assert "build:" in lines, name
        assert any(re.match(r"image: ats-[a-z]+:local$", line) for line in lines), name
